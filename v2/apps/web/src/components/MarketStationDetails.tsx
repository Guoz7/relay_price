import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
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

export interface MarketStationDetailsProps {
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
  if (v == null || !Number.isFinite(v)) return "未公开";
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
  if (f.state === "future") {
    return { state: f.state, short: "时间异常", label: "时间异常", isCurrentValid: false, abs };
  }
  if (f.state === "missing") {
    return { state: f.state, short: "时间未知", label: "时间未知", isCurrentValid: false, abs };
  }
  if (f.state === "expired") {
    const short = rel || "超过48h";
    return { state: f.state, short, label: `${short} · 历史`, isCurrentValid: false, abs };
  }
  const short = rel || "近期";
  return { state: f.state, short, label: short, isCurrentValid, abs };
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
      return { label: "待核实", cls: "text-slate-400 dark:text-slate-500" };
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

export interface InviteRegStatus {
  label: string;
  subLabel?: string;
  tone: "danger" | "warn" | "good" | "neutral";
  title: string;
}

const NO_INVITE_CLAUSE_RE = /(?:无需邀请码|不需要邀请码|免邀请码|非邀请制|不限邀请码)/i;
const SKIP_REQUIRED_INVITE_RE =
  /(?:非邀请制|不限邀请码|无需邀请码|不需要邀请码|免邀请码|取消邀请|谨防|诈骗|请勿购买)/i;
const REQUIRED_INVITE_CLAUSE_RE =
  /(?:仅限邀请|邀请制|凭邀请码注册|需(?:要)?邀请码注册|必填邀请码|无邀请码无法|获取(?:注册)?邀请码|使用邀请码注册(?!.{0,10}(?:送|赠|领|返|得|立送)))/i;
const SKIP_INVITE_REWARD_RE =
  /(?:无返利|没有邀请|没有返利|禁止推广|禁止邀请|暂停|关闭|停止|暂不开放|暂不支持|不再|请勿相信|谨防|诈骗|暂无邀请)/i;
const OPTIONAL_INVITE_REWARD_RE =
  /(?:邀请好友|邀请链接|(?:使用|填(?:写)?)邀请码(?:注册)?.{0,10}(?:送|赠|领|返|得|立送)|邀请.{0,6}(?:返利|返现|有礼|奖励))/i;
const INVITE_LOGIN_RE = /(?:邀请码|invite)/i;

function clipSnippet(text: string, max = 46): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function resolveInviteAndRegStatus(params: {
  registrationEnabled: boolean | null | undefined;
  emailVerify: boolean | null | undefined;
  loginMethods: string[];
  noticeText: string;
  affEnabled?: boolean;
  inviteOnly?: boolean;
}): InviteRegStatus {
  const { registrationEnabled, emailVerify, loginMethods, noticeText, affEnabled, inviteOnly } = params;
  const clauses = (noticeText || "")
    .split(/[。！？!?\n；;，,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const explicitNoInviteClause = clauses.find((c) => NO_INVITE_CLAUSE_RE.test(c)) ?? null;
  const requiredInviteClause =
    clauses.find((c) => !SKIP_REQUIRED_INVITE_RE.test(c) && REQUIRED_INVITE_CLAUSE_RE.test(c)) ?? null;
  const optionalRewardClause =
    clauses.find((c) => !SKIP_INVITE_REWARD_RE.test(c) && OPTIONAL_INVITE_REWARD_RE.test(c)) ?? null;

  const hasInviteLogin = loginMethods.some((m) => INVITE_LOGIN_RE.test(m));
  const requiresInvite = Boolean(inviteOnly || hasInviteLogin || requiredInviteClause);
  const optionalInviteReward = Boolean(optionalRewardClause);
  const explicitNoInvite = Boolean(explicitNoInviteClause);

  const nonInviteMethods = translateLoginMethods(
    loginMethods.filter((m) => !INVITE_LOGIN_RE.test(m)),
  );
  const oauthShort = nonInviteMethods
    .filter((m) => m !== "邮箱注册")
    .map((m) => m.replace(/\s*登录$/, ""));

  const subLabel =
    emailVerify === true
      ? "需邮箱验证"
      : oauthShort.length > 0
        ? `支持 ${oauthShort.slice(0, 2).join("/")}`
        : undefined;

  if (registrationEnabled === false) {
    return {
      label: "暂停注册",
      tone: "danger",
      title: "站方当前关闭新用户注册",
    };
  }

  if (requiresInvite) {
    return {
      label: "需邀请码注册",
      subLabel: emailVerify === true ? "需邮箱验证" : undefined,
      tone: "warn",
      title: requiredInviteClause
        ? `站方要求凭邀请码注册（公告摘录：「${clipSnippet(requiredInviteClause)}」）`
        : "站方注册/登录配置标明需要邀请码",
    };
  }

  if (optionalInviteReward || affEnabled) {
    if (registrationEnabled === true || explicitNoInvite) {
      return {
        label: "免邀请码 · 有邀请奖励",
        subLabel,
        tone: "good",
        title: [
          registrationEnabled === true
            ? "开放注册，无需邀请码"
            : `公告明示无需邀请码（「${clipSnippet(explicitNoInviteClause!)}」）`,
          optionalRewardClause
            ? `公告提及邀请奖励：「${clipSnippet(optionalRewardClause)}」`
            : "站内开启邀请返利活动",
        ].join("；"),
      };
    }
    return {
      label: "有邀请码/返利活动",
      subLabel,
      tone: "good",
      title: optionalRewardClause
        ? `暂未采集到注册开关；公告提及邀请/返利：「${clipSnippet(optionalRewardClause)}」`
        : "暂未采集到注册开关；站内开启邀请返利活动",
    };
  }

  if (registrationEnabled === true) {
    return {
      label: "开放注册 · 无需邀请码",
      subLabel,
      tone: "good",
      title: [
        "站方当前开放新用户注册，未检测到邀请码门槛",
        emailVerify === true ? "注册需邮箱验证" : "",
        oauthShort.length > 0 ? `支持 ${oauthShort.join("/")} 登录` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    };
  }

  if (explicitNoInvite) {
    return {
      label: "无需邀请码",
      subLabel,
      tone: "good",
      title: `公告明示无需邀请码（「${clipSnippet(explicitNoInviteClause!)}」）`,
    };
  }

  return {
    label: "待核实",
    subLabel:
      oauthShort.length > 0
        ? `支持 ${oauthShort.slice(0, 2).join("/")}`
        : emailVerify === true
          ? "需邮箱验证"
          : undefined,
    tone: "neutral",
    title: [
      "暂未采集到注册开关与邀请码要求",
      oauthShort.length > 0 ? `已探测登录方式：${oauthShort.join("/")}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

const INVITE_TONE_CLS: Record<InviteRegStatus["tone"], string> = {
  danger:
    "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75",
  warn: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/90 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/75",
  good: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70",
  neutral:
    "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
};

const INTEL_REDLINE_SHORT: Record<string, { label: string; title: string }> = {
  ban_jailbreak: { label: "禁破甲", title: "站方明示红线：禁破甲/越狱（违规封号）" },
  ban_reverse: { label: "禁逆向", title: "站方明示红线：禁逆向/蒸馏" },
  ban_shared_key: { label: "禁共享", title: "站方明示红线：禁多人共享/转卖" },
  geo_restricted: { label: "限大陆IP", title: "站方明示限制大陆直连/IP 归属" },
  quota_expiry: { label: "有有效期", title: "站方明示额度/卡密有有效期" },
  no_refund: { label: "不退款", title: "站方明示充值/封号不退款" },
  long_context_surcharge: { label: "长文阶梯加价", title: "站方明示长上下文阶梯加价" },
};

interface ProbeChip {
  key: string;
  label: string;
  title?: string;
  tone: "danger" | "good" | "info" | "warn";
  cls: string;
}

function ReportPreviewLine({ item }: { item: VerifReportItem }) {
  const verdict = modelKey(item.verdict);
  const isAlert = ALERT_VERDICT_RE.test(verdict);
  const isPass = PASS_VERDICT_RE.test(verdict);
  const ttlHours = item.ttlHours && item.ttlHours > 0 ? item.ttlHours : 48;
  const timeInfo = describeTimestamp(item.verifiedAt, ttlHours);
  const isCurrentPass = isPass && timeInfo.isCurrentValid;
  const knownModel = item.modelSlug && modelKey(item.modelSlug) !== "unknown";

  const verdictText =
    isPass && !timeInfo.isCurrentValid
      ? `${VERDICTS[verdict] || item.verdict}(历史)`
      : VERDICTS[verdict] || item.verdict;

  const badgeCls = isAlert
    ? "text-rose-700 dark:text-rose-300"
    : isCurrentPass
      ? "text-emerald-700 dark:text-emerald-300"
      : "text-slate-500 dark:text-slate-400";

  const metricBits: string[] = [];
  const validTtft = item.ttftMs != null && Number.isFinite(item.ttftMs) && item.ttftMs > 0;
  const validTps = item.tps != null && Number.isFinite(item.tps) && item.tps > 0;
  const ttftStr = validTtft ? fmtCompactMs(item.ttftMs) : null;
  if (ttftStr) {
    metricBits.push(`首字 ${ttftStr}${validTps ? ` · ${Math.round(item.tps!)}t/s` : ""}`);
  } else if (validTps) {
    metricBits.push(`${Math.round(item.tps!)}t/s`);
  }
  if (item.iqPassed != null && item.iqTotal != null && item.iqTotal > 0) {
    metricBits.push(`题 ${item.iqPassed}/${item.iqTotal}`);
  } else if (metricBits.length === 0 && item.uptime24h != null && Number.isFinite(item.uptime24h)) {
    const pct = Math.round(item.uptime24h * 10) / 10;
    metricBits.push(`通过率 ${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`);
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 py-1 text-[11px] leading-snug tnum">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="font-medium text-slate-700 dark:text-slate-200">
          {item.sourceName || "实测记录"}
        </span>
        <span className={`inline-flex items-center gap-0.5 font-semibold ${badgeCls}`}>
          {isAlert ? (
            <ShieldAlert className="h-3 w-3 shrink-0" />
          ) : isCurrentPass ? (
            <CheckCircle2 className="h-3 w-3 shrink-0" />
          ) : (
            <Clock className="h-3 w-3 shrink-0" />
          )}
          {verdictText}
        </span>
        {knownModel && (
          <span className="max-w-[130px] truncate font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
            {item.modelSlug}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
        {metricBits.length > 0 && (
          <span className="font-mono text-slate-600 dark:text-slate-300">{metricBits.join(" · ")}</span>
        )}
        <span className="text-slate-400 dark:text-slate-500" title={timeInfo.abs || undefined}>
          {timeInfo.short}
        </span>
      </div>
    </li>
  );
}

function ReportRowCompact({ item }: { item: VerifReportItem }) {
  const verdict = modelKey(item.verdict);
  const isAlert = ALERT_VERDICT_RE.test(verdict);
  const isPass = PASS_VERDICT_RE.test(verdict);
  const ttlHours = item.ttlHours && item.ttlHours > 0 ? item.ttlHours : 48;
  const timeInfo = describeTimestamp(item.verifiedAt, ttlHours);
  const isCurrentPass = isPass && timeInfo.isCurrentValid;
  const knownModel = item.modelSlug && modelKey(item.modelSlug) !== "unknown";

  const validTtft = item.ttftMs != null && Number.isFinite(item.ttftMs) && item.ttftMs > 0;
  const validTps = item.tps != null && Number.isFinite(item.tps) && item.tps > 0;
  const ttftStr = validTtft ? fmtCompactMs(item.ttftMs) : null;

  const pillCls = isAlert
    ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300"
    : isCurrentPass
      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300"
      : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px]">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-semibold text-slate-800 dark:text-slate-100">{item.sourceName || "实测来源"}</span>
        <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-[0.5px] text-[10px] font-semibold ${pillCls}`}>
          {isAlert ? <ShieldAlert className="h-2.5 w-2.5" /> : isCurrentPass ? <CheckCircle2 className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
          {isPass && !timeInfo.isCurrentValid ? `${VERDICTS[verdict] || item.verdict}(历史)` : VERDICTS[verdict] || item.verdict}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
          {knownModel ? item.modelSlug : "站级"}
          {item.groupName ? ` · ${item.groupName}` : ""}
        </span>
        <span className="text-[10.5px] text-slate-400 tnum" title={timeInfo.abs || undefined}>
          {timeInfo.label}
        </span>
        {(ttftStr || validTps) && (
          <span className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1.5 py-px font-mono text-[10px] text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
            <Zap className="h-2.5 w-2.5" />
            {ttftStr ? `${ttftStr}${validTps ? `·${Math.round(item.tps!)}t/s` : ""}` : `${Math.round(item.tps!)}t/s`}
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
          原报告 <ExternalLink className="h-2.5 w-2.5" />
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
}: MarketStationDetailsProps) {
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
  ]
    .filter(Boolean)
    .join(" / ");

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
  }, [
    guarded,
    isFree,
    isPerCall,
    selectedQuoteKey,
    selectedQuote?.groupName,
    row.quote.groupName,
    selectedQuote?.inputCny,
    official.inCny,
    truth.officialDiscountFold,
  ]);

  const smartTags = useMemo(() => {
    const tags: Array<{ label: string; cls: string }> = [];
    const obsFreshState = classifyTimestampFreshness(row.quote.fetchedAt, {
      staleAfterHours: 12,
      expiredAfterHours: 48,
    });
    const freshGreen = obsFreshState.state === "fresh" && (truth.uptimeSamples ?? 1) > 0;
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
    return tags.slice(0, 2);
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
  const previewReports = useMemo(() => {
    const pool = matchingReports.length > 0 ? matchingReports : allReports;
    return pool
      .filter((r) => {
        if (!extMonitorProof) return true;
        const duplicatesExtMonitor =
          (r.sourceName || "外部监测") === extMonitorProof.source &&
          r.verifiedAt === extMonitorProof.verifiedAt &&
          r.uptime24h != null &&
          !(r.ttftMs && r.ttftMs > 0) &&
          !(r.tps && r.tps > 0) &&
          !(r.iqTotal && r.iqTotal > 0);
        return !duplicatesExtMonitor;
      })
      .slice(0, 2);
  }, [matchingReports, allReports, extMonitorProof]);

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

  const deepOnboarding = (
    details?.station?.deepProfile as { onboarding?: Record<string, unknown> } | undefined
  )?.onboarding;

  const rawLoginMethods = useMemo(() => {
    const list: string[] = [];
    for (const src of [
      details?.dossierExtra?.loginMethods,
      dossier?.oauthProviders,
      Array.isArray(deepOnboarding?.oauth) ? deepOnboarding.oauth.map((x) => String(x || "")) : undefined,
    ]) {
      if (!src) continue;
      for (const item of src) {
        const s = String(item || "").trim();
        if (s && !list.includes(s)) list.push(s);
      }
    }
    return list;
  }, [details?.dossierExtra?.loginMethods, dossier?.oauthProviders, deepOnboarding?.oauth]);

  const noticeText = (details?.dossierExtra?.fullNotice || dossier?.noticeExcerpt || "").trim();
  const isNoticeLong = noticeText.length > 90;

  const effectiveRegistrationEnabled =
    dossier?.registrationEnabled ??
    passport?.registrationEnabled ??
    (typeof deepOnboarding?.registerEnabled === "boolean" ? deepOnboarding.registerEnabled : null);
  const effectiveEmailVerify =
    dossier?.emailVerify ??
    passport?.emailVerify ??
    (typeof deepOnboarding?.emailVerif === "boolean" ? deepOnboarding.emailVerif : null);

  const inviteStatus = useMemo(
    () =>
      resolveInviteAndRegStatus({
        registrationEnabled: effectiveRegistrationEnabled,
        emailVerify: effectiveEmailVerify,
        loginMethods: rawLoginMethods,
        noticeText,
        affEnabled: deepOnboarding?.affEnabled === true,
        inviteOnly: deepOnboarding?.inviteOnly === true || deepOnboarding?.inviteRequired === true,
      }),
    [
      effectiveRegistrationEnabled,
      effectiveEmailVerify,
      rawLoginMethods,
      noticeText,
      deepOnboarding?.affEnabled,
      deepOnboarding?.inviteOnly,
      deepOnboarding?.inviteRequired,
    ],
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
      intelSig?.peakDropPct ?? (offpeakRate != null ? offpeakRate - peakRate : null);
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
      isWeak,
      isStrong,
      title: `北京时间 20:00–24:00 实测可达率 ${rateText}${peakMs ? `，中位响应 ${peakMs}ms` : ""}${peakSamples >= 3 ? `（${peakSamples} 次采样）` : ""}；${compareText}`,
    };
  }, [intelSig, extraDossier]);

  // Consolidated, deduplicated real probe facts & separate policy redlines
  const {
    probeChips,
    redlineChips,
    testedModelLines,
    trustModelMatchesTarget,
    capModelMatchesTarget,
    imageMatchesTarget,
    hasModelProbedTtftValue,
  } = useMemo(() => {
    const cap = intelSig?.capability ?? extraDossier?.capability ?? null;
    const emeraldCls =
      "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300";
    const roseCls =
      "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300";
    const amberCls =
      "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300";
    const blueCls =
      "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300";
    const slateCls =
      "border-slate-200/90 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300";

    const chips: ProbeChip[] = [];

    // 1. Error still charged
    if (cap?.errorStillCharged === true) {
      chips.push({
        key: "error-charge",
        label: "失败仍扣费",
        title: "实测请求失败时账户余额仍被扣减",
        tone: "danger",
        cls: roseCls,
      });
    }

    // 2. Model authenticity / swap
    const swapReason = trustLayer?.vetoReasons.find((r) => /偷换|不一致|mismatch/i.test(r));
    if (swapReason || cap?.modelMatch === false) {
      chips.push({
        key: "model-match",
        label: "疑似换模型",
        title: swapReason ? `实测发现模型异常：${swapReason}` : "实测返回模型与标称不一致",
        tone: "danger",
        cls: roseCls,
      });
    } else if (cap?.modelMatch === true) {
      chips.push({
        key: "model-match",
        label: "模型对版 ✓",
        title: cap.model ? `实测模型 ${cap.model} 返回与标称一致` : "实测返回模型与标称一致",
        tone: "good",
        cls: emeraldCls,
      });
    }

    // 3. Anti-downgrade
    if (trustLayer?.antiDowngradeStatus === "fail") {
      chips.push({
        key: "anti-downgrade",
        label: "实测降智",
        title: trustLayer.antiDowngradeReason || "真调用防降智测试未通过",
        tone: "danger",
        cls: roseCls,
      });
    } else if (trustLayer?.antiDowngradeStatus === "suspect") {
      chips.push({
        key: "anti-downgrade",
        label: "降智存疑",
        title: trustLayer.antiDowngradeReason || "防降智测试存在异常信号",
        tone: "warn",
        cls: amberCls,
      });
    } else if (trustLayer?.antiDowngradeStatus === "pass") {
      const iqLabel =
        trustLayer.iqPassed != null && trustLayer.iqTotal
          ? `防降智通过 · 题 ${trustLayer.iqPassed}/${trustLayer.iqTotal}`
          : "防降智通过";
      chips.push({
        key: "anti-downgrade",
        label: iqLabel,
        title: trustLayer.antiDowngradeReason || "真调用防降智测试通过",
        tone: "good",
        cls: emeraldCls,
      });
    }

    // 4. Billing consistency (deduplicated across trustLayer & capability; failing ratio read only from failing source)
    const billingFail = trustLayer?.billingStatus === "fail" || cap?.billingConsistent === false;
    if (billingFail) {
      const failRatio =
        trustLayer?.billingStatus === "fail"
          ? trustLayer.billingRatio
          : cap?.billingConsistent === false
            ? cap.billingRatio
            : null;
      const isOvercharge = failRatio != null && Number.isFinite(failRatio) && failRatio > 1.05;
      const rTxt = isOvercharge ? Number(failRatio.toFixed(1)).toString() : "";
      chips.push({
        key: "billing",
        label: isOvercharge ? `多扣 ${rTxt} 倍` : "扣费异常",
        title: isOvercharge
          ? `实测扣费约为公开标价的 ${rTxt} 倍`
          : failRatio != null && Number.isFinite(failRatio) && failRatio > 0
            ? `实测扣费与公开标价不一致（实测比例 ${Number(failRatio.toFixed(2))}×）`
            : "实测扣费与公开标价存在异常偏差",
        tone: "danger",
        cls: roseCls,
      });
    } else if (
      trustLayer?.billingRatio != null &&
      Number.isFinite(trustLayer.billingRatio) &&
      trustLayer.billingRatio > 0
    ) {
      const ratioDisp = Number(trustLayer.billingRatio.toFixed(2));
      chips.push({
        key: "billing",
        label: `实扣 ${ratioDisp}×`,
        title: `实测扣费与公开标价比例为 ${ratioDisp}×`,
        tone: "good",
        cls: emeraldCls,
      });
    } else if (trustLayer?.billingStatus === "pass" || cap?.billingConsistent === true) {
      chips.push({
        key: "billing",
        label: "扣费准确 ✓",
        title: "实测扣费与公开标价一致",
        tone: "good",
        cls: emeraldCls,
      });
    }

    // 5. Concurrency & rate limit (deduplicated; never show 并发稳 ✓ alongside 429 limit breakpoint)
    const hasRateLimit429At = Boolean(
      trustLayer?.rateLimit429At != null &&
        Number.isFinite(trustLayer.rateLimit429At) &&
        trustLayer.rateLimit429At > 0,
    );
    if (
      trustLayer?.maxConcurrencyPassed != null &&
      Number.isFinite(trustLayer.maxConcurrencyPassed) &&
      trustLayer.maxConcurrencyPassed > 0
    ) {
      const conc = Math.round(trustLayer.maxConcurrencyPassed);
      const tps =
        trustLayer.measuredAggTps != null &&
        Number.isFinite(trustLayer.measuredAggTps) &&
        trustLayer.measuredAggTps > 0
          ? Math.round(trustLayer.measuredAggTps)
          : null;
      const tpm =
        trustLayer.measuredTpm != null &&
        Number.isFinite(trustLayer.measuredTpm) &&
        trustLayer.measuredTpm > 0
          ? Math.round(trustLayer.measuredTpm)
          : null;
      chips.push({
        key: "concurrency",
        label: tps ? `实测 ${conc} 并发 · ${tps} TPS` : `实测 ${conc} 并发`,
        title: [
          `并发实压通过 ${conc} 路`,
          tps ? `聚合出字速度 ${tps} TPS` : "",
          tpm ? `实测聚合吞吐约 ${tpm.toLocaleString("zh-CN")} TPM` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        tone: "info",
        cls: blueCls,
      });
    } else if (cap?.rateLimited429 === true) {
      chips.push({
        key: "concurrency",
        label: "并发易限流",
        title: "实测同时发起多路请求时触发限流",
        tone: "danger",
        cls: roseCls,
      });
    } else if (cap?.concurrencyOk === true && !hasRateLimit429At) {
      chips.push({
        key: "concurrency",
        label: "并发稳 ✓",
        title: "实测多路并发稳定通过",
        tone: "good",
        cls: emeraldCls,
      });
    }

    if (hasRateLimit429At) {
      const lim = Math.round(trustLayer!.rateLimit429At!);
      chips.push({
        key: "rate-limit-429",
        label: `${lim} 并发触发限流`,
        title: `压测在 ${lim} 路并发时触发 429 限流`,
        tone: "warn",
        cls: amberCls,
      });
    }

    // 6. Long context (deduplicated across 32K & 16K)
    if (trustLayer?.context32kOk === false) {
      chips.push({
        key: "context",
        label: "32K 长文异常",
        title: "32K 长上下文真调测试出现截断或报错",
        tone: "danger",
        cls: roseCls,
      });
    } else if (cap?.context16kOk === false) {
      chips.push({
        key: "context",
        label: "长文易截断",
        title: "实测长对话内容发生截断或异常",
        tone: "danger",
        cls: roseCls,
      });
    } else if (trustLayer?.context32kOk === true) {
      chips.push({
        key: "context",
        label: "32K 长文通过",
        title: "32K 长上下文真调测试通过",
        tone: "good",
        cls: emeraldCls,
      });
    } else if (cap?.context16kOk === true) {
      chips.push({
        key: "context",
        label: "长文可用 ✓",
        title: "实测长对话内容完整通过",
        tone: "good",
        cls: emeraldCls,
      });
    }

    // 7. Tool calling
    if (cap?.toolCallOk === false) {
      chips.push({
        key: "tool-call",
        label: "调工具失败",
        title: cap.model ? `实测模型 ${cap.model} 工具调用失败` : "实测工具调用未正常返回",
        tone: "danger",
        cls: roseCls,
      });
    } else if (cap?.toolCallOk === true) {
      chips.push({
        key: "tool-call",
        label: "工具可用 ✓",
        title: cap.model ? `实测模型：${cap.model}` : "实测工具调用正常",
        tone: "good",
        cls: emeraldCls,
      });
    }

    // 8. Prompt cache (deduplicated)
    if (trustLayer?.cacheHitVerified === true || cap?.promptCacheHit === true) {
      chips.push({
        key: "cache",
        label: "缓存命中已核",
        title: "实测连续对话成功命中提示词缓存",
        tone: "good",
        cls: emeraldCls,
      });
    } else if (cap?.promptCacheHit === false) {
      chips.push({
        key: "cache",
        label: "实测无缓存",
        title: "实测重复对话未触发缓存省钱",
        tone: "warn",
        cls: amberCls,
      });
    }

    // 9. Thinking support
    if (cap?.thinkingOk === true) {
      chips.push({
        key: "thinking",
        label: "支持思考 ✓",
        title: "实测支持深度思考输出",
        tone: "info",
        cls: blueCls,
      });
    }

    // 10. Image output measurement
    const imgPx = (cap?.imageActualPx || "").trim();
    if (imgPx) {
      const imgPxDisp = imgPx.replace(/\s*x\s*/gi, "×");
      const imgModel = (cap?.imageModel || "").trim();
      const imgSec =
        cap?.imageLatencyMs != null && Number.isFinite(cap.imageLatencyMs) && cap.imageLatencyMs > 0
          ? (cap.imageLatencyMs / 1000).toFixed(1)
          : "";
      chips.push({
        key: "image",
        label: `出图 ${imgPxDisp}${imgSec ? ` · ${imgSec}秒` : ""}`,
        title: [
          imgModel ? `实测生图模型：${imgModel}` : "",
          `实际输出尺寸：${imgPxDisp}`,
          imgSec ? `耗时 ${imgSec}秒` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        tone: "info",
        cls: blueCls,
      });
    }

    // Exact model-match booleans and per-source signal presence
    const trustModel = trustLayer?.testedModel?.trim() || null;
    const capModel = cap?.model?.trim() || null;
    const trustTtftStr = fmtCompactMs(trustLayer?.ttftP50Ms);
    const trustP50Str = fmtCompactMs(trustLayer?.p50Ms);
    const capTtftStr = fmtCompactMs(cap?.ttftMs);
    const capTpsValid = cap?.tps != null && Number.isFinite(cap.tps) && cap.tps > 0;

    const trustHasSignals = Boolean(
      trustLayer &&
        (trustLayer.antiDowngradeStatus != null ||
          (trustLayer.maxConcurrencyPassed != null && trustLayer.maxConcurrencyPassed > 0) ||
          hasRateLimit429At ||
          trustLayer.billingStatus != null ||
          (trustLayer.billingRatio != null && trustLayer.billingRatio > 0) ||
          trustLayer.context32kOk != null ||
          trustLayer.cacheHitVerified != null ||
          trustTtftStr ||
          trustP50Str),
    );
    const capHasSignals = Boolean(
      cap &&
        (cap.errorStillCharged === true ||
          cap.modelMatch != null ||
          cap.billingConsistent != null ||
          cap.rateLimited429 === true ||
          cap.concurrencyOk === true ||
          cap.context16kOk != null ||
          cap.toolCallOk != null ||
          cap.promptCacheHit != null ||
          cap.thinkingOk === true ||
          capTtftStr ||
          capTpsValid),
    );

    const capModelMatchesTarget = Boolean(capHasSignals && capModel && targetKeys.has(modelKey(capModel)));
    const trustModelMatchesTarget = Boolean(
      trustHasSignals && trustModel && targetKeys.has(modelKey(trustModel)),
    );
    const imageMatchesTarget = Boolean(
      imgPx && cap?.imageModel && targetKeys.has(modelKey(cap.imageModel)),
    );

    // 11. Model-scoped TTFT chip when model-level TTFT exists and no latency/ttft chip is shown yet
    const hasModelProbedTtftValue = Boolean(
      truth.hasModelProbedTtft &&
        truth.modelProbedTtftMs != null &&
        Number.isFinite(truth.modelProbedTtftMs) &&
        truth.modelProbedTtftMs > 0,
    );
    const modelTtftStr = hasModelProbedTtftValue ? fmtCompactMs(truth.modelProbedTtftMs) : null;
    const targetTtftAlreadyShown = Boolean(
      (trustModelMatchesTarget && trustTtftStr) || (capModelMatchesTarget && capTtftStr),
    );
    if (modelTtftStr && !targetTtftAlreadyShown) {
      const modelTpsValid =
        truth.modelProbedTps != null && Number.isFinite(truth.modelProbedTps) && truth.modelProbedTps > 0;
      chips.push({
        key: "model-ttft",
        label: `首字 ${modelTtftStr}${modelTpsValid ? ` · ${Math.round(truth.modelProbedTps!)}t/s` : ""}`,
        title: truth.modelProbeSource
          ? `本模型实测首字响应（来源：${truth.modelProbeSource}）`
          : "本模型实测首字响应",
        tone: "info",
        cls: blueCls,
      });
    }

    // Order: danger first, then good, info, warn
    const toneOrder: Record<ProbeChip["tone"], number> = { danger: 0, good: 1, info: 2, warn: 3 };
    chips.sort((a, b) => toneOrder[a.tone] - toneOrder[b.tone]);

    // Separate policy redlines & watch notes
    const redlines: Array<{ key: string; label: string; title?: string; cls: string }> = [];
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
      redlines.push({
        key: `redline-${k}`,
        label: meta.label,
        title: meta.title,
        cls: amberCls,
      });
    }

    const hikes90d =
      intelSig?.priceHikes90d ?? extraDossier?.timeOfDay?.priceHikes90d ?? trustLayer?.priceHikes90d ?? 0;
    if (Number.isFinite(hikes90d) && hikes90d > 0) {
      redlines.push({
        key: "hikes-90d",
        label: `90天涨价 ${hikes90d} 次`,
        title: `近 90 天公开报价监测到上调 ${hikes90d} 次`,
        cls: amberCls,
      });
    }

    const clusterSize =
      intelSig?.clusterSize ?? extraDossier?.ownerCluster?.size ?? trustLayer?.clusterSize ?? null;
    if (clusterSize != null && Number.isFinite(clusterSize) && clusterSize >= 2) {
      const n = Math.round(clusterSize);
      redlines.push({
        key: "owner-cluster",
        label: `同源关联 ${n} 站`,
        title: `检测到同源关联共 ${n} 个域名，可在站点档案查看同主图谱`,
        cls: slateCls,
      });
    }

    // Tested model attribution lines (never misattribute cross-model capability chips to trustLayer.testedModel)
    const modelLines: string[] = [];
    const sameModelCapAndTrust = Boolean(
      trustModel && capModel && modelKey(trustModel) === modelKey(capModel),
    );
    if (trustModel && trustHasSignals) {
      const bits: string[] = [`实测模型 ${trustModel}`];
      const effTtft = trustTtftStr ?? (sameModelCapAndTrust ? capTtftStr : null);
      if (effTtft) bits.push(`首字 ${effTtft}`);
      if (trustP50Str) bits.push(`P50 ${trustP50Str}`);
      else if (sameModelCapAndTrust && capTpsValid) bits.push(`${Math.round(cap!.tps!)} t/s`);
      modelLines.push(bits.join(" · "));
    } else if (!trustModel && (trustTtftStr || trustP50Str)) {
      const bits: string[] = [];
      if (trustTtftStr) bits.push(`首字 ${trustTtftStr}`);
      if (trustP50Str) bits.push(`P50 ${trustP50Str}`);
      modelLines.push(bits.join(" · "));
    }

    if (capModel && capHasSignals && !sameModelCapAndTrust) {
      const bits: string[] = [
        trustModel && trustHasSignals ? `能力探针模型：${capModel}` : `实测模型 ${capModel}`,
      ];
      if (capTtftStr) bits.push(`首字 ${capTtftStr}`);
      if (capTpsValid) bits.push(`${Math.round(cap!.tps!)} t/s`);
      modelLines.push(bits.join(" · "));
    }

    return {
      probeChips: chips,
      redlineChips: redlines,
      testedModelLines: modelLines,
      trustModelMatchesTarget,
      capModelMatchesTarget,
      imageMatchesTarget,
      hasModelProbedTtftValue,
    };
  }, [
    intelSig,
    extraDossier,
    trustLayer,
    targetKeys,
    truth.hasModelProbedTtft,
    truth.modelProbedTtftMs,
    truth.modelProbedTps,
    truth.modelProbeSource,
  ]);

  const hasBodyEvidence = Boolean(
    (trustLayer?.vetoReasons?.length ?? 0) > 0 ||
      probeChips.length > 0 ||
      testedModelLines.length > 0 ||
      extMonitorProof ||
      allReports.length > 0,
  );

  const verifHeaderState = useMemo(() => {
    const hasFailReport = allReports.some((r) => ALERT_VERDICT_RE.test(modelKey(r.verdict)));
    const hasFailChip = probeChips.some((c) => c.tone === "danger");
    const hasHardAlert = Boolean(
      (trustLayer?.vetoReasons?.length ?? 0) > 0 || row.verifLevel === "L2!" || hasFailChip || hasFailReport,
    );
    if (hasHardAlert) {
      return {
        tone: "danger" as const,
        label: "发现异常",
        cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75",
      };
    }
    if (
      hasBodyEvidence &&
      (matchingReports.length > 0 ||
        trustModelMatchesTarget ||
        capModelMatchesTarget ||
        imageMatchesTarget ||
        hasModelProbedTtftValue)
    ) {
      return {
        tone: "model" as const,
        label: "本模型已实测",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/85 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/75",
      };
    }
    if (hasBodyEvidence) {
      return {
        tone: "station" as const,
        label: "全站有实测",
        cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/55 dark:text-blue-300 dark:ring-blue-800/75",
      };
    }
    return {
      tone: "none" as const,
      label: "暂未实测",
      cls: "bg-slate-200/75 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
    };
  }, [
    allReports,
    probeChips,
    trustLayer?.vetoReasons,
    row.verifLevel,
    hasBodyEvidence,
    matchingReports.length,
    trustModelMatchesTarget,
    capModelMatchesTarget,
    imageMatchesTarget,
    hasModelProbedTtftValue,
  ]);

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

  const obsFreshStrict = classifyTimestampFreshness(row.quote.fetchedAt, {
    staleAfterHours: 12,
    expiredAfterHours: 48,
  });
  const obsFresh = describeTimestamp(row.quote.fetchedAt, 48);
  const obsMuted = obsFreshStrict.state !== "fresh" || (truth.uptimeSamples ?? 1) === 0;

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

  const infraText =
    dossier?.infra && (dossier.infra.country || dossier.infra.cdn)
      ? [dossier.infra.country, dossier.infra.cdn === "Cloudflare" ? "CF" : dossier.infra.cdn]
          .filter(Boolean)
          .join("/")
      : null;

  const stationMetaFacts: Array<{ key: string; text: string; cls?: string; title?: string }> = [];
  if (ageTxt) {
    stationMetaFacts.push({
      key: "age",
      text: ageTxt.includes("新站") ? ageTxt : `开站 ${ageTxt}`,
      cls: "font-medium text-slate-700 dark:text-slate-200",
    });
  }
  if (rankTxt) {
    stationMetaFacts.push({
      key: "rank",
      text: rankTxt,
      cls: "font-medium text-slate-700 dark:text-slate-200",
    });
  }
  if (infraText) {
    stationMetaFacts.push({
      key: "infra",
      text: infraText,
    });
  }
  if (verifiedModels && verifiedModels.count > 0) {
    stationMetaFacts.push({
      key: "models",
      text: `可调 ${verifiedModels.count}/${row.modelCount || verifiedModels.count}款`,
      cls:
        verifiedModels.count < row.modelCount * 0.5
          ? "font-medium text-amber-700 dark:text-amber-300"
          : "font-medium text-emerald-700 dark:text-emerald-300",
      title: ["默认 Key 的模型目录，非逐款调用测试", fmtUtcShort(verifiedModels.probedAt)]
        .filter(Boolean)
        .join(" · "),
    });
  } else if (row.modelCount > 0) {
    stationMetaFacts.push({
      key: "models",
      text: `${row.modelCount}款模型`,
    });
  }
  if (supportedClients) {
    stationMetaFacts.push({
      key: "clients",
      text: supportedClients,
    });
  }

  return (
    <div
      className="overflow-hidden rounded-xl border border-slate-200/90 bg-white text-[12px] shadow-2xs divide-y divide-slate-200/75 dark:border-slate-800 dark:bg-slate-900/95 dark:divide-slate-800/80"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Layer 0: Context Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 px-4 py-2.5 dark:bg-slate-950/75">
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
            <span className="max-w-[180px] truncate">{rawModelName}</span>
          </button>

          {activeGroupDesc && (
            <span
              className="hidden max-w-[260px] truncate text-[11px] text-slate-500 xl:inline dark:text-slate-400"
              title={activeGroupDesc}
            >
              · {activeGroupDesc}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {smartTags.map((t) => (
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

      {/* Layer 1: Primary Asymmetric Decision Area (7/12 Price + Onboarding | 5/12 Verification Report) */}
      <div className="grid grid-cols-1 divide-y divide-slate-200/75 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800/80">
        {/* Left Column (7/12): Price Focal Strip + Onboarding & Recharge */}
        <div className="flex min-w-0 flex-col divide-y divide-slate-100 bg-white lg:col-span-7 dark:divide-slate-800/80 dark:bg-slate-900/95">
          {/* Top Sub-zone: Price Focal Strip */}
          <div className="px-4 py-3.5">
            {isPerCall ? (
              <div className="flex flex-wrap items-end justify-between gap-3 tnum">
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    单次调用公开报价
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-[18px] font-bold tracking-tight ${
                      guarded
                        ? "text-amber-700 dark:text-amber-300"
                        : isFree
                          ? "text-emerald-700 dark:text-emerald-300"
                          : "text-slate-950 dark:text-white"
                    }`}
                  >
                    {guarded
                      ? "汇率未核实"
                      : isFree
                        ? "¥0 免费"
                        : `${fmtMoney(selectedQuote?.callCny ?? null)} / 次`}
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    按次计费
                  </span>
                  <Link
                    href={detailHref}
                    className="text-[11px] text-slate-400 transition-colors hover:text-blue-600 hover:underline dark:text-slate-500 dark:hover:text-blue-400"
                    title={obsFresh.abs ? `最近抓取：${obsFresh.abs}（查看完整报价历史）` : "查看完整报价历史"}
                  >
                    抓取 {obsFresh.label}
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="grid flex-1 grid-cols-3 gap-3 sm:gap-5 tnum">
                  {/* Input / 1M */}
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      输入 / 1M
                    </div>
                    {guarded ? (
                      <div
                        className="mt-0.5 truncate font-mono text-[13.5px] leading-tight font-bold tracking-tight text-amber-700 dark:text-amber-300"
                        title={
                          truth.cnyInRange
                            ? `${fmtPriceCompact(truth.cnyInRange[0])}–${fmtPriceCompact(truth.cnyInRange[1])}`
                            : undefined
                        }
                      >
                        {truth.cnyInRange
                          ? `${fmtPriceCompact(truth.cnyInRange[0])}–${fmtPriceCompact(truth.cnyInRange[1])}`
                          : truth.rawUsdIn != null
                            ? `$${truth.rawUsdIn}`
                            : "待核实"}
                      </div>
                    ) : (
                      <div className="mt-0.5 truncate font-mono text-[17px] leading-tight font-bold tracking-tight text-slate-950 dark:text-white">
                        {fmtPriceCompact(selectedQuote?.inputCny)}
                      </div>
                    )}
                    {official.inCny != null && (
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                        官网 {fmtPriceCompact(official.inCny)}
                      </div>
                    )}
                  </div>

                  {/* Output / 1M */}
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      输出 / 1M
                    </div>
                    {guarded ? (
                      <div
                        className="mt-0.5 truncate font-mono text-[13.5px] leading-tight font-bold tracking-tight text-amber-700 dark:text-amber-300"
                        title={
                          truth.cnyOutRange
                            ? `${fmtPriceCompact(truth.cnyOutRange[0])}–${fmtPriceCompact(truth.cnyOutRange[1])}`
                            : undefined
                        }
                      >
                        {truth.cnyOutRange
                          ? `${fmtPriceCompact(truth.cnyOutRange[0])}–${fmtPriceCompact(truth.cnyOutRange[1])}`
                          : truth.rawUsdOut != null
                            ? `$${truth.rawUsdOut}`
                            : "待核实"}
                      </div>
                    ) : (
                      <div className="mt-0.5 truncate font-mono text-[17px] leading-tight font-bold tracking-tight text-slate-950 dark:text-white">
                        {fmtPriceCompact(selectedQuote?.outputCny)}
                      </div>
                    )}
                    {official.outCny != null && (
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                        官网 {fmtPriceCompact(official.outCny)}
                      </div>
                    )}
                  </div>

                  {/* Cache Read / 1M */}
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      缓存读 / 1M
                    </div>
                    {guarded ? (
                      <div className="mt-0.5 text-[13px] font-semibold text-amber-700/85 dark:text-amber-300/85">
                        汇率未核
                      </div>
                    ) : selectedQuote?.cacheCny != null ? (
                      <div className="mt-0.5 truncate font-mono text-[17px] leading-tight font-bold tracking-tight text-slate-800 dark:text-slate-100">
                        {fmtPriceCompact(selectedQuote.cacheCny)}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[13px] font-medium text-slate-400 dark:text-slate-500">
                        未公开
                      </div>
                    )}
                    {official.cacheCny != null && (
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                        官网 {fmtPriceCompact(official.cacheCny)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Official Fold Anchor + Freshness Link */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-100 pt-2 xl:flex-col xl:items-end xl:justify-center xl:border-t-0 xl:border-l xl:pl-4 xl:pt-0 dark:border-slate-800/80">
                  <OfficialPriceScaleBar
                    fold={activeFold}
                    isFree={isFree}
                    rateGuarded={guarded}
                    isExtremeLow={!guarded && row.quote.priceZone === "extreme-low-risk"}
                    compact
                  />
                  <Link
                    href={detailHref}
                    className="text-[11px] text-slate-400 transition-colors hover:text-blue-600 hover:underline tnum dark:text-slate-500 dark:hover:text-blue-400"
                    title={obsFresh.abs ? `最近抓取：${obsFresh.abs}（查看完整报价历史）` : "查看完整报价历史"}
                  >
                    抓取 {obsFresh.label}
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Sub-zone: Onboarding, Invite Code & Payment */}
          <div className="px-4 py-3">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                开户与充值
              </span>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                {isFree ? "0元免费" : isPerCall ? "按次计费" : "按量计费"}
              </span>
            </div>

            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              {/* 1. Registration & Invite Code */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">注册/邀请码</dt>
                <dd
                  className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-right"
                  title={inviteStatus.title}
                >
                  <span
                    className={`inline-flex items-center rounded px-1.5 py-[1px] text-[10.5px] font-semibold ${INVITE_TONE_CLS[inviteStatus.tone]}`}
                  >
                    {inviteStatus.label}
                  </span>
                  {inviteStatus.subLabel && (
                    <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {inviteStatus.subLabel}
                    </span>
                  )}
                </dd>
              </div>

              {/* 2. Bonus & Trial */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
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

              {/* 3. Minimum Top-up */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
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
                      ¥{minTopupDisp} 起充{Number(minTopupDisp) >= 50 ? " (偏高)" : ""}
                    </span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">未公开</span>
                  )}
                </dd>
              </div>

              {/* 4. Payment Methods */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">支付方式</dt>
                <dd
                  className="flex min-w-0 justify-end text-right [&>span]:justify-end"
                  title={payFull || undefined}
                >
                  {payFull ? (
                    <PaymentMethodBadges methods={rawPayMethods} max={4} compact />
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">未公开</span>
                  )}
                </dd>
              </div>

              {/* 5. Recharge Rate */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">充值汇率</dt>
                <dd className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-right tnum">
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                    {effectiveTopup != null && Number.isFinite(effectiveTopup) && !guarded
                      ? `¥${Number(effectiveTopup.toFixed(2))}=$1`
                      : guarded
                        ? "汇率未核"
                        : "站内折算"}
                  </span>
                  {rateStatusBadge && (
                    <span
                      title={rateStatusBadge.title}
                      className={`whitespace-nowrap rounded px-1.5 py-px text-[10px] font-semibold ${rateStatusBadge.cls}`}
                    >
                      {rateStatusBadge.label}
                    </span>
                  )}
                </dd>
              </div>

              {/* 6. Customer Support (single source of truth, never duplicated elsewhere) */}
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">客服售后</dt>
                <dd
                  className="min-w-0 truncate text-right"
                  title={dossier?.supportSummary || passport?.supportSummary || undefined}
                >
                  {trustLayer?.contactTypes && trustLayer.contactTypes.length > 0 ? (
                    <span className="font-medium text-emerald-700 dark:text-emerald-300">
                      {trustLayer.contactTypes.slice(0, 3).join(" / ")}
                    </span>
                  ) : (
                    <span className={`font-medium ${sup.cls}`}>{sup.label}</span>
                  )}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Right Column (5/12): Dedicated 「验真报告」 Module */}
        <div className="flex min-w-0 flex-col justify-between gap-2.5 bg-slate-50/45 px-4 py-3.5 lg:col-span-5 dark:bg-slate-950/35">
          <div className="space-y-2.5">
            {/* Module Header */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                {verifHeaderState.tone === "danger" ? (
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                ) : verifHeaderState.tone === "model" ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : verifHeaderState.tone === "station" ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
                )}
                <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">验真报告</span>
                <span
                  className={`inline-flex items-center rounded px-1.5 py-[1px] text-[10.5px] font-semibold ${verifHeaderState.cls}`}
                >
                  {verifHeaderState.label}
                </span>
              </div>

              {allReports.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  className="shrink-0 text-[11px] font-medium text-blue-600 transition-colors hover:underline tnum dark:text-blue-400"
                >
                  {moreOpen ? "收起报告" : `查看全部报告 (${allReports.length})`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startKeyTest}
                  className="shrink-0 text-[11px] font-medium text-blue-600 transition-colors hover:underline dark:text-blue-400"
                >
                  用 Key 发起验真 →
                </button>
              )}
            </div>

            {/* 1. Hard Risk Alert Banner (only when vetoReasons exist) */}
            {trustLayer && trustLayer.vetoReasons.length > 0 && (
              <div
                className="border-l-2 border-rose-500 pl-2.5 text-[11px] font-medium leading-snug text-rose-700 dark:text-rose-300"
                title={trustLayer.vetoReasons.join(" · ")}
              >
                风险提示：{trustLayer.vetoReasons.join(" · ")}
              </div>
            )}

            {/* 2. Consolidated Real Probe Chips + Tested Model Latency */}
            {(probeChips.length > 0 || testedModelLines.length > 0) && (
              <div className="space-y-1.5">
                {probeChips.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {probeChips.map((chip) => (
                      <span
                        key={chip.key}
                        title={chip.title}
                        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium tnum ${chip.cls}`}
                      >
                        {chip.label}
                      </span>
                    ))}
                  </div>
                )}
                {testedModelLines.length > 0 && (
                  <div className="space-y-0.5 font-mono text-[10.5px] text-slate-500 tnum dark:text-slate-400">
                    {testedModelLines.map((line) => (
                      <div key={line} className="truncate" title={line}>
                        {line}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 3. External Monitor Proof & Top 1-2 Report Previews */}
            {(extMonitorProof || previewReports.length > 0) && (
              <div className="space-y-1">
                {extMonitorProof && (
                  <div className="text-[11px] leading-snug text-slate-700 tnum dark:text-slate-200">
                    <span className="text-slate-500 dark:text-slate-400">外部监测：</span>
                    <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                      {extMonitorProof.source}
                    </span>{" "}
                    通过率 <strong className="font-semibold">{extMonitorProof.pctText}</strong>
                    {extMonitorProof.samplesText ? (
                      <span className="text-slate-400 dark:text-slate-500">
                        （{extMonitorProof.samplesText}）
                      </span>
                    ) : null}
                  </div>
                )}

                {previewReports.length > 0 && (
                  <ul className="divide-y divide-slate-200/60 dark:divide-slate-800/70">
                    {previewReports.map((item, idx) => (
                      <ReportPreviewLine key={`${item.sourceName}-${item.verifiedAt}-${idx}`} item={item} />
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* 4. Honest Empty State */}
            {!hasBodyEvidence && (
              <div className="space-y-2 py-0.5">
                {row.curationReasons && row.curationReasons.length > 0 ? (
                  <div className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{row.curationReasons[0]}</span>
                  </div>
                ) : (
                  <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                    当前暂无实测报告，可直接粘贴你的 API Key 核验模型真伪与扣费。
                  </p>
                )}
                <button
                  type="button"
                  onClick={startKeyTest}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                >
                  <KeyRound className="h-3 w-3 shrink-0" />
                  <span>立即发起 Key 验真</span>
                </button>
              </div>
            )}
          </div>

          {/* 5. Policy Redlines & Watch Notes (only rendered when non-empty) */}
          {redlineChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200/60 pt-2 dark:border-slate-800/70">
              <span className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-400">
                避坑红线
              </span>
              {redlineChips.map((chip) => (
                <span
                  key={chip.key}
                  title={chip.title}
                  className={`inline-flex items-center rounded border px-1.5 py-px text-[10px] font-medium tnum ${chip.cls}`}
                >
                  {chip.label}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Layer 2: Calm Secondary Reference Strip */}
      <div className="bg-slate-50/35 px-4 py-2.5 dark:bg-slate-950/25">
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12 md:gap-0">
          {/* Left (6/12): Running Stability */}
          <div className="min-w-0 space-y-1 md:col-span-6 md:pr-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] tnum">
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">30天可达</span>
              <HeartbeatBarChart hbStrip={row.hbStrip} muted={obsMuted} size="sm" />
              <span
                className={`font-bold ${
                  row.uptime30d != null && row.uptime30d < 80
                    ? "text-rose-600 dark:text-rose-400"
                    : obsMuted
                      ? "text-slate-700 dark:text-slate-200"
                      : "text-slate-900 dark:text-white"
                }`}
              >
                {row.uptime30d != null
                  ? `${Number.isInteger(row.uptime30d) ? row.uptime30d : row.uptime30d.toFixed(1)}%`
                  : "待采样"}
              </span>
              <LatencyBadge
                medianMs={row.medianMs}
                ttftMs={truth.hasModelProbedTtft ? truth.modelProbedTtftMs : null}
                tps={truth.hasModelProbedTtft ? truth.modelProbedTps : null}
                muted={obsMuted}
              />
              {fmtCompactMs(row.p90Ms) && (
                <span
                  className="text-[11px] text-slate-500 dark:text-slate-400"
                  title="P90 慢请求响应耗时"
                >
                  P90 {fmtCompactMs(row.p90Ms)}
                </span>
              )}
              {truth.uptimeSamples != null && truth.uptimeSamples > 0 && (
                <span className="text-[10.5px] text-slate-400 dark:text-slate-500">
                  {truth.uptimeSamples}次巡检
                </span>
              )}
              {passport?.hasStatusPage && dossier?.statusPageMeta?.uptime24h != null && (
                <span className="text-[10.5px] text-slate-400 dark:text-slate-500">
                  · 状态页 {dossier.statusPageMeta.uptime24h}%
                </span>
              )}
            </div>

            {(peakSummary || (telemetry && telemetryBits.length > 0)) && (
              <div
                className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-snug text-slate-500 tnum dark:text-slate-400"
                title={
                  [
                    peakSummary?.title,
                    weekTokInfo && SITE_WEEK_TOKENS_TIP,
                    users && "用户数由站方公开，未独立核验",
                  ]
                    .filter(Boolean)
                    .join(" · ") || undefined
                }
              >
                {peakSummary && (
                  <>
                    <span
                      className={`font-medium ${
                        peakSummary.isWeak
                          ? "text-amber-700 dark:text-amber-300"
                          : peakSummary.isStrong
                            ? "text-emerald-700 dark:text-emerald-300"
                            : "text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      {peakSummary.primary}
                    </span>
                    <span>· {peakSummary.compareText}</span>
                  </>
                )}
                {telemetry &&
                  telemetryBits.map((bit, idx) => (
                    <span
                      key={bit.text}
                      className={bit.muted ? "text-slate-400 dark:text-slate-500" : ""}
                    >
                      {peakSummary || idx > 0 ? " · " : ""}
                      {bit.text}
                    </span>
                  ))}
              </div>
            )}
          </div>

          {/* Right (6/12): Station Background & Announcement */}
          <div className="min-w-0 space-y-1 border-t border-slate-200/65 pt-2 md:col-span-6 md:border-t-0 md:border-l md:pl-4 md:pt-0 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-600 tnum dark:text-slate-300">
              <span className="font-medium text-slate-400 dark:text-slate-500">站方底细</span>
              {stationMetaFacts.length > 0 ? (
                stationMetaFacts.map((fact, idx) => (
                  <span key={fact.key} className={fact.cls} title={fact.title}>
                    {idx > 0 ? "· " : ""}
                    {fact.text}
                  </span>
                ))
              ) : (
                <span className="text-slate-400 dark:text-slate-500">暂无公开底细信息</span>
              )}
            </div>

            {noticeText && (
              <div className="flex items-baseline gap-1.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                <p
                  className={
                    isNoticeLong && !noticeExpanded
                      ? "min-w-0 flex-1 line-clamp-1"
                      : "min-w-0 flex-1 whitespace-pre-line break-words"
                  }
                >
                  <span className="font-medium text-slate-400 dark:text-slate-500">公告：</span>
                  {noticeText}
                </p>
                {isNoticeLong && (
                  <button
                    type="button"
                    onClick={() => setNoticeExpanded((v) => !v)}
                    aria-expanded={noticeExpanded}
                    className="shrink-0 text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    {noticeExpanded ? "收起" : "展开公告"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Layer 3: Distinct Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 px-4 py-2.5 dark:bg-slate-950/65">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={openWindowForKey}
            className="hidden md:inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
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
            className="inline-flex min-h-[28px] items-center rounded-md border border-slate-200/90 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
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
                    : "font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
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
            <span>Key 验真</span>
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
            <span>{moreOpen ? "收起明细" : "完整报告/7关明细"}</span>
            {!moreOpen && allReports.length > 0 && (
              <span className="text-[10.5px] text-slate-400 tnum">({allReports.length})</span>
            )}
            <ChevronDown className={`h-3 w-3 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
          </button>

          <button
            type="button"
            onClick={onOutbound}
            className="inline-flex min-h-[28px] items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <span>去官网</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>
        </div>
      </div>

      {/* Expandable Diagnostics: Full Verification Reports, 7-Gate Details & Mirrors */}
      {moreOpen && (
        <div className="space-y-3 bg-slate-50/45 px-4 py-3 dark:bg-slate-950/35">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1">
                {matchingReports.length > 0 ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5 text-slate-400" />
                )}
                验真证据明细（本模型 {matchingReports.length} 条 / 全站 {allReports.length} 条）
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
              <ul className="divide-y divide-slate-200/70 border-y border-slate-200/75 bg-white/80 dark:divide-slate-800/80 dark:border-slate-800 dark:bg-slate-900/60">
                {allReports.slice(0, 6).map((item, idx) => (
                  <ReportRowCompact key={idx} item={item} />
                ))}
              </ul>
            ) : (
              <div className="border-l-2 border-slate-200 pl-2.5 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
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
