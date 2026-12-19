import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Database,
  Eye,
  FlaskConical,
  Gift,
  GitBranch,
  HelpCircle,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  MessageCircle,
  MoreHorizontal,
  Printer,
  RotateCcw,
  Scale,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Terminal,
  TrendingDown,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  CHANNEL_TAG_MAP,
  computeHiddenCosts,
  fmtAgeShort,
  fmtMoney,
  fmtRank,
  formatRelativeTime,
  getSelfOperatedProfile,
  parseChannelTagCsv,
  PRICE_ZONE_META,
  type ChannelTagId,
  type EvidenceGrade,
  type MarketRow,
  type PriceZone,
  type RateFlag,
  type SevenGatePassport,
  type VerifReportItem,
} from "@relay/shared";
import {
  ApiError,
  fetchMarket,
  fetchPublicAds,
  isMaskedDomain,
  readRowTruth,
  revealSite,
  type AdSlotItem,
  type CurationTierFilter,
  type RowTruth,
} from "../lib/api";
import {
  getGoalModePreset,
  getScenePreset,
  getToolIntentPreset,
  GOAL_MODE_PRESETS,
  parseGoalModeId,
  parseSceneId,
  parseToolIntentId,
  SCENE_PRESETS,
  TOOL_INTENT_PRESETS,
  type GoalModeId,
  type SceneId,
  type ToolIntentId,
} from "../lib/scenePresets";
import { appStore, isSiteSavedInVault, useAppStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { AuthGateWall } from "../components/AuthGateWall";
import { ChannelFilterBar, ChannelTagBadges } from "../components/ChannelTagBadges";
import {
  EnterpriseComplianceRow,
  LowRiskWatchPanel,
  LowRiskWatchTrigger,
} from "../components/PriceShieldBanner";
import { getAdAccentTheme, HomeShowcaseDeck, normalizeAdHref } from "../components/HomeShowcaseDeck";
import { isRateGuarded, PriceDisplay } from "../components/PriceDisplay";
import { PartnerTierBadge } from "../components/PartnerTierBadge";
import { PriceDisclosurePanel } from "../components/PriceDisclosurePanel";
import { SevenGateDetailCard, SmartGateActionButton } from "../components/SevenGateStrip";
import { SelectionSubNav } from "../components/SelectionSubNav";
import {
  AuthenticityFingerprintCell,
  AuthenticityShieldPill,
  formatProtocolCodes,
  resolveAuthenticityShield,
  StabilityMeter,
} from "../components/StabilityMeter";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";
import { StationZeroOpenDossier } from "../components/StationZeroOpenDossier";
import { ModelSelectorBar } from "../components/ModelSelectorBar";
import { Input } from "../components/ui/input";
import {
  PARTNER_TIER_ZERO_WEIGHT_NOTE,
  partnerTierAccentCellClass,
  partnerTierCardClass,
  partnerTierRowClass,
  resolvePartnerTier,
  type PartnerTier,
} from "../lib/partnerTier";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

type QuickTask = "chat" | "code" | "free" | null;
type LaneOption = "standard" | "all" | "caveat" | "welfare";
type KindOption = "token" | "call" | "all";
type SortDir = "asc" | "desc";
type DensityMode = "compact" | "comfortable";
type ViewMode = "table" | "cards";

const TIER1_CRITERIA_TOOLTIP =
  "100% 公开客观准入标准（零自营加权）：本模型已单独实测（或站级 L2+/L4+ 且 30 天在线 ≥97% & 延迟 ≤2.5s）、30 天在线 ≥95%、默认组可用、非极低价异常且无高额起充锁死（≤¥10 或可免试）。";

function parseTierParam(raw: string | null): CurationTierFilter {
  if (raw === "tier1" || raw === "tier2" || raw === "tier3" || raw === "all") return raw;
  return "all";
}

/**
 * Market opens on `all` by default so every priced station is visible immediately.
 * Explicit known scene params (including `personal`) keep their existing behavior.
 */
function parseMarketSceneId(raw: string | null | undefined): SceneId {
  const clean = (raw || "").trim().toLowerCase();
  if (SCENE_PRESETS.some((p) => p.id === clean)) {
    return parseSceneId(clean);
  }
  return "all";
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatMinTopupShort(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "";
  return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(2)));
}

const RATE_GRADE_TIP: Record<EvidenceGrade, string> = {
  "L-A": "已核实实付汇率",
  "L-B": "公告 / 多源交叉确认汇率",
  "L-C": "站点自报汇率，未实扣核实",
  "L-D": "充值系数未知或疑似出厂默认 7.3，拒绝误导折算人民币",
};

const RATE_FLAG_SOURCE: Partial<Record<RateFlag, string>> = {
  VERIFIED: "实扣",
  MULTI_SOURCE: "明文",
  NOTICE_EXPLICIT_RATE: "明文",
  ANCHOR_INFERRED_73: "锚定",
  CLAIMED: "自报",
  LIKELY_TRUE_USD: "按美元",
};

function isRowFreeQuote(row: MarketRow): boolean {
  const { quote } = row;
  const isPerCall = quote.kind === "call" || (quote.callCny != null && quote.monthlyCny == null && quote.inputCny == null);
  return (
    quote.priceZone === "free" ||
    Boolean(quote.isFree) ||
    (isPerCall ? quote.callCny === 0 : quote.inputCny === 0 && (quote.outputCny == null || quote.outputCny === 0))
  );
}

/** Semantic card edge & subtle corner tint for station cards (zero card-inside-card nesting). */
function getStationCardSurfaceClass(opts: {
  isExpanded: boolean;
  isZoneMatch: boolean;
  isWarnOrFlagged: boolean;
  isExtremeLowRisk: boolean;
  partnerTier: PartnerTier;
  isFree: boolean;
  isVerifiedTier: boolean;
}): string {
  const depth =
    "ring-1 ring-slate-950/[0.025] shadow-[0_1px_2px_rgba(15,23,42,0.03),0_8px_20px_-12px_rgba(15,23,42,0.10)]";
  if (opts.isExpanded || opts.isZoneMatch) {
    return `${depth} border-blue-300/90 border-l-[3px] border-l-blue-600 bg-gradient-to-br from-blue-50/55 via-white to-white ring-blue-500/15 dark:border-blue-700 dark:from-blue-950/25 dark:to-slate-900`;
  }
  if (opts.isWarnOrFlagged) {
    return `${depth} border-rose-200/85 border-l-[3px] border-l-rose-400 bg-gradient-to-br from-rose-50/45 via-white to-white dark:border-rose-900/70 dark:from-rose-950/20 dark:to-slate-900`;
  }
  if (opts.isExtremeLowRisk) {
    return `${depth} border-amber-200/90 border-l-[3px] border-l-amber-400 bg-gradient-to-br from-amber-50/45 via-white to-white dark:border-amber-800/80 dark:from-amber-950/20 dark:to-slate-900`;
  }
  if (opts.partnerTier === "self") {
    return `${depth} border-blue-200/85 border-l-[3px] border-l-blue-500 bg-gradient-to-br from-blue-50/55 via-white to-sky-50/35 dark:border-blue-800/75 dark:from-blue-950/25 dark:to-slate-900`;
  }
  if (opts.partnerTier === "certified") {
    return `${depth} border-emerald-200/85 border-l-[3px] border-l-emerald-500 bg-gradient-to-br from-emerald-50/50 via-white to-teal-50/30 dark:border-emerald-800/75 dark:from-emerald-950/25 dark:to-slate-900`;
  }
  if (opts.partnerTier === "affiliate") {
    return `${depth} border-amber-200/85 border-l-[3px] border-l-amber-500 bg-gradient-to-br from-amber-50/45 via-white to-orange-50/20 dark:border-amber-800/75 dark:from-amber-950/20 dark:to-slate-900`;
  }
  if (opts.isFree || opts.isVerifiedTier) {
    return `${depth} border-emerald-200/75 border-l-[3px] border-l-emerald-500/85 bg-gradient-to-br from-emerald-50/35 via-white to-teal-50/25 hover:border-emerald-300 dark:border-emerald-800/60 dark:from-emerald-950/15 dark:to-slate-900`;
  }
  return `${depth} border-slate-200/85 border-l-[3px] border-l-blue-400/55 bg-gradient-to-br from-white via-white to-sky-50/45 hover:border-blue-300/80 hover:border-l-blue-500 dark:border-slate-800 dark:from-slate-900 dark:to-slate-900`;
}

function rateGuardReason(passport: SevenGatePassport | undefined): string {
  switch (passport?.rateFlag) {
    case "USD_FX_CONFLICT":
      return `疑似美元实汇${passport.rateExtracted != null ? ` ¥${passport.rateExtracted}` : ""}`;
    case "SUSPECTED_DEFAULT_73":
      return "疑似默认 7.3";
    case "AMBIGUOUS_73":
      return "7.3 存疑待验";
    default:
      return "系数未知";
  }
}

/** Column 2 · 本模型实付: official-API discount first, unit prices second, honest range when the rate is unverified. */
function RowPriceCell({
  row,
  truth,
  expanded,
  onToggleDetail,
  sortField,
  variant = "full",
}: {
  row: MarketRow;
  truth: RowTruth;
  expanded?: boolean;
  onToggleDetail?: () => void;
  sortField?: string;
  variant?: "full" | "input" | "output";
}) {
  const passport = row.passport;
  const guarded = !isRowFreeQuote(row) && isRateGuarded(passport);
  return (
    <PriceDisplay
      monthlyCny={row.quote.monthlyCny}
      inputCny={row.quote.inputCny}
      outputCny={row.quote.outputCny}
      cacheCny={row.quote.cacheCny}
      priceZone={row.quote.priceZone}
      kind={row.quote.kind}
      callCny={row.quote.callCny}
      groupCount={row.groupCount}
      expanded={expanded}
      onToggleDetail={onToggleDetail}
      rateGrade={passport?.rateGrade}
      rateGuarded={guarded}
      guardReason={guarded ? rateGuardReason(passport) : undefined}
      truth={truth}
      sortField={sortField}
      variant={variant}
    />
  );
}

const PAY_METHOD_SHORT: Record<string, string> = {
  alipay: "支付宝",
  alipay_enabled: "支付宝",
  wechat: "微信",
  wechat_pay: "微信",
  wechat_enabled: "微信",
  wxpay: "微信",
  weixin: "微信",
  stripe: "Stripe",
  card_shop: "发卡网",
  online: "在线支付",
  usdt: "USDT",
  crypto: "USDT",
  trc20: "USDT",
  bank_transfer: "对公转账",
  card: "卡密",
  cdk: "卡密",
  epay: "易支付",
  paypal: "PayPal",
};

const IGNORED_PAY_KEYS = new Set([
  "default_provider",
  "recommended_provider",
  "wechat_sort_order",
  "alipay_sort_order",
]);

function fmtPayMethodShort(raw: string): string {
  const k = raw.trim().toLowerCase();
  if (!k || IGNORED_PAY_KEYS.has(k) || k.endsWith("_sort_order")) return "";
  return PAY_METHOD_SHORT[k] || raw.trim().slice(0, 6);
}

/** Column 3 · 汇率·门槛: the rate, its evidence level/age, plus conditional topup/payment facts when known. */
function RateCell({ row, truth }: { row: MarketRow; truth: RowTruth }) {
  const passport = row.passport;
  const topup = row.topupPrice;
  const hasTopup = topup != null && Number.isFinite(topup) && topup > 0;
  const topupTxt = hasTopup ? Number(topup.toFixed(2)) : null;
  const extracted = passport?.rateExtracted;
  const extractedTxt =
    extracted != null && Number.isFinite(extracted) && extracted > 0 ? Number(extracted.toFixed(2)) : null;
  const guarded = isRateGuarded(passport);
  const flag = passport?.rateFlag;
  const grade = passport?.rateGrade;

  let main: string;
  let mainCls = "text-slate-900 dark:text-slate-100";
  if (flag === "USD_FX_CONFLICT") {
    main =
      topupTxt != null && extractedTxt != null ? `标${topupTxt}实汇${extractedTxt}` : "汇率冲突";
    mainCls = "text-rose-600 dark:text-rose-400";
  } else if (flag === "SUSPECTED_DEFAULT_73" || flag === "AMBIGUOUS_73") {
    main = "7.3 存疑";
    mainCls = "text-rose-600 dark:text-rose-400";
  } else if (guarded) {
    main = "系数未知";
    mainCls = "text-slate-500 dark:text-slate-400";
  } else if (topupTxt != null) {
    main = `¥${topupTxt}=$1`;
  } else if (extractedTxt != null) {
    main = `¥${extractedTxt}=$1`;
  } else {
    main = "未公开";
    mainCls = "text-slate-500 dark:text-slate-400";
  }

  const rateGate = passport?.gates.find((g) => g.key === "rate");
  const whenRaw = rateGate?.probedAt ? formatRelativeTime(rateGate.probedAt) : "";
  const when = whenRaw.replace(/\s+/g, "").replace("小时前", "h前").replace("分钟前", "m前");
  const anchored = Boolean(truth.rateEvidence && /锚定|anchor/i.test(truth.rateEvidence));
  const sourceLabel = guarded ? "待复核" : `${anchored ? "锚定" : (flag && RATE_FLAG_SOURCE[flag]) || "已记录"}${grade ?? ""}`.trim();

  // Conditional Line 3: only rendered when real entry/payment facts exist (never empty placeholders).
  const minTopup = row.dossier?.minTopupCny ?? row.minTopupCny ?? null;
  const payList = Array.from(
    new Set((row.dossier?.payMethods ?? passport?.payMethods ?? []).map(fmtPayMethodShort).filter(Boolean)),
  );
  const regClosed = (row.dossier?.registrationEnabled ?? passport?.registrationEnabled) === false;
  const hasCheckin = Boolean(row.dossier?.checkinEnabled);
  const entryBits: Array<{ text: string; cls?: string }> = [];
  if (regClosed) {
    entryBits.push({ text: "暂停注册", cls: "font-medium text-rose-600 dark:text-rose-400" });
  }
  if (minTopup != null && Number.isFinite(minTopup) && minTopup > 0) {
    entryBits.push({
      text: `起充¥${formatMinTopupShort(minTopup)}`,
      cls: minTopup >= 50 ? "font-medium text-amber-600 dark:text-amber-400" : undefined,
    });
  }
  if (payList.length > 0) {
    entryBits.push({ text: payList.slice(0, 2).join("/") });
  } else if (hasCheckin && !regClosed) {
    entryBits.push({ text: "可签到" });
  }
  if (hasCheckin && payList.length > 0 && entryBits.length < 2) {
    entryBits.push({ text: "可签到" });
  }

  const tip = [
    grade ? RATE_GRADE_TIP[grade] : "",
    whenRaw ? `核验时间：${whenRaw}` : "",
    truth.rateExpired ? "汇率核验已过期，建议充值前核对" : "",
    truth.rateEvidence ? `证据：${truth.rateEvidence}` : "",
    minTopup != null ? `起充门槛：¥${formatMinTopupShort(minTopup)}` : "",
    payList.length > 0 ? `支付方式：${payList.join(" / ")}` : "",
    hasCheckin ? "支持每日签到领额度" : "",
    regClosed ? "站点当前暂停新用户注册" : "",
  ]
    .filter(Boolean)
    .join("；");

  const isHighTrustRate = !guarded && (grade === "L-A" || grade === "L-B" || anchored);
  const trustShort = guarded ? "待核" : isHighTrustRate ? "已核" : passport ? "自报" : "未核";
  const trustTone = guarded
    ? "bg-rose-50 text-rose-600 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300"
    : isHighTrustRate
      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300"
      : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400";

  return (
    <div className="min-w-0 tnum" title={tip || undefined}>
      {/* Line 1: Rate value + inline graphical verification badge (replaces dense 明文L-B·22h前 text line) */}
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className={`truncate text-[13px] font-semibold leading-[18px] ${mainCls}`}>{main}</span>
        <span
          className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[9.5px] font-medium leading-[13px] ${trustTone}`}
          title={`${passport ? sourceLabel : "未核验"}${when && !guarded ? ` · ${when}` : ""}${truth.rateExpired ? " · 核验已过期" : ""}`}
        >
          {isHighTrustRate && <ShieldCheck className="h-2.5 w-2.5 shrink-0" />}
          <span>{trustShort}</span>
        </span>
      </div>
      {/* Line 2: Notable thresholds & payment methods (keep all known methods including Stripe) */}
      {(() => {
        if (!regClosed && !(minTopup != null && Number.isFinite(minTopup) && minTopup > 0) && payList.length === 0 && !hasCheckin) {
          return null;
        }
        return (
          <div className="mt-1 flex items-center gap-1 overflow-hidden whitespace-nowrap text-[10.5px] leading-[14px]">
            {regClosed && (
              <span className="inline-flex shrink-0 items-center rounded bg-rose-50 px-1 py-px font-medium text-rose-600 ring-1 ring-rose-200/70 dark:bg-rose-950/50 dark:text-rose-300">
                暂停注册
              </span>
            )}
            {minTopup != null && Number.isFinite(minTopup) && minTopup > 0 && (
              <span
                className={`inline-flex shrink-0 items-center rounded px-1 py-px font-medium ${
                  minTopup >= 50
                    ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/50 dark:text-amber-300"
                    : "bg-slate-100/90 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                ¥{formatMinTopupShort(minTopup)}起
              </span>
            )}
            {payList.length > 0 && (
              <span className="truncate rounded bg-slate-100/80 px-1 py-px text-slate-500 dark:bg-slate-800/80 dark:text-slate-400">
                {payList.slice(0, 2).join("/")}
              </span>
            )}
            {hasCheckin && !regClosed && (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50/90 px-1 py-px font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Gift className="h-2.5 w-2.5 shrink-0" />
                <span>签到</span>
              </span>
            )}
          </div>
        );
      })()}
    </div>
  );
}

function fmtTrafficRank(rank: number): string {
  return rank >= 10_000 ? `${(rank / 10_000).toFixed(rank < 1_000_000 ? 1 : 0)}万名` : `${Math.round(rank)}名`;
}

function supportLabel(row: MarketRow): string {
  const grade = row.dossier?.supportGrade ?? row.passport?.supportGrade ?? null;
  const summary = row.dossier?.supportSummary ?? row.passport?.supportSummary ?? null;
  if (grade === "NONE") return "无公开客服";
  return grade && summary ? summary : "";
}

function getWindowEntrySummary(passport?: MarketRow["passport"]): {
  winText: string;
  winCls: string;
  entryText: string | null;
  entryCls: string;
  tip: string;
} | null {
  if (!passport) return null;
  const g1 = passport.gates?.find((g) => g.gate === 1 || g.key === "window");
  const effPolicy = g1?.expired ? "UNKNOWN" : passport.gate1Policy;
  const detail = (passport.gate1Detail || g1?.detail || "").trim();

  let winText = "开窗待预探";
  let winCls = "text-slate-400 dark:text-slate-500";
  if (effPolicy === "OPEN") {
    winText = "可站内嵌框";
    winCls = "font-medium text-emerald-600 dark:text-emerald-400";
  } else if (effPolicy === "COMPANION") {
    winText = "需伴侣真窗";
    winCls = "font-medium text-indigo-600 dark:text-indigo-400";
  } else if (effPolicy === "CF_SHIELD" || passport.turnstile === true) {
    winText = "含CF盾·建议真窗";
    winCls = "font-medium text-amber-600 dark:text-amber-400";
  } else if (effPolicy === "BLOCKED" || effPolicy === "REDIRECT") {
    winText = effPolicy === "REDIRECT" ? "外域跳转" : "禁嵌框";
    winCls = "text-slate-500 dark:text-slate-400";
  } else if (detail.includes("无嵌框拦截")) {
    winText = "无嵌框拦截";
    winCls = "font-medium text-teal-600 dark:text-teal-400";
  } else if (detail.includes("超时")) {
    winText = "入口超时";
    winCls = "text-amber-600 dark:text-amber-400";
  }

  let entryText: string | null = null;
  let entryCls = "text-slate-400 dark:text-slate-500";
  if (passport.registrationEnabled === false) {
    entryText = "闭站停注";
    entryCls = "font-medium text-rose-600 dark:text-rose-400";
  } else if (passport.registrationEnabled === true) {
    if (passport.emailVerify === false) {
      entryText = "免邮箱注册";
      entryCls = "text-emerald-600 dark:text-emerald-400";
    } else if (passport.emailVerify === true) {
      entryText = "开放·需邮箱";
    } else {
      entryText = "开放注册";
    }
  } else if (passport.emailVerify === false) {
    entryText = "免邮箱";
  } else if (passport.emailVerify === true) {
    entryText = "需邮箱";
  }

  const tipParts = [
    detail ? `Gate1开窗探测：${detail}${g1?.expired ? "（已超7天需复探）" : ""}` : `开窗状态：${winText}`,
    passport.turnstile === true ? "含 Cloudflare Turnstile 人机验证" : passport.turnstile === false ? "无 Turnstile 人机盾" : "",
    entryText ? `注册门槛：${entryText}` : "",
  ].filter(Boolean);

  return {
    winText,
    winCls,
    entryText,
    entryCls,
    tip: tipParts.join("；"),
  };
}

/** Column 7 · 信任·规模: station age/traffic, 7-gate checkup & after-sales, plus window/entry policy. */
function TrustScaleCell({
  row,
  gatesOpen,
  onToggleGates,
}: {
  row: MarketRow;
  gatesOpen: boolean;
  onToggleGates: () => void;
}) {
  const days = row.domainAgeDays;
  const isNewSite = days != null && Number.isFinite(days) && days >= 0 && days < 90;
  const ageTxt =
    days == null || !Number.isFinite(days) || days < 0 ? "站龄未知" : isNewSite ? "新站" : `站龄${(days / 365).toFixed(1)}年`;
  const trafficTxt = row.trafficRank && row.trafficRank > 0 ? `流量${fmtTrafficRank(row.trafficRank)}` : "未上榜";
  const support = supportLabel(row);
  const isNoSupport = (row.dossier?.supportGrade ?? row.passport?.supportGrade) === "NONE";
  const winEntry = getWindowEntrySummary(row.passport);
  const mainTip = [
    row.trafficRank ? `全球访问热度 ${fmtRank(row.trafficRank)}` : "未进入全球百万流量榜",
    `域名资历：${fmtAgeShort(row.domainAgeDays)}`,
    support ? `售后渠道：${support}` : "",
    `全站收录 ${row.modelCount} 款模型 · ${row.groupCount} 个分组`,
    row.reviewCount > 0 && row.reviewAvg != null ? `社区口碑 ★${row.reviewAvg}（${row.reviewCount} 条评价）` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="min-w-0 space-y-1 tnum">
      <div className="truncate whitespace-nowrap text-[13px] font-semibold leading-[18px] text-slate-900 dark:text-slate-100" title={mainTip}>
        <span className={isNewSite ? "text-amber-600 dark:text-amber-400" : undefined}>{ageTxt}</span>
        <span className="font-normal text-slate-500 dark:text-slate-400"> · {trafficTxt}</span>
      </div>
      <div className="flex min-w-0 items-center gap-0.5 whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
        {row.passport && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleGates();
            }}
            aria-expanded={gatesOpen}
            title={`7 关体检：通过 ${row.passport.passCount} 关、未通过 ${row.passport.failCount} 关，点击${gatesOpen ? "收起" : "展开"}逐关明细`}
            className={`shrink-0 rounded px-0.5 font-medium underline decoration-dotted underline-offset-2 transition-colors ${
              gatesOpen
                ? "bg-blue-600 text-white no-underline"
                : "text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
            }`}
          >
            体检{row.passport.passCount}/7
          </button>
        )}
        {support && (
          <span
            className={`min-w-0 truncate ${isNoSupport ? "font-medium text-rose-600/90 dark:text-rose-400" : ""}`}
            title={isNoSupport ? "未检测到公开客服群或工单（仅公告/文档）" : `公开售后渠道：${support}`}
          >
            · {support}
          </span>
        )}
        {row.modelCount > 0 && (
          <span className="shrink-0 text-slate-400 dark:text-slate-500">
            · {row.modelCount}款
          </span>
        )}
      </div>
      {winEntry && (
        <div
          className="flex min-w-0 items-center gap-1 truncate whitespace-nowrap text-[10.5px] leading-[14px]"
          title={winEntry.tip}
        >
          <span className={`shrink-0 ${winEntry.winCls}`}>{winEntry.winText}</span>
          {winEntry.entryText && (
            <>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
              <span className={`truncate ${winEntry.entryCls}`}>{winEntry.entryText}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RowMoreActionMenu({
  row,
  siteId,
  menuKey,
  modelSlug,
  isOpen,
  isCmp,
  isSaved,
  onToggleOpen,
  onClose,
  onToggleCompare,
  buttonClassName,
}: {
  row: MarketRow;
  siteId: string;
  menuKey: string;
  modelSlug: string;
  isOpen: boolean;
  isCmp: boolean;
  isSaved: boolean;
  onToggleOpen: (key: string) => void;
  onClose: () => void;
  onToggleCompare: (row: MarketRow) => void;
  buttonClassName?: string;
}) {
  return (
    <div className="relative inline-flex">
      <button
        type="button"
        aria-label={`更多操作 · ${row.name}`}
        aria-expanded={isOpen}
        onClick={(e) => {
          e.stopPropagation();
          onToggleOpen(menuKey);
        }}
        className={`inline-flex items-center justify-center rounded-md border transition-colors ${
          buttonClassName || "h-[26px] w-[26px]"
        } ${
          isOpen || isCmp || isSaved
            ? "border-blue-200 bg-blue-50/70 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
            : "border-slate-200/80 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
        }`}
        title="实测、测 Key、存密码本、对比"
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {isOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full z-40 mt-1 w-40 rounded-lg border border-slate-200 bg-white p-1 text-left shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <Link
            href={buildMarketPlaygroundHref(row, modelSlug)}
            onClick={onClose}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-blue-950/60"
          >
            <FlaskConical className="h-3.5 w-3.5 text-blue-500" /> 沙盒实测速度
          </Link>
          <button
            type="button"
            onClick={() => {
              onClose();
              appStore.openKeyTester(
                siteId,
                row.name,
                isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                {
                  model: modelSlug,
                  rawModel: row.quote.rawModelName || undefined,
                  group: row.quote.groupName || undefined,
                  protocol:
                    modelSlug.toLowerCase().includes("claude") && row.hasAnthropic
                      ? "anthropic"
                      : "openai",
                },
              );
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <KeyRound className="h-3.5 w-3.5 text-emerald-600" /> 测我的 Key
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              appStore.saveQuickSiteToVault({
                domain: siteId,
                name: row.name,
                siteToken: row.siteToken,
                baseUrl: isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                model: modelSlug,
                group: row.quote.groupName || undefined,
              });
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-amber-50 hover:text-amber-700 dark:text-slate-200 dark:hover:bg-amber-950/60"
          >
            <Star
              className={`h-3.5 w-3.5 ${
                isSaved
                  ? "fill-amber-500 text-amber-500"
                  : "text-amber-500"
              }`}
            />
            {isSaved ? "已存密码本" : "存进密码本"}
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onToggleCompare(row);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-blue-950/60"
          >
            <Scale className={`h-3.5 w-3.5 ${isCmp ? "text-blue-600" : "text-slate-400"}`} />
            {isCmp ? "移出对比" : "加入对比 (≤4家)"}
          </button>
        </div>
      )}
    </div>
  );
}

function fmtVerifSec(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  return ms < 50 ? "<0.1s" : `${(ms / 1000).toFixed(1)}s`;
}

function getVerdictBadgeMeta(verdict: string | null | undefined): { label: string; cls: string } {
  const v = (verdict || "").trim().toLowerCase();
  if (v === "authentic") {
    return {
      label: "保真",
      cls: "border-emerald-200/90 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/65 dark:text-emerald-300",
    };
  }
  if (v === "verified_live" || v === "pass") {
    return {
      label: "实测通过",
      cls: "border-teal-200/90 bg-teal-50 text-teal-700 dark:border-teal-800/80 dark:bg-teal-950/65 dark:text-teal-300",
    };
  }
  if (v === "downgraded") {
    return {
      label: "疑似降智",
      cls: "border-amber-300/90 bg-amber-50 text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/65 dark:text-amber-300",
    };
  }
  if (v === "fake") {
    return {
      label: "疑似套壳",
      cls: "border-rose-300/90 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/65 dark:text-rose-300",
    };
  }
  if (v === "suspect") {
    return {
      label: "存疑",
      cls: "border-amber-300/90 bg-amber-50 text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/65 dark:text-amber-300",
    };
  }
  return {
    label: verdict?.trim() || "已记录",
    cls: "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  };
}

function VerifReportCard({
  row,
  siteId,
  activeModelSlug,
  modelDisplayName,
  truth,
  onClose,
  onSwitchToOverview,
}: {
  row: MarketRow;
  siteId: string;
  activeModelSlug: string;
  modelDisplayName: string;
  truth: RowTruth;
  onClose: () => void;
  onSwitchToOverview: () => void;
}) {
  const targetSlug = (row.quote.modelSlug || activeModelSlug || "").trim().toLowerCase();
  const shieldState = resolveAuthenticityShield({
    verifLevel: row.verifLevel,
    modelVerifLevel: row.modelVerif?.level,
    modelVerdict: row.modelVerif?.verdict,
    hasModelProbedTtft: truth.hasModelProbedTtft,
    verifReports: row.verifReports,
    modelSlug: targetSlug,
  });

  // Build honest report items strictly from real `verifReports` (or fallback to `modelVerif` if non-unverified).
  const reports: VerifReportItem[] =
    row.verifReports && row.verifReports.length > 0
      ? row.verifReports
      : row.modelVerif && row.modelVerif.level !== "unverified"
        ? [
            {
              tier: row.verifLevel || null,
              verdict: row.modelVerif.verdict || (row.verifLevel === "L2!" ? "suspect" : "verified_live"),
              modelSlug: row.modelVerif.level === "model_verified" ? (row.quote.modelSlug || activeModelSlug) : null,
              uptime24h: row.modelVerif.uptime24h,
              ttftMs: row.modelVerif.ttftMs,
              tps: row.modelVerif.tps,
              sourceName: row.modelVerif.sourceName,
              summary: null,
              sourceUrl: null,
              verifiedAt: row.modelVerif.verifiedAt,
            },
          ]
        : [];

  const hasReports = reports.length > 0;
  const headerTitle = shieldState.isAlert
    ? "检测到降智或套壳风险"
    : shieldState.isVerified || hasReports
      ? "已通过真伪实测"
      : "暂未收到该模型公开验真报告";

  const HeaderIcon = shieldState.isAlert ? ShieldAlert : shieldState.isVerified ? ShieldCheck : Shield;
  const headerIconCls = shieldState.isAlert
    ? "text-rose-600 dark:text-rose-400"
    : shieldState.isVerified
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-slate-400 dark:text-slate-500";
  const headerToneBorder = shieldState.isAlert
    ? "border-rose-200/90 dark:border-rose-900/70"
    : shieldState.isVerified
      ? "border-emerald-200/80 dark:border-emerald-900/60"
      : "border-slate-200/90 dark:border-slate-800";

  return (
    <div
      className={`rounded-xl border bg-white p-3.5 shadow-2xs dark:bg-slate-900 ${headerToneBorder}`}
      aria-label="真伪与实测报告"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5 dark:border-slate-800">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-50 ring-1 ring-slate-200/80 dark:bg-slate-800/80 dark:ring-slate-700">
            <HeaderIcon className={`h-4 w-4 ${headerIconCls}`} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                真伪与实测报告 · {headerTitle}
              </h4>
              <span
                className={`inline-flex items-center rounded border px-1.5 py-px text-[10px] font-semibold ${
                  shieldState.isAlert
                    ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                    : shieldState.tone === "model_verified"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : shieldState.tone === "station_verified"
                        ? "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                        : "border-slate-200 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                }`}
              >
                {shieldState.label}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {row.name} · 目标模型：{modelDisplayName || activeModelSlug}
              {shieldState.tone === "station_verified" ? "（已有站级实测，本模型暂未单独测速）" : ""}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
        >
          <span>收起</span>
          <X className="h-3 w-3" />
        </button>
      </div>

      {/* Body: Real Reports OR Honest Empty State */}
      {hasReports ? (
        <div className="mt-3 space-y-2.5">
          {(() => {
            const bestIq = reports.find((r) => r.iqPassed != null && r.iqTotal != null && r.iqTotal > 0);
            const bestCache = reports.find((r) => r.cacheHitRate != null && Number.isFinite(r.cacheHitRate));
            const bestTtft = reports.find((r) => r.ttftMs != null && Number.isFinite(r.ttftMs) && r.ttftMs > 0);
            return (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/75 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-[10px] text-slate-400">真伪结论</div>
                  <div
                    className={`mt-0.5 text-[11.5px] font-bold ${
                      shieldState.isAlert
                        ? "text-rose-600 dark:text-rose-400"
                        : shieldState.tone === "model_verified"
                          ? "text-emerald-700 dark:text-emerald-300"
                          : "text-slate-700 dark:text-slate-200"
                    }`}
                  >
                    {shieldState.isAlert ? "✕ 疑似套壳/降智" : shieldState.tone === "model_verified" ? "✓ 真模型通过" : shieldState.label}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/75 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-[10px] text-slate-400">防降智 IQ</div>
                  <div className="mt-0.5 font-mono text-[11.5px] font-bold text-slate-800 tnum dark:text-slate-100">
                    {bestIq ? `${bestIq.iqPassed}/${bestIq.iqTotal} 题过` : "暂缺 IQ 记录"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/75 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-[10px] text-slate-400">缓存指纹</div>
                  <div className="mt-0.5 font-mono text-[11.5px] font-bold text-slate-800 tnum dark:text-slate-100">
                    {bestCache?.cacheHitRate != null ? `${Math.round(bestCache.cacheHitRate * 100)}% 命中` : "无字段"}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/75 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-[10px] text-slate-400">实测首字</div>
                  <div className="mt-0.5 font-mono text-[11.5px] font-bold text-slate-800 tnum dark:text-slate-100">
                    {bestTtft ? fmtVerifSec(bestTtft.ttftMs) || "—" : "—"}
                  </div>
                </div>
              </div>
            );
          })()}
          {reports.map((rep, idx) => {
            const vb = getVerdictBadgeMeta(rep.verdict);
            const repSlug = (rep.modelSlug || "").trim();
            const isUnknownSlug = !repSlug || repSlug.toLowerCase() === "unknown";
            const isTargetModel = !isUnknownSlug && repSlug.toLowerCase() === targetSlug;
            const ttftTxt = fmtVerifSec(rep.ttftMs);
            const tpsTxt = rep.tps != null && Number.isFinite(rep.tps) && rep.tps > 0 ? `${Math.round(rep.tps)} tok/s` : "";
            const upTxt =
              rep.uptime24h != null && Number.isFinite(rep.uptime24h) ? `通过率 ${Math.round(rep.uptime24h)}%` : "";
            const iqTxt =
              rep.iqPassed != null && rep.iqTotal != null && rep.iqTotal > 0
                ? `Key智商 ${rep.iqPassed}/${rep.iqTotal}`
                : "";
            const cacheTxt =
              rep.cacheHitRate != null && Number.isFinite(rep.cacheHitRate)
                ? `缓存命中 ${Math.round(rep.cacheHitRate * 100)}%`
                : "";
            const timeTxt = rep.verifiedAt ? formatRelativeTime(rep.verifiedAt) : "";
            const safeSourceUrl =
              rep.sourceUrl && rep.sourceUrl.trim().startsWith("https://") ? rep.sourceUrl.trim() : null;

            const metrics = [
              iqTxt,
              cacheTxt,
              upTxt,
              ttftTxt ? `首字 ${ttftTxt}` : "",
              tpsTxt ? `速度 ${tpsTxt}` : "",
              timeTxt ? `测试时间 ${timeTxt}` : "",
            ].filter(Boolean);

            return (
              <div
                key={`${rep.sourceName || "src"}-${rep.verifiedAt || idx}-${idx}`}
                className="rounded-lg border border-slate-200/80 bg-slate-50/75 p-2.5 dark:border-slate-800 dark:bg-slate-950/60"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {rep.sourceName && (
                      <span className="inline-flex items-center rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-white dark:bg-slate-700 dark:text-slate-100">
                        {rep.sourceName}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${vb.cls}`}
                    >
                      {vb.label}
                    </span>
                    {rep.tier && (
                      <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-400 dark:ring-slate-700">
                        {rep.tier}
                      </span>
                    )}
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10.5px] ${
                        isTargetModel
                          ? "bg-emerald-50 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {isUnknownSlug ? "站级巡测" : isTargetModel ? `本模型 · ${repSlug}` : `关联模型 · ${repSlug}`}
                    </span>
                  </div>

                  {safeSourceUrl && (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:underline dark:text-blue-400 dark:hover:text-blue-300"
                    >
                      <span>查看来源</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </a>
                  )}
                </div>

                {metrics.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] font-medium text-slate-700 tnum dark:text-slate-200">
                    {metrics.map((m, mIdx) => (
                      <span key={mIdx} className="inline-flex items-center gap-2">
                        {mIdx > 0 && <span className="text-slate-300 dark:text-slate-700">·</span>}
                        <span>{m}</span>
                      </span>
                    ))}
                  </div>
                )}

                {rep.summary && (
                  <p className="mt-1.5 break-words text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {rep.summary}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700/80 dark:bg-slate-950/50">
          <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
            当前尚未收录该站针对此模型的公开真伪测试报告，表格中的可达率仅代表网站接口巡检。大额充值前，建议先小额试充并用下方工具自行验证流式响应、Tool Calling、缓存命中与基础智商题。
          </p>
        </div>
      )}

      {/* Action Strip */}
      <div className="mt-3 flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => appStore.openKeyTester(siteId, row.name)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>用我的 Key 跑 4 维深检（流式 / Tool / 缓存 / 智商）</span>
        </button>
        <Link
          href={buildMarketPlaygroundHref(row, activeModelSlug)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
        >
          <FlaskConical className="h-3.5 w-3.5 shrink-0" />
          <span>进入实测沙盒对比</span>
        </Link>
        <button
          type="button"
          onClick={onSwitchToOverview}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-slate-50 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-800 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <span>切换到报价明细</span>
        </button>
      </div>
    </div>
  );
}

function normalizeProtocolChip(proto: string): { key: string; label: string; cls: string; tip: string } {
  const low = proto.trim().toLowerCase();
  if (low === "responses" || low === "openai_responses") {
    return {
      key: "responses",
      label: "Responses",
      cls: "bg-violet-50 text-violet-700 ring-1 ring-violet-200/75 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/75",
      tip: "支持 OpenAI /v1/responses 协议（Codex CLI 等客户端需要）",
    };
  }
  if (low === "anthropic" || low === "claude" || low === "claude/anthropic") {
    return {
      key: "anthropic",
      label: "Claude/Anthropic",
      cls: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/75 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/75",
      tip: "支持 Claude / Anthropic 原生 Messages 接口协议（Claude Code 需要）",
    };
  }
  if (low === "openai" || low === "chat" || low === "openai_chat") {
    return {
      key: "chat",
      label: "Chat",
      cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
      tip: "支持 OpenAI Chat Completions 标准协议",
    };
  }
  if (low === "gemini") {
    return {
      key: "gemini",
      label: "Gemini",
      cls: "bg-sky-50 text-sky-700 ring-1 ring-sky-200/75 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/75",
      tip: "支持 Google Gemini 原生协议",
    };
  }
  return {
    key: low,
    label: proto,
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    tip: `支持 ${proto} 协议`,
  };
}

/** Model-level protocols only: when the quote declares none we say so rather than borrowing the site-wide flag. */
function getNormalizedProtocols(protocols: string[] | undefined) {
  const seen = new Set<string>();
  const out: Array<{ key: string; label: string; cls: string; tip: string }> = [];
  const order: Record<string, number> = { responses: 1, anthropic: 2, chat: 3, gemini: 4 };
  for (const p of protocols ?? []) {
    if (!p || !p.trim()) continue;
    const item = normalizeProtocolChip(p);
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
  }
  out.sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));
  return out;
}

function buildRowQuoteContext(
  row: MarketRow,
  modelSlug: string,
  displayName?: string,
) {
  const isClaude = modelSlug.toLowerCase().includes("claude") && Boolean(row.hasAnthropic);
  const billingMode: "token" | "call" | "free" = row.quote.isFree
    ? "free"
    : row.quote.kind === "call"
      ? "call"
      : "token";
  return {
    modelSlug: row.quote.modelSlug || modelSlug,
    displayName: displayName || row.quote.modelSlug || modelSlug,
    rawModel: row.quote.rawModelName || undefined,
    groupName: row.quote.groupName || undefined,
    groupRatio: row.quote.groupRatio ?? null,
    protocol: isClaude ? ("anthropic" as const) : ("openai" as const),
    billingMode,
    inputCny: row.quote.inputCny ?? null,
    outputCny: row.quote.outputCny ?? null,
    cacheCny: row.quote.cacheCny ?? null,
    callCny: row.quote.callCny ?? null,
    monthlyCny: row.quote.monthlyCny ?? null,
    savingsPct: row.quote.savingsPct ?? null,
    topupPrice: row.topupPrice ?? null,
    minTopupCny: row.minTopupCny ?? null,
    rateEvidence: row.rateEvidence ?? null,
    probedTtftMs: row.hasModelProbedTtft ? (row.modelProbedTtftMs ?? null) : null,
    probedTps: row.hasModelProbedTtft ? (row.modelProbedTps ?? null) : null,
  };
}

function buildMarketSetupHref(
  row: MarketRow,
  activeModelSlug: string,
  activeToolId?: ToolIntentId | null,
): string {
  const qs = new URLSearchParams();
  const slug = row.quote.modelSlug || activeModelSlug;
  qs.set("model", slug);
  if (row.quote.rawModelName) {
    qs.set("rawModel", row.quote.rawModelName);
  }
  if (row.quote.groupName && row.quote.groupName.trim().toLowerCase() !== "default") {
    qs.set("group", row.quote.groupName.trim());
  }
  if (row.name) {
    qs.set("name", row.name);
  }
  qs.set("mode", row.isSelfOperated ? "onekey" : "custom");
  if (row.domain && !isMaskedDomain(row.domain)) {
    qs.set("baseUrl", `https://${row.domain}`);
  }
  const toolPreset = getToolIntentPreset(activeToolId);
  if (toolPreset) {
    qs.set("client", toolPreset.setupClient);
    qs.set("protocol", toolPreset.setupProtocol);
  } else if (
    slug.toLowerCase().includes("claude") &&
    (row.hasAnthropic || row.quote.protocols?.some((p) => p.toLowerCase().includes("anthropic")))
  ) {
    qs.set("client", "claude-code");
    qs.set("protocol", "anthropic");
  }
  return `/setup?${qs.toString()}`;
}

function buildMarketPlaygroundHref(row: MarketRow, activeModelSlug: string): string {
  const qs = new URLSearchParams();
  const slug = row.quote.modelSlug || activeModelSlug;
  qs.set("model", slug);
  if (row.quote.rawModelName) {
    qs.set("rawModel", row.quote.rawModelName);
  }
  if (row.name) {
    qs.set("name", row.name);
  }
  if (row.quote.groupName && row.quote.groupName.trim().toLowerCase() !== "default") {
    qs.set("group", row.quote.groupName.trim());
  }
  if (row.domain && !isMaskedDomain(row.domain)) {
    qs.set("baseUrl", `https://${row.domain}`);
  }
  return `/playground?${qs.toString()}`;
}

/** True only when the site's call name for this model differs from the canonical model name. */
function isNonStandardAlias(
  quote: MarketRow["quote"],
  model: { slug: string; canonical: string; displayName: string } | undefined,
): boolean {
  if (!quote.rawModelName) return false;
  if (quote.rawModelAliasMismatch) return true;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const raw = norm(quote.rawModelName);
  return ![model?.slug, model?.canonical, model?.displayName].some((c) => c && norm(c) === raw);
}

function RawModelCopyChip({
  rawModelName,
  mismatch,
  maxWidthCls = "max-w-[175px]",
}: {
  rawModelName: string;
  mismatch?: boolean;
  maxWidthCls?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await copyTextSafe(rawModelName);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void handleCopy(e)}
      title={
        mismatch
          ? `该站修改了模型名或加了前缀！登录和配客户端时请填写：${rawModelName}（点击一键复制）`
          : `点击一键复制该站精确调用名：${rawModelName}`
      }
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] font-mono text-[10px] leading-tight transition-colors ${
        copied
          ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
          : mismatch
            ? "border-amber-300/90 bg-amber-50/90 font-semibold text-amber-800 hover:bg-amber-100/80 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-900/50"
            : "border-slate-200/90 bg-slate-50/90 text-slate-600 hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:border-blue-700 dark:hover:text-blue-300"
      }`}
    >
      <span className={`truncate ${maxWidthCls}`}>
        {copied ? "已复制" : `${mismatch ? "改名/前缀" : "调用名"}: ${rawModelName}`}
      </span>
      {copied ? <Check className="h-2.5 w-2.5 shrink-0" /> : <Copy className="h-2.5 w-2.5 shrink-0 opacity-75" />}
    </button>
  );
}

function TrialBadgeChip({ row, showUnknown = false }: { row: MarketRow; showUnknown?: boolean }) {
  const badge = row.trialBadge;
  if (!badge) return null;
  if (badge === "free_trial") {
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-emerald-50 px-1.5 py-[1px] text-[10px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
        title="支持免费模型或新客体验额度，可先 0 元试跑"
      >
        可免试
      </span>
    );
  }
  if (badge === "low_min_topup") {
    const amt = formatMinTopupShort(row.minTopupCny);
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-teal-50 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-teal-700 ring-1 ring-teal-200/80 tnum dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
        title={`最低起充门槛较低（${amt ? `¥${amt}` : "≤ ¥5"}），小额试错无压力`}
      >
        {amt ? `¥${amt}起充` : "低起充"}
      </span>
    );
  }
  if (badge === "high_min_topup") {
    const amt = formatMinTopupShort(row.minTopupCny);
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-amber-50 px-1.5 py-[1px] text-[10px] font-semibold leading-tight text-amber-800 ring-1 ring-amber-300/85 tnum dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
        title={`最低起充 ${amt ? `¥${amt}` : "≥ ¥10"} 且无免费试测额度，充值前建议先查口碑或用沙盒对比`}
      >
        {amt ? `¥${amt}起充·无免试` : "高起充·无免试"}
      </span>
    );
  }
  if (showUnknown) {
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-slate-100/85 px-1.5 py-[1px] text-[10px] font-normal leading-tight text-slate-400 dark:bg-slate-800/80 dark:text-slate-500"
        title="该站公开接口未披露最低起充门槛，建议注册后在充值页确认"
      >
        起充未明
      </span>
    );
  }
  return null;
}

const PRICE_ZONE_ORDER: readonly PriceZone[] = [
  "mainstream",
  "low-watch",
  "extreme-low-risk",
  "premium",
  "free",
];

function isZoneIncludedInScene(zone: PriceZone, sceneId: SceneId): boolean {
  if (sceneId === "all") return true;
  if (sceneId === "personal" || sceneId === "production") {
    return zone === "mainstream" || zone === "low-watch" || zone === "premium";
  }
  if (sceneId === "geek") {
    return zone === "free" || zone === "extreme-low-risk" || zone === "low-watch";
  }
  // enterprise filters by supportsInvoice rather than price zone
  return zone !== "free";
}

function renderSceneIcon(id: SceneId) {
  switch (id) {
    case "personal":
      return <Scale className="h-3.5 w-3.5 shrink-0" />;
    case "production":
      return <ShieldCheck className="h-3.5 w-3.5 shrink-0" />;
    case "enterprise":
      return <Building2 className="h-3.5 w-3.5 shrink-0" />;
    case "geek":
      return <FlaskConical className="h-3.5 w-3.5 shrink-0" />;
    case "all":
      return <Layers className="h-3.5 w-3.5 shrink-0" />;
  }
}

/** User-facing labels for scene controls (the API default scene is `all`). */
const SCENE_DISPLAY_LABEL: Partial<Record<SceneId, string>> = {
  all: "全部场景",
};

function getSceneDisplayLabel(id: SceneId): string {
  return SCENE_DISPLAY_LABEL[id] ?? getScenePreset(id).label;
}

const SCENE_ACTIVE_CLS: Record<SceneId, string> = {
  personal:
    "border-blue-500/80 bg-blue-50 text-blue-700 shadow-2xs dark:border-blue-500/70 dark:bg-blue-950/65 dark:text-blue-200",
  production:
    "border-emerald-500/80 bg-emerald-50 text-emerald-800 shadow-2xs dark:border-emerald-500/70 dark:bg-emerald-950/65 dark:text-emerald-200",
  enterprise:
    "border-indigo-500/80 bg-indigo-50 text-indigo-800 shadow-2xs dark:border-indigo-500/70 dark:bg-indigo-950/65 dark:text-indigo-200",
  geek:
    "border-amber-500/85 bg-amber-50 text-amber-900 shadow-2xs dark:border-amber-500/70 dark:bg-amber-950/65 dark:text-amber-200",
  all:
    "border-slate-500/80 bg-slate-900 text-white shadow-2xs dark:border-slate-400/70 dark:bg-slate-100 dark:text-slate-900",
};

const ZONE_PILL_TONE: Record<PriceZone, { active: string; idle: string }> = {
  mainstream: {
    active: "border-slate-400 bg-slate-800 text-white dark:border-slate-400 dark:bg-slate-200 dark:text-slate-900",
    idle: "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
  },
  "low-watch": {
    active: "border-amber-500 bg-amber-600 text-white",
    idle: "border-amber-200/90 bg-amber-50/75 text-amber-800 hover:border-amber-300 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
  },
  "extreme-low-risk": {
    active: "border-rose-500 bg-rose-600 text-white",
    idle: "border-rose-200/90 bg-rose-50/75 text-rose-700 hover:border-rose-300 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300",
  },
  premium: {
    active: "border-indigo-500 bg-indigo-600 text-white",
    idle: "border-indigo-200/90 bg-indigo-50/75 text-indigo-700 hover:border-indigo-300 dark:border-indigo-900/70 dark:bg-indigo-950/40 dark:text-indigo-300",
  },
  free: {
    active: "border-emerald-500 bg-emerald-600 text-white",
    idle: "border-emerald-200/90 bg-emerald-50/75 text-emerald-700 hover:border-emerald-300 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
};

function HiddenCostCompactCell({ row, enterpriseFirst }: { row: MarketRow; enterpriseFirst: boolean }) {
  const hc = computeHiddenCosts({
    uptime30d: row.uptime30d,
    verifTtftMs: row.verifTtftMs,
    medianMs: row.medianMs,
    verifLevel: row.verifLevel,
    hasCaveatGroups: row.hasCaveatGroups,
    topupPrice: row.topupPrice,
    priceZone: row.quote.priceZone ?? null,
    supportsInvoice: row.supportsInvoice,
    supportsContract: row.supportsContract,
    supportsSla: row.supportsSla,
  });

  const retryCls =
    hc.retryRiskLevel === "low"
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
      : hc.retryRiskLevel === "medium"
        ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
        : hc.retryRiskLevel === "high"
          ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400";
  const retryText =
    hc.retryRiskLevel === "low"
      ? "低停服"
      : hc.retryRiskLevel === "medium"
        ? "中波动"
        : hc.retryRiskLevel === "high"
          ? "高风险"
          : "待采样";

  const ttftCls =
    hc.ttftGrade === "fast"
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
      : hc.ttftGrade === "normal"
        ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
        : hc.ttftGrade === "slow"
          ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400";
  const ttftText =
    hc.ttftGrade === "fast"
      ? "站点响应快"
      : hc.ttftGrade === "normal"
        ? "站点响应正常"
        : hc.ttftGrade === "slow"
          ? "站点响应偏慢"
          : "待测速";

  const billingCls =
    hc.billingStars >= 4
      ? "text-slate-700 dark:text-slate-200"
      : hc.billingStars === 3
        ? "text-amber-700 dark:text-amber-300"
        : "text-rose-700 dark:text-rose-300";

  const complianceBadge = hc.hasInvoice ? (
    <span
      className="inline-flex items-center whitespace-nowrap rounded bg-teal-50 px-1 py-[1px] text-[10px] font-medium leading-tight text-teal-700 ring-1 ring-teal-200/75 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70"
      title={`合规支持：${[hc.hasInvoice ? "增值税发票" : "", hc.hasContract ? "书面合同" : "", hc.hasSla ? "SLA 文件" : ""].filter(Boolean).join(" / ")}`}
    >
      {hc.hasContract ? "票·合同" : "可开票"}
    </span>
  ) : (
    <span
      className="inline-flex items-center whitespace-nowrap rounded bg-slate-100 px-1 py-[1px] text-[10px] font-medium leading-tight text-slate-500 dark:bg-slate-800 dark:text-slate-400"
      title={hc.missingCompliance.join(" · ")}
    >
      未登记开票
    </span>
  );

  return (
    <div className="space-y-0.5 text-[10.5px] leading-[15px] tnum">
      <div className="flex items-center gap-1 whitespace-nowrap">
        {enterpriseFirst ? (
          <>
            {complianceBadge}
            <span className={`inline-flex items-center rounded px-1 py-[1px] text-[10px] font-medium leading-tight ${retryCls}`} title={`停服风险：${hc.retryLabel}`}>
              {retryText}
            </span>
          </>
        ) : (
          <>
            <span className={`inline-flex items-center rounded px-1 py-[1px] text-[10px] font-medium leading-tight ${retryCls}`} title={`停服风险：${hc.retryLabel}`}>
              {retryText}
            </span>
            <span className={`inline-flex items-center rounded px-1 py-[1px] text-[10px] font-medium leading-tight ${ttftCls}`} title={`站点响应（非模型出字速度）：${hc.ttftLabel}`}>
              {ttftText}
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className={`font-medium ${billingCls}`} title={`账单透明：${hc.billingLabel}`}>
          账单 ★{hc.billingStars}/5
        </span>
        {enterpriseFirst ? (
          <span className={`inline-flex items-center rounded px-1 py-[1px] text-[10px] font-medium leading-tight ${ttftCls}`} title={`站点响应（非模型出字速度）：${hc.ttftLabel}`}>
            {ttftText}
          </span>
        ) : (
          complianceBadge
        )}
      </div>
    </div>
  );
}

function HiddenCostCardStrip({ row }: { row: MarketRow }) {
  const hc = computeHiddenCosts({
    uptime30d: row.uptime30d,
    verifTtftMs: row.verifTtftMs,
    medianMs: row.medianMs,
    verifLevel: row.verifLevel,
    hasCaveatGroups: row.hasCaveatGroups,
    topupPrice: row.topupPrice,
    priceZone: row.quote.priceZone ?? null,
    supportsInvoice: row.supportsInvoice,
    supportsContract: row.supportsContract,
    supportsSla: row.supportsSla,
  });

  return (
    <div className="mt-2 grid grid-cols-2 gap-1 rounded-lg border border-slate-100 bg-slate-50/70 px-2 py-1.5 text-[10.5px] tnum dark:border-slate-800 dark:bg-slate-950/50">
      <div className="truncate" title={`停服风险：${hc.retryLabel}`}>
        <span className="text-slate-400">停服 </span>
        <span
          className={
            hc.retryRiskLevel === "low"
              ? "font-semibold text-emerald-700 dark:text-emerald-400"
              : hc.retryRiskLevel === "high"
                ? "font-semibold text-rose-700 dark:text-rose-400"
                : "font-medium text-amber-700 dark:text-amber-300"
          }
        >
          {hc.retryRiskLevel === "low"
            ? "低风险"
            : hc.retryRiskLevel === "medium"
              ? "中等"
              : hc.retryRiskLevel === "high"
                ? "较高"
                : "待采样"}
        </span>
      </div>
      <div className="truncate" title={`站点响应（非模型出字速度）：${hc.ttftLabel}`}>
        <span className="text-slate-400">响应 </span>
        <span className="font-medium text-slate-700 dark:text-slate-200">{hc.ttftLabel}</span>
      </div>
      <div className="truncate" title={`账单透明：${hc.billingLabel}`}>
        <span className="text-slate-400">账单 </span>
        <span className="font-semibold text-slate-700 dark:text-slate-200">★{hc.billingStars}/5</span>
      </div>
      <div className="truncate" title={hc.complianceKnown ? "已登记企业合规支持" : hc.missingCompliance.join(" · ")}>
        <span className="text-slate-400">合规 </span>
        <span className={hc.hasInvoice ? "font-semibold text-teal-700 dark:text-teal-300" : "text-slate-500 dark:text-slate-400"}>
          {hc.hasInvoice ? (hc.hasContract ? "可开票·合同" : "可开票") : "未登记开票"}
        </span>
      </div>
    </div>
  );
}

const DEFAULT_SORT_DIR: Record<string, SortDir> = {
  score: "desc",
  value: "desc",
  price: "asc",
  input: "asc",
  output: "asc",
  cache: "asc",
  topup: "asc",
  speed: "asc",
  uptime: "desc",
  traffic: "asc",
  models: "desc",
};

const SORT_LABELS: Record<string, string> = {
  score: "综合推荐",
  value: "性价比",
  price: "月估价",
  input: "输入单价",
  output: "输出单价",
  cache: "缓存单价",
  topup: "充值折算",
  speed: "响应速度",
  uptime: "网站可达率",
  traffic: "流量名次",
  models: "模型数量",
};

const LANE_LABELS: Record<LaneOption, string> = {
  standard: "常规主力组",
  all: "全部渠道(含特惠)",
  caveat: "仅低价特惠组",
  welfare: "仅免费福利组",
};

const KIND_LABELS: Record<KindOption, string> = {
  token: "按量 Token",
  call: "按次计费",
  all: "全部计费",
};

const BUDGET_LABELS: Record<string, string> = {
  m10: "预算 ≤ ¥10/月",
  m30: "预算 ≤ ¥30/月",
  m60: "预算 ≤ ¥60/月",
  d30: "折扣省 70%+",
  d50: "折扣省 50%+",
};

function useDebouncedValue<T>(value: T, delayMs = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

function cleanNumParam(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return "";
  return trimmed;
}

function SortBtn({
  field,
  label,
  activeSort,
  activeDir,
  onSelect,
  title,
}: {
  field: string;
  label: string;
  activeSort: string;
  activeDir: SortDir;
  onSelect: (field: string) => void;
  title?: string;
}) {
  const isActive = activeSort === field;
  return (
    <button
      type="button"
      onClick={() => onSelect(field)}
      title={
        title ||
        `按${label}${isActive ? (activeDir === "asc" ? "（当前升序，点击切降序）" : "（当前降序，点击切升序）") : "排序"}`
      }
      className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11.5px] font-medium transition-colors ${
        isActive
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      }`}
    >
      <span>{label}</span>
      <span
        className={`text-[10px] leading-none ${
          isActive ? "text-blue-600 dark:text-blue-300" : "text-slate-300 dark:text-slate-600"
        }`}
      >
        {isActive ? (activeDir === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}

function InlineSponsorBanner({ slot }: { slot: AdSlotItem }) {
  const [copied, setCopied] = useState(false);
  const theme = getAdAccentTheme(slot.accent);
  const { href: normalizedHref, external } = normalizeAdHref(slot.targetUrl);
  const href = external
    ? buildSelfOpUrl(normalizedHref, "inline_feed", { content: slot.stationDomain || undefined })
    : normalizedHref;

  const handleCopy = async () => {
    if (!slot.promoCode) return;
    try {
      await navigator.clipboard.writeText(slot.promoCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const ctaCls = `inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-amber-700 dark:hover:text-amber-300`;

  return (
    <div
      className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5 overflow-hidden rounded-lg border border-slate-200/85 bg-slate-50/75 px-3 sm:px-3.5 py-2 sm:py-1.5 pl-4 dark:border-slate-800 dark:bg-slate-900/65"
    >
      <span className="absolute inset-y-0 left-0 w-[3px] bg-amber-400/80 dark:bg-amber-500/70" aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
        <span
          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-medium leading-none ${theme.badge}`}
        >
          {slot.badge || "赞助"}
        </span>
        <span className="min-w-0 break-words sm:truncate text-[13px] font-semibold text-slate-900 dark:text-white">
          {slot.title}
        </span>
        {slot.subtitle && (
          <span className="w-full sm:w-auto sm:hidden md:inline truncate text-[11.5px] sm:text-[12px] text-slate-500 dark:text-slate-400">
            {slot.subtitle}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2">
        {slot.promoCode && (
          <button
            type="button"
            onClick={handleCopy}
            title={`点击复制优惠码：${slot.promoCode}`}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center gap-1 rounded border border-dashed border-slate-300 bg-white/90 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span className="text-emerald-700 dark:text-emerald-300">已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-slate-400" />
                <span>{slot.promoCode}</span>
              </>
            )}
          </button>
        )}

        {external ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={ctaCls}>
            <span>{slot.ctaLabel || "立即直达"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : (
          <Link href={href} className={ctaCls}>
            <span>{slot.ctaLabel || "立即直达"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}

function PaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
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

export interface MarketPageProps {
  initialModelSlug?: string;
  fromModelsCatalog?: boolean;
}

export function MarketPage({
  initialModelSlug,
  fromModelsCatalog,
}: MarketPageProps & { params?: unknown } = {}) {
  const { compare, authToken, siteTokenMap, unfilteredMode, vault } = useAppStore();
  const vaultDomainSet = useMemo(() => {
    const s = new Set<string>();
    for (const v of vault) {
      if (v.domain) s.add(v.domain.trim().toLowerCase());
    }
    return s;
  }, [vault]);
  const searchStr = useSearch();
  const [, setLocation] = useLocation();
  const urlKind = useMemo<KindOption>(() => {
    const raw = (new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("kind") || "").trim().toLowerCase();
    if (raw === "call" || raw === "all" || raw === "token") return raw;
    return "token";
  }, [searchStr]);
  const urlToolIntent = useMemo<ToolIntentId | null>(
    () => parseToolIntentId(new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("tool")),
    [searchStr],
  );
  const urlGoalMode = useMemo<GoalModeId | null>(
    () => parseGoalModeId(new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("goal")),
    [searchStr],
  );
  const urlSceneId = useMemo(
    () => parseMarketSceneId(new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("scene")),
    [searchStr],
  );
  const urlTier = useMemo(
    () => parseTierParam(new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("tier")),
    [searchStr],
  );
  const urlIncludeChannels = useMemo(
    () =>
      parseChannelTagCsv(
        new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("channel"),
      ),
    [searchStr],
  );
  const urlExcludeChannels = useMemo(
    () =>
      parseChannelTagCsv(
        new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("excludeChannel"),
      ),
    [searchStr],
  );
  const urlIncludeChannelsKey = urlIncludeChannels.join(",");
  const urlExcludeChannelsKey = urlExcludeChannels.join(",");
  const urlModel = useMemo(() => {
    const raw = new URLSearchParams(
      searchStr || (typeof window !== "undefined" ? window.location.search : ""),
    ).get("model");
    const clean = raw?.trim();
    return clean ? clean : null;
  }, [searchStr]);
  const effectiveUrlModel = useMemo(() => {
    const cleanInitial = initialModelSlug?.trim();
    return cleanInitial ? cleanInitial : urlModel;
  }, [initialModelSlug, urlModel]);
  const initialPreset = getScenePreset(urlSceneId);

  const [scenePreset, setScenePreset] = useState<SceneId>(urlSceneId);
  const [tier, setTier] = useState<CurationTierFilter>(urlTier);
  const [toolIntent, setToolIntent] = useState<ToolIntentId | null>(urlToolIntent);
  const [goalMode, setGoalMode] = useState<GoalModeId | null>(urlGoalMode);
  const [quickTask, setQuickTask] = useState<QuickTask>(() => {
    if (!effectiveUrlModel) return "chat";
    const low = effectiveUrlModel.toLowerCase();
    if (low.includes("deepseek")) return "chat";
    if (low.includes("claude")) return "code";
    return null;
  });
  const [model, setModel] = useState<string>(effectiveUrlModel || "deepseek-v4.1-flash");
  const [sort, setSort] = useState<string>(initialPreset.defaultSort);
  const [dir, setDir] = useState<SortDir>(initialPreset.defaultDir);
  const [budget, setBudget] = useState("");
  const [showHiddenCosts, setShowHiddenCosts] = useState<boolean>(initialPreset.autoShowHiddenCosts);
  const [highlightZone, setHighlightZone] = useState<PriceZone | null>(null);
  const lastUrlSceneRef = useRef<SceneId>(urlSceneId);
  const lastUrlTierRef = useRef<CurationTierFilter>(urlTier);
  const lastUrlModelRef = useRef<string | null>(effectiveUrlModel);
  const lastUrlIncludeChannelsRef = useRef<string>(urlIncludeChannelsKey);
  const lastUrlExcludeChannelsRef = useRef<string>(urlExcludeChannelsKey);

  useEffect(() => {
    if (urlSceneId !== lastUrlSceneRef.current) {
      lastUrlSceneRef.current = urlSceneId;
      const preset = getScenePreset(urlSceneId);
      setScenePreset(urlSceneId);
      setSort(preset.defaultSort);
      setDir(preset.defaultDir);
      setShowHiddenCosts(preset.autoShowHiddenCosts);
      setHighlightZone(null);
      setOnlyFree(false);
      setPage(1);
      setExpandedRow(null);
    }
  }, [urlSceneId]);

  useEffect(() => {
    if (urlTier !== lastUrlTierRef.current) {
      lastUrlTierRef.current = urlTier;
      setTier(urlTier);
      setPage(1);
      setExpandedRow(null);
    }
  }, [urlTier]);

  useEffect(() => {
    if (urlIncludeChannelsKey !== lastUrlIncludeChannelsRef.current) {
      lastUrlIncludeChannelsRef.current = urlIncludeChannelsKey;
      setIncludeChannels(urlIncludeChannels);
      setPage(1);
      setExpandedRow(null);
    }
  }, [urlIncludeChannelsKey, urlIncludeChannels]);

  useEffect(() => {
    if (urlExcludeChannelsKey !== lastUrlExcludeChannelsRef.current) {
      lastUrlExcludeChannelsRef.current = urlExcludeChannelsKey;
      setExcludeChannels(urlExcludeChannels);
      setPage(1);
      setExpandedRow(null);
    }
  }, [urlExcludeChannelsKey, urlExcludeChannels]);

  useEffect(() => {
    if (effectiveUrlModel && effectiveUrlModel !== lastUrlModelRef.current) {
      lastUrlModelRef.current = effectiveUrlModel;
      setModel(effectiveUrlModel);
      const low = effectiveUrlModel.toLowerCase();
      setQuickTask(low.includes("deepseek") ? "chat" : low.includes("claude") ? "code" : null);
      setPage(1);
      setExpandedRow(null);
    }
  }, [effectiveUrlModel]);

  const activePreset = useMemo(() => getScenePreset(scenePreset), [scenePreset]);

  // Progressive-disclosure toggles for secondary header panels (0px height by default, 1-click expand)
  const [showLegend, setShowLegend] = useState(false);
  const [corpusOpen, setCorpusOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState<boolean>(() => Boolean(urlToolIntent || urlGoalMode));

  // High-density defaults: compact table view
  const [density, setDensity] = useState<DensityMode>("compact");
  const [viewMode, setViewMode] = useState<ViewMode>("table");

  // Advanced price, channel & capability filter drawer + collapsible low-price watch
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [lane, setLane] = useState<LaneOption>("standard");
  const [kind, setKind] = useState<KindOption>(urlKind);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [maxInput, setMaxInput] = useState("");
  const [maxOutput, setMaxOutput] = useState("");
  const [maxCache, setMaxCache] = useState("");
  const [maxTopup, setMaxTopup] = useState("");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyPartner, setOnlyPartner] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyCache, setOnlyCache] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [onlyVerifiedRate, setOnlyVerifiedRate] = useState(false);
  const [onlyHasSupport, setOnlyHasSupport] = useState(false);
  const [onlyLowTrial, setOnlyLowTrial] = useState(false);
  const [onlyModelVerified, setOnlyModelVerified] = useState(false);
  const [includeChannels, setIncludeChannels] = useState<ChannelTagId[]>(urlIncludeChannels);
  const [excludeChannels, setExcludeChannels] = useState<ChannelTagId[]>(urlExcludeChannels);
  const [onlyCheckin, setOnlyCheckin] = useState(false);
  const [onlyOauth, setOnlyOauth] = useState(false);
  const [dedup, setDedup] = useState(true);

  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [inspectRow, setInspectRow] = useState<MarketRow | null>(null);
  useEffect(() => {
    if (!inspectRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInspectRow(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectRow]);
  const [expandedRow, setExpandedRow] = useState<{
    domain: string;
    focus?: "overview" | "mirrors" | "passport" | "verif";
  } | null>(null);
  const [openActionRow, setOpenActionRow] = useState<string | null>(null);
  useEffect(() => {
    if (!openActionRow) return;
    const onClose = () => setOpenActionRow(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenActionRow(null);
    };
    window.addEventListener("click", onClose);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", onClose);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openActionRow]);

  const dq = useDebouncedValue(q.trim(), 220);
  const dMinPrice = useDebouncedValue(cleanNumParam(minPrice), 260);
  const dMaxPrice = useDebouncedValue(cleanNumParam(maxPrice), 260);
  const dMaxInput = useDebouncedValue(cleanNumParam(maxInput), 260);
  const dMaxOutput = useDebouncedValue(cleanNumParam(maxOutput), 260);
  const dMaxCache = useDebouncedValue(cleanNumParam(maxCache), 260);
  const dMaxTopup = useDebouncedValue(cleanNumParam(maxTopup), 260);

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: [
      "market",
      scenePreset,
      tier,
      model,
      sort,
      dir,
      budget,
      lane,
      kind,
      dMinPrice,
      dMaxPrice,
      dMaxInput,
      dMaxOutput,
      dMaxCache,
      dMaxTopup,
      onlyVerified,
      onlyPartner,
      onlyFree,
      onlyClean,
      onlyCache,
      onlyClaudeCode,
      onlyVerifiedRate,
      onlyHasSupport,
      onlyLowTrial,
      onlyModelVerified,
      includeChannels,
      excludeChannels,
      onlyCheckin,
      onlyOauth,
      dedup,
      dq,
      page,
      Boolean(authToken),
      unfilteredMode,
    ],
    queryFn: () =>
      fetchMarket({
        scene: scenePreset,
        tier,
        model,
        sort,
        dir,
        budget,
        lane,
        kind,
        minPrice: dMinPrice || undefined,
        maxPrice: dMaxPrice || undefined,
        maxInput: dMaxInput || undefined,
        maxOutput: dMaxOutput || undefined,
        maxCache: dMaxCache || undefined,
        maxTopup: dMaxTopup || undefined,
        onlyVerified,
        onlyPartner,
        onlyFree,
        onlyClean,
        onlyCache,
        onlyClaudeCode,
        onlyVerifiedRate,
        onlyHasSupport,
        onlyLowTrial,
        onlyModelVerified,
        channel: includeChannels.length > 0 ? includeChannels : undefined,
        excludeChannel: excludeChannels.length > 0 ? excludeChannels : undefined,
        onlyCheckin,
        onlyOauth,
        dedup,
        q: dq,
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: (count, err) =>
      !(
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403 || err.status === 429 || err.code === "pagination_limit" || err.code === "auth_required")
      ) && count < 2,
  });

  const isPaginationLimit = isError && error instanceof ApiError && error.code === "pagination_limit";
  const isAuthRequired =
    isError && error instanceof ApiError && (error.status === 401 || error.code === "auth_required");
  const isAnonPreview = Boolean(data?.authGate?.required);

  const sceneFilterCounts = useMemo(() => {
    const zc = data?.priceZoneCounts;
    if (!zc) return null;
    const extreme = zc["extreme-low-risk"] ?? 0;
    const free = zc.free ?? 0;
    const allPool = extreme + free + (zc["low-watch"] ?? 0) + (zc.mainstream ?? 0) + (zc.premium ?? 0);
    return {
      allPool,
      extreme,
      free,
      personalExcludedZones: extreme + free,
      visible: data?.pagination.total ?? null,
    };
  }, [data?.priceZoneCounts, data?.pagination.total]);

  const isRowInCompare = (row: MarketRow) => {
    const siteId = row.siteToken || row.domain;
    const mapped = siteTokenMap[siteId];
    return (
      compare.includes(siteId) ||
      compare.includes(row.domain) ||
      Boolean(mapped && compare.includes(mapped))
    );
  };

  const toggleRowCompare = (row: MarketRow) => {
    const siteId = row.siteToken || row.domain;
    if (!compare.includes(siteId) && compare.includes(row.domain)) {
      appStore.toggleCompare(row.domain);
    } else {
      appStore.toggleCompare(siteId);
    }
  };

  // Shared cache with HomeShowcaseDeck (single deduplicated network call)
  const adsQuery = useQuery({
    queryKey: ["public-ads"],
    queryFn: () => fetchPublicAds(),
    staleTime: 120_000,
    retry: 1,
  });

  const inlineSponsor = useMemo(() => {
    const slots = adsQuery.data?.slots ?? [];
    return (
      slots
        .filter((s) => s.isActive && s.placement === "inline_feed")
        .sort((a, b) => a.priority - b.priority || a.id - b.id)[0] ?? null
    );
  }, [adsQuery.data?.slots]);

  const resetPage = () => {
    setPage(1);
    setExpandedRow(null);
  };

  const selectModelSlug = (nextSlug: string) => {
    const isSame = nextSlug === model;
    lastUrlModelRef.current = nextSlug;
    setModel(nextSlug);
    const sp = new URLSearchParams(
      searchStr || (typeof window !== "undefined" ? window.location.search : ""),
    );
    if (fromModelsCatalog) {
      sp.delete("model");
      const qs = sp.toString();
      setLocation(`/model/${encodeURIComponent(nextSlug)}${qs ? `?${qs}` : ""}`, {
        replace: isSame,
      });
      return;
    }
    if (sp.has("model")) {
      sp.set("model", nextSlug);
      setLocation(`/?${sp.toString()}`, { replace: true });
    }
  };

  const handleRowOutbound = async (row: MarketRow) => {
    const siteId = row.siteToken || row.domain;
    if (!authToken) {
      if (row.isSelfOperated) {
        const selfProfile = getSelfOperatedProfile(row.domain);
        if (selfProfile) {
          const selfUrl = buildSelfOpUrl(
            `https://${selfProfile.canonicalDomain}/`,
            "market_outbound",
            { content: selfProfile.canonicalDomain },
          );
          window.open(selfUrl, "_blank", "noopener,noreferrer");
          return;
        }
      }
      appStore.openAuthGate("免费登录后即可解锁站点真实地址并直达官网", "register");
      return;
    }
    const popup = window.open("", "_blank");
    if (popup) {
      popup.opener = null;
    }
    try {
      const res = await revealSite(siteId, "visit");
      appStore.rememberSiteToken(siteId, res.domain);
      const rawTargetUrl = res.goUrl || res.baseUrl || `https://${res.domain}`;
      const targetUrl = buildSelfOpUrl(rawTargetUrl, "market_outbound", {
        content: res.domain,
      });
      if (popup && !popup.closed) {
        popup.location.replace(targetUrl);
      } else {
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      if (popup && !popup.closed) {
        popup.close();
      }
      if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
        appStore.openAuthGate("免费登录后即可解锁站点真实地址并直达官网", "register");
        return;
      }
      appStore.openMiniBrowser(siteId, row.name, row.siteToken);
    }
  };

  const selectScenePreset = (nextId: SceneId, nextHighlightZone: PriceZone | null = null) => {
    const preset = getScenePreset(nextId);
    lastUrlSceneRef.current = nextId;
    setScenePreset(nextId);
    setSort(preset.defaultSort);
    setDir(preset.defaultDir);
    setShowHiddenCosts(preset.autoShowHiddenCosts);
    setHighlightZone(nextHighlightZone);
    if (nextId !== "geek") {
      setOnlyFree(false);
    }
    resetPage();
    const sp = new URLSearchParams(
      searchStr || (typeof window !== "undefined" ? window.location.search : ""),
    );
    sp.set("scene", nextId);
    if (fromModelsCatalog) {
      sp.delete("model");
      setLocation(`/model/${encodeURIComponent(model)}?${sp.toString()}`, { replace: true });
    } else {
      setLocation(`/?${sp.toString()}`, { replace: true });
    }
  };

  const handleZonePillClick = (zone: PriceZone) => {
    if (!isZoneIncludedInScene(zone, scenePreset)) {
      const targetScene: SceneId = zone === "free" ? "geek" : "all";
      selectScenePreset(targetScene, zone);
      return;
    }
    setHighlightZone((prev) => (prev === zone ? null : zone));
  };

  const handleSort = (nextSort: string) => {
    if (sort === nextSort) {
      setDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSort(nextSort);
      setDir(DEFAULT_SORT_DIR[nextSort] ?? "desc");
    }
    setQuickTask(null);
    resetPage();
  };

  const toggleExpand = (domain: string, focus: "overview" | "mirrors" | "passport" | "verif" = "overview") => {
    setExpandedRow((prev) => (prev && prev.domain === domain && prev.focus === focus ? null : { domain, focus }));
  };

  const resetAllFilters = () => {
    setTier("all");
    setBudget("");
    setLane("standard");
    setKind("token");
    setMinPrice("");
    setMaxPrice("");
    setMaxInput("");
    setMaxOutput("");
    setMaxCache("");
    setMaxTopup("");
    setOnlyVerified(false);
    setOnlyFree(false);
    setOnlyClean(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
    setOnlyVerifiedRate(false);
    setOnlyHasSupport(false);
    setOnlyLowTrial(false);
    setOnlyModelVerified(false);
    setOnlyPartner(false);
    setIncludeChannels([]);
    setExcludeChannels([]);
    setOnlyCheckin(false);
    setOnlyOauth(false);
    setDedup(true);
    setQ("");
    setQuickTask(null);
    setHighlightZone(null);
    resetPage();
  };

  const handleQuickChannelClick = (tag: ChannelTagId) => {
    setIncludeChannels((prev) =>
      prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag],
    );
    setExcludeChannels((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : prev));
    resetPage();
  };

  const selectCurationTier = (nextTier: CurationTierFilter) => {
    setTier(nextTier);
    resetPage();
  };

  const applyChatScene = () => {
    const target =
      data?.flagships?.find((m) => m.family === "deepseek" || m.slug.includes("deepseek"))?.slug ||
      "deepseek-v4.1-flash";
    setQuickTask("chat");
    selectModelSlug(target);
    setSort("value");
    setDir("desc");
    setLane("standard");
    setKind("token");
    setOnlyClean(false);
    setOnlyFree(false);
    setOnlyVerified(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
    setBudget("");
    resetPage();
  };

  const applyCodeScene = () => {
    const target =
      data?.flagships?.find((m) => m.family === "claude" || m.slug.includes("claude"))?.slug ||
      "claude-sonnet-5-5";
    setToolIntent("claude-code");
    setQuickTask("code");
    selectModelSlug(target);
    setSort("score");
    setDir("desc");
    setLane("standard");
    setKind("token");
    setOnlyClean(false);
    setOnlyFree(false);
    setOnlyVerified(false);
    setOnlyCache(false);
    setOnlyClaudeCode(true);
    setBudget("");
    resetPage();
  };

  const applyToolIntent = (id: ToolIntentId) => {
    const preset = getToolIntentPreset(id);
    if (!preset) return;
    if (toolIntent === id) {
      setToolIntent(null);
      if (preset.requireAnthropic) setOnlyClaudeCode(false);
      resetPage();
      return;
    }
    setToolIntent(id);
    setQuickTask(id === "claude-code" ? "code" : id === "chat" ? "chat" : null);
    selectModelSlug(preset.defaultModel);
    setKind(preset.kind);
    setLane("standard");
    setOnlyClaudeCode(preset.requireAnthropic);
    setOnlyFree(false);
    resetPage();
  };

  const applyGoalMode = (id: GoalModeId) => {
    const preset = getGoalModePreset(id);
    if (!preset) return;
    if (goalMode === id) {
      setGoalMode(null);
      setOnlyClean(false);
      setOnlyLowTrial(false);
      resetPage();
      return;
    }
    setGoalMode(id);
    selectScenePreset(preset.scene);
    setSort(preset.sort);
    setDir(preset.dir);
    setOnlyClean(preset.onlyClean);
    setOnlyLowTrial(preset.onlyLowTrial);
    resetPage();
  };

  const applyFreeScene = () => {
    setQuickTask("free");
    if (scenePreset === "personal" || scenePreset === "production" || scenePreset === "enterprise") {
      lastUrlSceneRef.current = "geek";
      setScenePreset("geek");
      const sp = new URLSearchParams(
        searchStr || (typeof window !== "undefined" ? window.location.search : ""),
      );
      sp.set("scene", "geek");
      if (fromModelsCatalog) {
        sp.delete("model");
        setLocation(`/model/${encodeURIComponent(model)}?${sp.toString()}`, { replace: true });
      } else {
        setLocation(`/?${sp.toString()}`, { replace: true });
      }
    }
    setOnlyFree(true);
    setOnlyClean(false);
    setOnlyVerified(false);
    setLane("all");
    setKind("all");
    setSort("score");
    setDir("desc");
    setBudget("");
    resetPage();
  };

  const activeAdvancedChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (minPrice.trim() || maxPrice.trim()) {
      const txt =
        minPrice.trim() && maxPrice.trim()
          ? `月估 ¥${minPrice.trim()}–¥${maxPrice.trim()}`
          : minPrice.trim()
            ? `月估 ≥ ¥${minPrice.trim()}`
            : `月估 ≤ ¥${maxPrice.trim()}`;
      chips.push({
        key: "monthly",
        label: txt,
        clear: () => {
          setMinPrice("");
          setMaxPrice("");
          resetPage();
        },
      });
    }
    if (maxInput.trim()) {
      chips.push({
        key: "maxInput",
        label: `输入 ≤ ¥${maxInput.trim()}`,
        clear: () => {
          setMaxInput("");
          resetPage();
        },
      });
    }
    if (maxOutput.trim()) {
      chips.push({
        key: "maxOutput",
        label: `输出 ≤ ¥${maxOutput.trim()}`,
        clear: () => {
          setMaxOutput("");
          resetPage();
        },
      });
    }
    if (maxCache.trim()) {
      chips.push({
        key: "maxCache",
        label: `缓存 ≤ ¥${maxCache.trim()}`,
        clear: () => {
          setMaxCache("");
          resetPage();
        },
      });
    }
    if (maxTopup.trim()) {
      chips.push({
        key: "maxTopup",
        label: `充值折算 ≤ ¥${maxTopup.trim()}=$1`,
        clear: () => {
          setMaxTopup("");
          resetPage();
        },
      });
    }
    if (lane !== "standard") {
      chips.push({
        key: "lane",
        label: LANE_LABELS[lane],
        clear: () => {
          setLane("standard");
          resetPage();
        },
      });
    }
    if (kind !== "token") {
      chips.push({
        key: "kind",
        label: KIND_LABELS[kind],
        clear: () => {
          setKind("token");
          resetPage();
        },
      });
    }
    if (onlyVerified) {
      chips.push({
        key: "onlyVerified",
        label: "仅人工实测站",
        clear: () => {
          setOnlyVerified(false);
          resetPage();
        },
      });
    }
    if (onlyCache) {
      chips.push({
        key: "onlyCache",
        label: "仅标明缓存折扣",
        clear: () => {
          setOnlyCache(false);
          resetPage();
        },
      });
    }
    if (onlyClaudeCode) {
      chips.push({
        key: "onlyClaudeCode",
        label: "Claude Code 原生",
        clear: () => {
          setOnlyClaudeCode(false);
          resetPage();
        },
      });
    }
    if (onlyClean) {
      chips.push({
        key: "onlyClean",
        label: "仅纯常规站",
        clear: () => {
          setOnlyClean(false);
          resetPage();
        },
      });
    }
    if (!dedup) {
      chips.push({
        key: "dedup",
        label: "已展开全部镜像域",
        clear: () => {
          setDedup(true);
          resetPage();
        },
      });
    }
    return chips;
  }, [
    minPrice,
    maxPrice,
    maxInput,
    maxOutput,
    maxCache,
    maxTopup,
    lane,
    kind,
    onlyVerified,
    onlyCache,
    onlyClaudeCode,
    onlyClean,
    dedup,
  ]);

  const activeAdvancedCount = activeAdvancedChips.length;
  const activeVetoCount =
    (onlyVerifiedRate ? 1 : 0) +
    (onlyHasSupport ? 1 : 0) +
    (onlyLowTrial ? 1 : 0) +
    (onlyModelVerified ? 1 : 0);
  const activeChannelFilterCount =
    includeChannels.length + excludeChannels.length + (onlyCheckin ? 1 : 0) + (onlyOauth ? 1 : 0);

  const activeSummaryChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [
      ...activeAdvancedChips,
    ];
    if (budget) {
      chips.push({
        key: "budget",
        label: BUDGET_LABELS[budget] || budget,
        clear: () => {
          setBudget("");
          resetPage();
        },
      });
    }
    if (onlyFree) {
      chips.push({
        key: "onlyFree",
        label: "0 元免费试",
        clear: () => {
          setOnlyFree(false);
          resetPage();
        },
      });
    }
    if (onlyPartner) {
      chips.push({
        key: "onlyPartner",
        label: "仅看 自营 / 认证 / 合作",
        clear: () => {
          setOnlyPartner(false);
          resetPage();
        },
      });
    }
    if (highlightZone) {
      chips.push({
        key: "highlightZone",
        label: `高亮：${PRICE_ZONE_META[highlightZone]?.shortLabel || highlightZone}`,
        clear: () => setHighlightZone(null),
      });
    }
    if (onlyVerifiedRate) {
      chips.push({
        key: "onlyVerifiedRate",
        label: "汇率已核实 (L-A/B)",
        clear: () => {
          setOnlyVerifiedRate(false);
          resetPage();
        },
      });
    }
    if (onlyHasSupport) {
      chips.push({
        key: "onlyHasSupport",
        label: "确认有售后",
        clear: () => {
          setOnlyHasSupport(false);
          resetPage();
        },
      });
    }
    if (onlyLowTrial) {
      chips.push({
        key: "onlyLowTrial",
        label: "可免试/低起充 ≤¥10",
        clear: () => {
          setOnlyLowTrial(false);
          resetPage();
        },
      });
    }
    if (onlyModelVerified) {
      chips.push({
        key: "onlyModelVerified",
        label: "Key 智商/指纹已验",
        clear: () => {
          setOnlyModelVerified(false);
          resetPage();
        },
      });
    }
    for (const id of includeChannels) {
      chips.push({
        key: `inc-${id}`,
        label: `含：${CHANNEL_TAG_MAP[id]?.shortLabel || id}`,
        clear: () => {
          setIncludeChannels((prev) => prev.filter((x) => x !== id));
          resetPage();
        },
      });
    }
    for (const id of excludeChannels) {
      chips.push({
        key: `exc-${id}`,
        label: `排除：${CHANNEL_TAG_MAP[id]?.shortLabel || id}`,
        clear: () => {
          setExcludeChannels((prev) => prev.filter((x) => x !== id));
          resetPage();
        },
      });
    }
    if (onlyCheckin) {
      chips.push({
        key: "onlyCheckin",
        label: "可每日签到",
        clear: () => {
          setOnlyCheckin(false);
          resetPage();
        },
      });
    }
    if (onlyOauth) {
      chips.push({
        key: "onlyOauth",
        label: "支持快捷登录",
        clear: () => {
          setOnlyOauth(false);
          resetPage();
        },
      });
    }
    return chips;
  }, [
    activeAdvancedChips,
    budget,
    onlyFree,
    highlightZone,
    onlyVerifiedRate,
    onlyHasSupport,
    onlyLowTrial,
    onlyModelVerified,
    includeChannels,
    excludeChannels,
    onlyCheckin,
    onlyOauth,
  ]);
  const activeFilterCount = activeSummaryChips.length;

  const activeModelMeta = useMemo(() => {
    const modelLower = model.toLowerCase();
    if (data?.model && data.model.slug.toLowerCase() === modelLower) {
      return data.model;
    }
    const fromFlagships = data?.flagships?.find(
      (m) => m.slug.toLowerCase() === modelLower,
    );
    if (fromFlagships) return fromFlagships;
    if (!isFetching && !isError && data?.model) return data.model;
    return null;
  }, [data?.model, data?.flagships, model, isFetching, isError]);

  const activeDisplayName = activeModelMeta?.displayName?.trim() || model;
  const activeCanonical = activeModelMeta?.canonical?.trim() || model;
  const activeStationCount = activeModelMeta
    ? activeModelMeta.stationCount > 0
      ? activeModelMeta.stationCount
      : data?.model.slug.toLowerCase() === activeModelMeta.slug.toLowerCase()
        ? data.pagination.total
        : 0
    : null;

  useEffect(() => {
    if (!fromModelsCatalog || typeof document === "undefined") return;
    const prevTitle = document.title;
    document.title = `${activeDisplayName} 中转站实时比价 · RelayPrice`;
    return () => {
      document.title = prevTitle;
    };
  }, [fromModelsCatalog, activeDisplayName]);

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  const corpus = data?.corpus;
  const totalModelsCount = corpus?.totalModels ?? data?.families?.find((f) => f.id === "all")?.count ?? null;
  const isCompact = density === "compact";
  const pageSize = data?.pagination.pageSize ?? 20;
  const pageOffset = ((data?.pagination.page ?? page) - 1) * pageSize;
  const tableColSpan = showHiddenCosts ? 9 : 8;

  const renderQuickToggles = (visibilityCls: string) => (
    <>
      <button
        type="button"
        onClick={() => {
          setOnlyModelVerified((v) => !v);
          resetPage();
        }}
        aria-pressed={onlyModelVerified}
        title="仅保留当前模型已通过真实 Key 智商（IQ）/协议指纹/工具调用实测的站点"
        className={`${visibilityCls} shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors tnum ${
          onlyModelVerified
            ? "border-emerald-600 bg-emerald-600 font-semibold text-white shadow-2xs"
            : "border-slate-200/90 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        }`}
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${onlyModelVerified ? "bg-white" : "bg-emerald-500"}`}
          aria-hidden="true"
        />
        <span>Key智商已验</span>
        {(data?.curationSummary?.modelVerifiedCount ?? 0) > 0 && (
          <span className={`text-[10px] ${onlyModelVerified ? "text-emerald-100" : "text-slate-400"}`}>
            {data!.curationSummary!.modelVerifiedCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => {
          setOnlyPartner((v) => !v);
          resetPage();
        }}
        aria-pressed={onlyPartner}
        title="主动筛选官方试运行 / 平台认证 / 合作伙伴站点（不改变自然排序）"
        className={`${visibilityCls} shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
          onlyPartner
            ? "border-blue-500 bg-blue-600 text-white shadow-2xs"
            : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        }`}
      >
        <span className="hidden 2xl:inline">仅看 自营 / 认证 / 合作</span>
        <span className="2xl:hidden">自营/合作</span>
      </button>
    </>
  );

  return (
    <div className="min-w-0 space-y-2">
      <style>{`@keyframes rp-progress-slide{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}@media print{.rp-no-print{display:none!important}}`}</style>

      {/* Compact Breadcrumb Strip when entered via /model/:slug */}
      {fromModelsCatalog && (
        <nav
          aria-label="模型导航"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg border border-slate-200/80 bg-white/90 px-3 py-1.5 text-[12px] text-slate-500 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-400"
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <Link
              href="/models"
              className="inline-flex shrink-0 items-center font-semibold text-blue-600 transition-colors hover:text-blue-700 hover:underline dark:text-blue-400 dark:hover:text-blue-300"
            >
              ← 返回全模型库
            </Link>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              /
            </span>
            {activeDisplayName.toLowerCase() !== activeCanonical.toLowerCase() ? (
              <>
                <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                  {activeDisplayName}
                </span>
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {activeCanonical}
                </code>
              </>
            ) : (
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-100">
                {activeCanonical}
              </code>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 shrink-0 tnum">
            {(activeModelMeta?.officialInCny != null || activeModelMeta?.officialOutCny != null) && (
              <span
                className="inline-flex flex-wrap items-center gap-1 text-[11.5px] text-slate-500 dark:text-slate-400"
                title="官方参考单价（人民币每百万 Token）"
              >
                <span>官网参考</span>
                <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                  入 {fmtMoney(activeModelMeta.officialInCny)} / 出 {fmtMoney(activeModelMeta.officialOutCny)}
                  {activeModelMeta.officialCacheCny != null && (
                    <> / 缓 {fmtMoney(activeModelMeta.officialCacheCny)}</>
                  )}
                </span>
                <span className="text-slate-400 dark:text-slate-500">/百万Token</span>
              </span>
            )}
            {activeStationCount != null && (
              <span className="inline-flex items-center rounded-md bg-blue-50/85 px-2 py-0.5 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70">
                {activeStationCount.toLocaleString("zh-CN")} 家在售
              </span>
            )}
          </div>
        </nav>
      )}

      {/* Ultra-Compact Top Command Bar (~48-54px) */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 sm:gap-y-2">
        <div className="flex max-w-full flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
          <h1
            className={`text-[20px] sm:text-[22px] font-semibold leading-tight text-slate-900 dark:text-white ${
              fromModelsCatalog ? "break-words" : "whitespace-nowrap"
            }`}
          >
            {fromModelsCatalog ? `${activeDisplayName} 全网实时比价` : "AI 中转站实时比价"}
          </h1>

          {corpus ? (
            <button
              type="button"
              onClick={() => setCorpusOpen((v) => !v)}
              aria-expanded={corpusOpen}
              title="点击展开完整库容明细（全库收录、公开比价、全模型数、实测认证与风控隔离）"
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11.5px] leading-tight transition-colors tnum ${
                corpusOpen
                  ? "border-blue-200 bg-blue-50/75 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/80 bg-white/80 text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
              }`}
            >
              <Database className="h-3 w-3 shrink-0 text-emerald-500" />
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                {corpus.pricedStations.toLocaleString()} 站比价
              </span>
              <span className="hidden sm:inline text-slate-400">
                · {corpus.totalModels.toLocaleString()} 模型
              </span>
              {corpusOpen ? <ChevronUp className="h-3 w-3 opacity-70" /> : <ChevronDown className="h-3 w-3 opacity-70" />}
            </button>
          ) : (
            <span className="text-[12px] text-slate-400">
              按实付单价与 30 天在线率实时比价
              {data?.updatedAt ? ` · ${formatRelativeTime(data.updatedAt)}` : ""}
            </span>
          )}
        </div>

        {/* Right: Selection view switcher + quick client setup CTA + on-demand legend */}
        <div className="rp-no-print flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
          <SelectionSubNav className="w-full sm:w-auto" />
          <button
            type="button"
            onClick={() => appStore.openConfigGenerator()}
            className="inline-flex min-h-[32px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-blue-200 bg-blue-50/75 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            title="一键生成 Claude Code / Codex / Cursor / Cherry Studio 配置"
          >
            <Zap className="h-3 w-3 shrink-0" />
            <span>一键配客户端</span>
          </button>
          <button
            type="button"
            onClick={() => setShowLegend((v) => !v)}
            aria-expanded={showLegend}
            className={`inline-flex min-h-[32px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              showLegend
                ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200/80 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
            }`}
            title="30 秒看懂折后价、严选分层、可达率与开窗按钮"
          >
            <HelpCircle className="h-3 w-3 shrink-0" />
            <span>指标说明</span>
          </button>
        </div>
      </div>

      {/* Collapsible Full Corpus Telemetry Strip (0px until user clicks「5,404 站比价 ▾」) */}
      {corpusOpen && corpus && (
        <div className="rp-no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/95 px-3.5 py-2 text-[11.5px] text-slate-500 tnum shadow-2xs dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link href="/stations?tier=gateway" className="hover:text-blue-600 dark:hover:text-blue-400">
              全库收录 <strong className="font-semibold text-slate-800 dark:text-slate-100">{corpus.totalIndexed.toLocaleString()}</strong>
            </Link>
            <span className="text-slate-200 dark:text-slate-700">|</span>
            <Link href="/stations" className="hover:text-blue-600 dark:hover:text-blue-400">
              公开比价 <strong className="font-semibold text-slate-800 dark:text-slate-100">{corpus.pricedStations.toLocaleString()}</strong>
            </Link>
            <span className="text-slate-200 dark:text-slate-700">|</span>
            <Link href="/models" className="hover:text-blue-600 dark:hover:text-blue-400">
              收录模型 <strong className="font-semibold text-blue-600 dark:text-blue-400">{corpus.totalModels.toLocaleString()}</strong>
            </Link>
            <span className="text-slate-200 dark:text-slate-700">|</span>
            <Link href="/stations?tier=verified" className="hover:underline">
              人工实测 <strong className="font-semibold text-emerald-700 dark:text-emerald-400">{corpus.verifiedStations}</strong>
            </Link>
            <span className="text-slate-200 dark:text-slate-700">|</span>
            <Link href="/trust?tab=flagged" className="inline-flex items-center gap-0.5 hover:underline">
              <ShieldAlert className="h-3 w-3 text-rose-500" />
              风险隔离 <strong className="font-semibold text-rose-600 dark:text-rose-400">{corpus.flaggedStations}</strong>
            </Link>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            {data?.updatedAt && <span>更新于 {formatRelativeTime(data.updatedAt)}</span>}
            <button
              type="button"
              onClick={() => setCorpusOpen(false)}
              className="rounded p-0.5 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              aria-label="收起库容明细"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* On-demand Progressive Disclosure Guide (0px height until user clicks「指标说明」) */}
      {showLegend && (
        <div className="rp-no-print rounded-xl border border-blue-200/80 bg-blue-50/45 px-3.5 py-2.5 text-[11.5px] text-slate-600 dark:border-blue-900/60 dark:bg-blue-950/25 dark:text-slate-300">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              3 步选站指南 · ① 选模型与用法 → ② 对比实付折后价与可达率 → ③ 站内开窗试水或一键配置客户端
            </span>
            <button
              type="button"
              onClick={() => setShowLegend(false)}
              className="rounded p-0.5 text-slate-400 hover:bg-white/80 hover:text-slate-700 dark:hover:bg-slate-800"
              aria-label="关闭指标说明"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11px] leading-relaxed">
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">本模型实付 · 汇率等级</div>
              <div className="text-slate-500 dark:text-slate-400">
                已按「充值汇率 × 分组倍率」折算真实人民币成本；明文 L-A/B 为已核实汇率，点击「明细」可展开公式与缓存价。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">严选 / 常规 / 观察</div>
              <div className="text-slate-500 dark:text-slate-400">
                严选=实测稳定且高活跃；常规=公开报价正常但未单测；观察=极低价/需切分组/高门槛，建议先小额试水。自然排名零商业加权。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">可达率 · 心跳条</div>
              <div className="text-slate-500 dark:text-slate-400">
                「可达 %」与 12 根柱子反映近 30 天接口稳定性；标「站级」代表网站巡检正常，点击可查 7 维体检与历史响应。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">开窗 · 配置 · 实测</div>
              <div className="text-slate-500 dark:text-slate-400">
                「站内预览/直达」先看对方后台；拿到 Key 后点「配置」生成 Claude Code/Cursor 命令，或点「测Key/实测」验真。
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Level 1: Discovery & Quick-Open Tools Deck (distinct business zone above main comparison workspace) */}
      <div className="rp-no-print pt-1">
        <HomeShowcaseDeck
          marqueeStations={data?.marqueeStations}
          fallbackRows={data?.rows}
          recentDeals={data?.recentDeals}
          modelDisplayName={activeDisplayName}
          isLoading={isLoading}
        />
      </div>

      {/* Explicit Visual Zone Break between Spotlight Tools (upper) and Live Quote Comparison (lower) */}
      <div className="pt-4 mt-4 border-t border-slate-200/85 dark:border-slate-800/85">
      <div className="md:relative md:rounded-2xl md:border md:border-slate-200/90 md:bg-white md:ring-1 md:ring-slate-950/[0.03] md:shadow-[0_1px_3px_rgba(15,23,42,0.04),0_12px_30px_-14px_rgba(15,23,42,0.10)] md:dark:border-slate-800 md:dark:bg-slate-900">
        <div
          aria-hidden="true"
          className="pointer-events-none hidden md:block absolute inset-x-0 top-0 z-10 h-[2px] rounded-t-2xl bg-gradient-to-r from-blue-600/80 via-indigo-500/60 to-emerald-500/70"
        />
        <div className="relative overflow-visible rounded-2xl border border-slate-200/90 bg-white ring-1 ring-slate-950/[0.03] shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-900 md:rounded-none md:border-0 md:ring-0 md:shadow-none">
          <div
            aria-hidden="true"
            className="pointer-events-none md:hidden absolute inset-x-0 top-0 z-10 h-[2px] rounded-t-2xl bg-gradient-to-r from-blue-600/80 via-indigo-500/60 to-emerald-500/70"
          />

        {/* ═══ STEP 1 (Progressive Scrollable Model Tabs): 标准可滑动模型选择 + 按系列/搜模型渐进抽屉 ═══ */}
        <ModelSelectorBar
          activeModel={model}
          resolvedModelMeta={data?.model}
          flagships={data?.flagships}
          families={data?.families}
          isFetching={isFetching}
          isError={isError}
          totalMatched={data?.pagination.total ?? null}
          stationCountForActive={data?.model?.stationCount ?? null}
          medianMonthlyCny={data?.kpis.medianMonthlyCny ?? null}
          totalModelsCount={totalModelsCount}
          onSelectModel={(nextSlug) => {
            selectModelSlug(nextSlug);
            const fam =
              data?.flagships?.find((x) => x.slug.toLowerCase() === nextSlug.toLowerCase())?.family || "";
            if (quickTask === "chat" && fam !== "deepseek" && !nextSlug.includes("deepseek")) {
              setQuickTask(null);
            }
            if (quickTask === "code" && fam !== "claude" && !nextSlug.includes("claude")) {
              setQuickTask(null);
            }
            resetPage();
          }}
        />

        {/* ═══ COLLAPSIBLE STEP 2 (Progressive Disclosure): 按用法与目标快选（默认收起，点工具栏「按用法快选 ▾」展开） ═══ */}
        {usageOpen && (
        <div className="rp-no-print rp-no-scrollbar flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-100 bg-blue-50/35 px-3 sm:px-3.5 py-1.5 dark:border-slate-800 dark:bg-blue-950/15">
          <span
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-blue-600/80 dark:text-blue-400"
            title="按你的开发工具与目标自动帮你设好筛选与排序"
          >
            <Zap className="h-3 w-3" />
            <span>按用法</span>
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {TOOL_INTENT_PRESETS.map((tp) => {
              const active = toolIntent === tp.id;
              const ToolIcon =
                tp.id === "claude-code" || tp.id === "codex"
                  ? Terminal
                  : tp.id === "cursor"
                    ? Code2
                    : tp.id === "image"
                      ? ImageIcon
                      : tp.id === "chat"
                        ? MessageCircle
                        : Sparkles;
              return (
                <button
                  key={tp.id}
                  type="button"
                  onClick={() => applyToolIntent(tp.id)}
                  title={`${tp.label}（${tp.protocolLabel}）：${tp.shortDesc}`}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-blue-600 text-white shadow-2xs"
                      : "bg-white/75 text-slate-600 hover:bg-white hover:text-blue-700 hover:ring-1 hover:ring-blue-200 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:bg-slate-900"
                  }`}
                >
                  <ToolIcon className={`h-3 w-3 shrink-0 ${active ? "text-blue-100" : "text-slate-400"}`} />
                  <span>{tp.label}</span>
                  {active && (
                    <span className="rounded bg-white/20 px-1 text-[9.5px] font-normal">
                      {tp.protocolLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <span className="shrink-0 text-slate-200 dark:text-slate-700">|</span>
          <div className="flex shrink-0 items-center gap-1">
            {GOAL_MODE_PRESETS.map((gp) => {
              const active = goalMode === gp.id;
              const GoalIcon = gp.id === "stable" ? ShieldCheck : gp.id === "save" ? TrendingDown : Zap;
              return (
                <button
                  key={gp.id}
                  type="button"
                  onClick={() => applyGoalMode(gp.id)}
                  title={`${gp.label}：${gp.desc}`}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-emerald-600 text-white shadow-2xs"
                      : "bg-white/75 text-slate-500 hover:bg-white hover:text-emerald-700 hover:ring-1 hover:ring-emerald-200 dark:bg-slate-900/70 dark:text-slate-400 dark:hover:bg-slate-900"
                  }`}
                >
                  <GoalIcon className={`h-3 w-3 shrink-0 ${active ? "text-emerald-100" : "text-slate-400"}`} />
                  <span>{gp.label}</span>
                </button>
              );
            })}
          </div>
          {vaultDomainSet.size > 0 && (
            <Link
              href="/verify"
              className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-300"
              title="查看你的本地加密资产库，表中已自动标出「★ 我在用」站点方便直接对照"
            >
              <span>★ 已存 {vaultDomainSet.size} 家站</span>
            </Link>
          )}
        </div>
        )}

        {/* ═══ COMPACT CONTROL TOOLBAR: 按用法快选▾ · 场景 · 严选分层 · 排序 | 搜索 · 自营 · 筛选 · 视图 ═══ */}
        <div className="rp-no-print flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3 sm:px-4 py-2 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="relative order-2 xl:order-1 w-full xl:w-auto min-w-0">
          <div className="rp-no-scrollbar flex w-full flex-nowrap items-center gap-1.5 overflow-x-auto pr-5 xl:pr-0 min-w-0">
            {/* Progressive-disclosure trigger for Tool × Goal shortcuts */}
            <button
              type="button"
              onClick={() => setUsageOpen((v) => !v)}
              aria-expanded={usageOpen}
              title="按你的开发工具（Claude Code / Codex / Cursor / 生图）与目标一键配好选站条件"
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                usageOpen || toolIntent || goalMode
                  ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <Terminal className="h-3 w-3 shrink-0 text-slate-400" />
              <span>
                {toolIntent
                  ? TOOL_INTENT_PRESETS.find((x) => x.id === toolIntent)?.label || "按用法"
                  : goalMode
                    ? GOAL_MODE_PRESETS.find((x) => x.id === goalMode)?.label || "按用法"
                    : "按用法"}
              </span>
              {usageOpen ? <ChevronUp className="h-3 w-3 opacity-70" /> : <ChevronDown className="h-3 w-3 opacity-70" />}
            </button>
            {/* Compact 1-click Scene Selector */}
            <select
              value={scenePreset}
              onChange={(e) => selectScenePreset(e.target.value as SceneId)}
              aria-label="选站场景预设"
              title={`${getSceneDisplayLabel(scenePreset)}：${activePreset.highlight}`}
              className={`shrink-0 rounded-lg border px-2 py-1 text-[11.5px] font-medium focus:outline-none ${
                scenePreset !== "personal"
                  ? SCENE_ACTIVE_CLS[scenePreset]
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              {SCENE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  场景：{getSceneDisplayLabel(p.id)}
                </option>
              ))}
            </select>

            {/* Compact 3-Tier Curation Segmented Control */}
            {(() => {
              const cs = data?.curationSummary;
              const allCount = cs
                ? cs.tier1Count + cs.tier2Count + cs.tier3Count
                : (data?.pagination.total ?? null);
              return (
                <div
                  className="inline-flex shrink-0 items-center rounded-lg bg-slate-100/85 p-0.5 tnum dark:bg-slate-800/90"
                  role="tablist"
                  aria-label="三层严选池筛选"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "all"}
                    onClick={() => selectCurationTier("all")}
                    title="查看当前模型全部公开抓取与实测站点报价"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-all ${
                      tier === "all"
                        ? "bg-white font-semibold text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                        : "font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    }`}
                  >
                    <span>不限</span>
                    {allCount != null && <span className="text-[10px] opacity-65">{allCount}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier1"}
                    onClick={() => selectCurationTier("tier1")}
                    title={TIER1_CRITERIA_TOOLTIP}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-all ${
                      tier === "tier1"
                        ? "bg-emerald-600 font-semibold text-white shadow-2xs"
                        : "font-medium text-slate-500 hover:text-emerald-700 dark:text-slate-400 dark:hover:text-emerald-300"
                    }`}
                  >
                    <CheckCircle2
                      className={`h-3 w-3 shrink-0 ${
                        tier === "tier1" ? "text-white" : "text-emerald-500 dark:text-emerald-400"
                      }`}
                    />
                    <span>严选</span>
                    {cs && <span className="text-[10px] opacity-75">{cs.tier1Count}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier2"}
                    onClick={() => selectCurationTier("tier2")}
                    title="公开报价已收录，但当前模型尚未独立实测、24h 活跃度未验或稳定延迟暂未达严选池标准"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-all ${
                      tier === "tier2"
                        ? "bg-blue-600 font-semibold text-white shadow-2xs"
                        : "font-medium text-slate-500 hover:text-blue-700 dark:text-slate-400 dark:hover:text-blue-300"
                    }`}
                  >
                    <span>已收录</span>
                    {cs && <span className="text-[10px] opacity-75">{cs.tier2Count}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier3"}
                    onClick={() => selectCurationTier("tier3")}
                    title="极低价高风险、模型不在 default 默认分组、起充 ≥¥50 或 24h 零调用的需重点核实站点"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-all ${
                      tier === "tier3"
                        ? "bg-amber-600 font-semibold text-white shadow-2xs"
                        : "font-medium text-slate-500 hover:text-amber-700 dark:text-slate-400 dark:hover:text-amber-300"
                    }`}
                  >
                    <AlertTriangle
                      className={`h-3 w-3 shrink-0 ${
                        tier === "tier3" ? "text-white" : "text-amber-500 dark:text-amber-400"
                      }`}
                    />
                    <span>观察</span>
                    {cs && <span className="text-[10px] opacity-75">{cs.tier3Count}</span>}
                  </button>
                </div>
              );
            })()}

            {/* Compact trigger for Low-Risk Watch Panel (replaces intrusive pre-row-1 banner) */}
            <LowRiskWatchTrigger
              priceShield={data?.priceShield}
              open={watchOpen}
              onToggle={() => setWatchOpen((v) => !v)}
            />

            {/* Quick Sort */}
            <div className="inline-flex shrink-0 rounded-lg bg-slate-100/85 p-0.5 text-[11.5px] dark:bg-slate-800/90">
              {(
                [
                  ["score", "推荐"],
                  ["value", "性价比"],
                  ["price", "最便宜"],
                  ["traffic", "热门"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => handleSort(k)}
                  className={`whitespace-nowrap rounded-md px-2 py-0.5 font-medium transition-all ${
                    sort === k
                      ? "bg-white font-semibold text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                  {sort === k ? (dir === "asc" ? "↑" : "↓") : ""}
                </button>
              ))}
            </div>

            {renderQuickToggles("inline-flex sm:hidden")}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none xl:hidden absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-slate-50 via-slate-50/80 to-transparent dark:from-slate-950"
          />
          </div>

          <div className="order-1 xl:order-2 flex w-full flex-wrap items-center gap-1.5 xl:w-auto xl:flex-nowrap shrink-0">
            {/* Station Search — spacious standard Input with instant clear button */}
            <div className="relative flex-1 sm:flex-none sm:min-w-[180px] lg:w-52 xl:w-48 2xl:w-60">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <Input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="搜站名 / 域名 / 别名..."
                className="h-8 w-full rounded-lg pl-8 pr-7 text-[12px] border-slate-200/95 bg-white shadow-2xs"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => {
                    setQ("");
                    resetPage();
                  }}
                  aria-label="清空搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {renderQuickToggles("hidden sm:inline-flex")}

            {/* Unified Progressive-Disclosure Filter Drawer Toggle */}
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors h-8 sm:h-auto ${
                showAdvanced || activeFilterCount > 0
                  ? "border-blue-300 bg-blue-50/90 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
              title="展开使用场景、一票否决、价格区间、15 类渠道来源与显示密度设置"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>筛选</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold text-white tnum">
                  {activeFilterCount}
                </span>
              )}
              {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            {/* View Mode Toggle (clean icon-first on lg to stay 1 row) */}
            <div
              className="inline-flex shrink-0 rounded-lg bg-slate-100/85 p-0.5 text-[11px] dark:bg-slate-800/90"
              title="切换列表视图与多站卡片网格视图"
            >
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="列表视图"
                title="列表视图"
                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-1 font-medium transition-all ${
                  viewMode === "table"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">列表</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                aria-label="卡片视图"
                title="卡片视图"
                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-1 sm:py-0.5 font-medium transition-all ${
                  viewMode === "cards"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">卡片</span>
              </button>
            </div>
          </div>
        </div>

        {/* Compact Scene Scope Counts: explains 全部场景 pool vs 个人性价比 exclusions */}
        {sceneFilterCounts && (
          <div
            aria-label="场景过滤计数"
            className="rp-no-print flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-slate-100 bg-slate-50/55 px-3 sm:px-4 py-1 text-[10.5px] leading-[15px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/35 dark:text-slate-400 tnum"
          >
            <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
              <Layers className="h-3 w-3 shrink-0 text-slate-400" />
              {getSceneDisplayLabel(scenePreset)}
            </span>
            {sceneFilterCounts.visible != null && (
              <span>
                当前展示{" "}
                <strong className="font-semibold text-slate-700 dark:text-slate-200">
                  {sceneFilterCounts.visible.toLocaleString("zh-CN")}
                </strong>{" "}
                家
              </span>
            )}
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              ·
            </span>
            <span>
              全部场景价格带池{" "}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">
                {sceneFilterCounts.allPool.toLocaleString("zh-CN")}
              </strong>{" "}
              家（极低价 {sceneFilterCounts.extreme} · 免费 {sceneFilterCounts.free}）
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              ·
            </span>
            {scenePreset === "all" ? (
              <button
                type="button"
                onClick={() => selectScenePreset("personal")}
                title="个人性价比默认过滤极低/免费价格带，并要求在线率 ≥95%（或评分 ≥60）"
                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                个人性价比会过滤极低/免费共 {sceneFilterCounts.personalExcludedZones} 家 → 一键切换
              </button>
            ) : scenePreset === "personal" ? (
              <button
                type="button"
                onClick={() => selectScenePreset("all")}
                title="切回全部场景：展示包含极低/免费价格带在内的全部已收录站点"
                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                全部场景含极低/免费 {sceneFilterCounts.personalExcludedZones} 家 → 一键切换
              </button>
            ) : (
              <button
                type="button"
                onClick={() => selectScenePreset("all")}
                title="切回全部场景：展示全部已收录站点"
                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                切回全部场景（含极低/免费 {sceneFilterCounts.personalExcludedZones} 家）→
              </button>
            )}
          </div>
        )}

        {/* Conditional Enterprise Banner (only shown when enterprise scene active) */}
        {scenePreset === "enterprise" && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-indigo-200/80 bg-gradient-to-r from-indigo-50/70 via-white to-teal-50/55 px-3.5 py-2 dark:border-indigo-900/60 dark:from-indigo-950/35 dark:via-slate-900 dark:to-teal-950/25">
            <div className="flex items-start gap-2 min-w-0">
              <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
                <Building2 className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">
                  三档按月采购量洽谈 · 统一账单与规范对公开票
                </div>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-300">
                  规范对公签约、收款与开票三流一致，含税报价表以正式书面协议为准（含官方试运行与认证合作站，自然排序完全同权零加权）
                </p>
              </div>
            </div>
            <div className="rp-no-print flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
              <Link
                href="/business"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-indigo-700"
              >
                <span>查看团队采购与开票说明 →</span>
              </Link>
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("enterprise", `market:enterprise:${model}`)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-indigo-700 transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
              >
                <Building2 className="h-3.5 w-3.5" />
                <span>预约开票对接</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                title="打印或导出当前页面所有可见第三方与自营站点的客观对比表"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>打印客观对比表</span>
              </button>
            </div>
          </div>
        )}

        {/* Geek Scene Mandatory Non-Dismissible Risk Reminder Banner */}
        {scenePreset === "geek" && (
          <div
            role="note"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/90 bg-amber-50/85 px-3.5 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="leading-snug">
                <strong className="font-semibold">极客测试风险提示：</strong>
                本视图包含 0 元免费体验与极低价观察通道（低于同模型中位价 30% 的通道常伴随并发限速、稳定性波动或特殊限制分组），建议先小额试跑与模型验真，<strong>不建议直接承载生产流量</strong>。
              </span>
            </div>
            <button
              type="button"
              onClick={() => selectScenePreset("production")}
              className="rp-no-print shrink-0 whitespace-nowrap rounded-md border border-amber-300/90 bg-white/90 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950"
            >
              切回「生产主力」稳态榜 →
            </button>
          </div>
        )}

        {/* On-demand Low-Risk Watch Panel (0px height until LowRiskWatchTrigger clicked) */}
        {watchOpen && data?.priceShield && (
          <div className="rp-no-print border-b border-amber-200/70 bg-amber-50/20 px-3.5 py-2 dark:border-amber-900/50 dark:bg-amber-950/10">
            <LowRiskWatchPanel
              priceShield={data.priceShield}
              maskedPreviewRows={data.maskedPreviewRows}
              onClose={() => setWatchOpen(false)}
            />
          </div>
        )}

        {/* Active Filter Summary Strip when FilterDrawer is collapsed & any non-default filter is on */}
        {!showAdvanced &&
          (activeSummaryChips.length > 0 || !["score", "value", "price", "traffic"].includes(sort)) && (
            <div className="rp-no-print flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-blue-50/35 px-3.5 py-1.5 text-[11.5px] dark:border-slate-800 dark:bg-blue-950/20">
              {!["score", "value", "price", "traffic"].includes(sort) && (
                <span className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-medium text-blue-700 ring-1 ring-blue-200/80 dark:bg-slate-900 dark:text-blue-300 dark:ring-blue-800">
                  排序：{SORT_LABELS[sort] || sort} {dir === "asc" ? "↑" : "↓"}
                </span>
              )}
              {activeSummaryChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-slate-200/90 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
                >
                  {chip.label}
                  <button
                    type="button"
                    onClick={chip.clear}
                    className="text-slate-400 hover:text-rose-600"
                    aria-label={`清除${chip.label}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {activeSummaryChips.length > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="ml-1 inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <RotateCcw className="h-3 w-3" /> 重置筛选
                </button>
              )}
            </div>
          )}

        {/* ═══ LEVEL 2 PROGRESSIVE-DISCLOSURE FILTER DRAWER ═══ */}
        {showAdvanced && (
          <div className="rp-no-print space-y-3 border-b border-slate-200/80 bg-slate-50/75 px-4 py-3 text-[12px] dark:border-slate-800 dark:bg-slate-950/60">
            {/* Section 1: 使用场景 · 快捷任务 · 价格分布带 */}
            <div className="space-y-2 border-b border-slate-200/70 pb-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="选站场景与任务预设">
                  <span className="shrink-0 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    使用场景
                  </span>
                  {SCENE_PRESETS.map((preset) => {
                    const isActive = scenePreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => selectScenePreset(preset.id)}
                        title={`${preset.label}：${preset.highlight}`}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-0.5 text-[11.5px] font-semibold transition-all ${
                          isActive
                            ? SCENE_ACTIVE_CLS[preset.id]
                            : "border-slate-200/85 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white"
                        }`}
                      >
                        {renderSceneIcon(preset.id)}
                        <span>{getSceneDisplayLabel(preset.id)}</span>
                      </button>
                    );
                  })}
                  <span className="mx-1 hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
                  <button
                    type="button"
                    onClick={applyChatScene}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      quickTask === "chat"
                        ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/80 dark:bg-blue-950/60 dark:text-blue-300"
                        : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <MessageCircle className="h-3 w-3 shrink-0" />
                    <span>日常聊天</span>
                  </button>
                  <button
                    type="button"
                    onClick={applyCodeScene}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      quickTask === "code"
                        ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/80 dark:bg-indigo-950/60 dark:text-indigo-300"
                        : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Code2 className="h-3 w-3 shrink-0" />
                    <span>写代码 Claude</span>
                  </button>
                  <button
                    type="button"
                    onClick={applyFreeScene}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      quickTask === "free" || onlyFree
                        ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-500/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Gift className="h-3 w-3 shrink-0" />
                    <span>0 元免费试</span>
                  </button>
                </div>

                <div className="flex items-center gap-2 text-[11px]">
                  <Link href="/community" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                    实测证据流 →
                  </Link>
                  <Link
                    href="/governance"
                    className="font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                  >
                    算法透明 →
                  </Link>
                  <button
                    type="button"
                    onClick={() => setShowAdvanced(false)}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                  >
                    <ChevronUp className="h-3 w-3" />
                    <span>收起</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{activePreset.highlight}</p>
                {data?.priceZoneCounts && (
                  <div className="flex flex-wrap items-center gap-1 tnum">
                    <span className="text-[10.5px] font-medium text-slate-400 mr-0.5">价格带：</span>
                    {PRICE_ZONE_ORDER.map((zone) => {
                      const cnt = data.priceZoneCounts?.[zone] ?? 0;
                      const meta = PRICE_ZONE_META[zone];
                      const included = isZoneIncludedInScene(zone, scenePreset);
                      const isHighlighted = highlightZone === zone;
                      const tone = ZONE_PILL_TONE[zone];
                      const dotCls =
                        zone === "mainstream"
                          ? "bg-emerald-500"
                          : zone === "low-watch"
                            ? "bg-amber-500"
                            : zone === "extreme-low-risk"
                              ? "bg-rose-500"
                              : zone === "premium"
                                ? "bg-blue-500"
                                : "bg-teal-500";
                      const tip = included
                        ? `${meta.label}（当前模型共 ${cnt} 家）：${meta.description}；点击高亮当前页对应站点`
                        : `${meta.label}（当前模型共 ${cnt} 家，当前场景已过滤）：${meta.description}；点击切换视图透明查看`;
                      return (
                        <button
                          key={zone}
                          type="button"
                          onClick={() => handleZonePillClick(zone)}
                          title={tip}
                          className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10.5px] font-medium transition-all ${
                            isHighlighted
                              ? tone.active
                              : included
                                ? "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                                : "border-dashed border-slate-200 bg-white/60 text-slate-400 hover:border-slate-300 hover:text-slate-600 dark:border-slate-700/80 dark:bg-slate-900/50 dark:text-slate-500"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              isHighlighted ? "bg-current" : included ? `${dotCls} opacity-75` : "bg-slate-300 dark:bg-slate-600"
                            }`}
                          />
                          <span>{meta.shortLabel}</span>
                          <span className="font-semibold">{cnt}</span>
                        </button>
                      );
                    })}
                    {highlightZone && (
                      <button
                        type="button"
                        onClick={() => setHighlightZone(null)}
                        className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400"
                        title="取消价格带高亮"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Section 2: 一票否决与验证保障 (moved from always-visible Layer 4A) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="shrink-0 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  一票否决
                </span>

                <button
                  type="button"
                  aria-pressed={onlyVerifiedRate}
                  onClick={() => {
                    setOnlyVerifiedRate((v) => !v);
                    resetPage();
                  }}
                  title="仅保留充值汇率已实测（L-A）或公告/多源交叉确认（L-B）的站点，剔除疑似默认 7.3 与未知汇率"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyVerifiedRate
                      ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyVerifiedRate ? (
                    <Check className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/70" />
                  )}
                  <span>汇率已核实 (L-A/B)</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyHasSupport}
                  onClick={() => {
                    setOnlyHasSupport((v) => !v);
                    resetPage();
                  }}
                  title="仅保留检测到客服群、工单或明确售后支持渠道的站点，一键剔除三无风险站"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyHasSupport
                      ? "border-blue-500 bg-blue-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyHasSupport ? (
                    <Check className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500/70" />
                  )}
                  <span>确认有售后</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyFree}
                  onClick={() => {
                    setOnlyFree((v) => !v);
                    resetPage();
                  }}
                  title="仅保留明确支持 0 元免起充 / 免费额度的站点（与下方低起充/卡密独立筛选）"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyFree
                      ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyFree ? (
                    <Check className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/70" />
                  )}
                  <span>仅 0 元免试</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyLowTrial}
                  onClick={() => {
                    setOnlyLowTrial((v) => !v);
                    resetPage();
                  }}
                  title="筛选支持低门槛小额起充（≤¥10）或卡密兑换的站点（不含需高额预付站）"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyLowTrial
                      ? "border-teal-500 bg-teal-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyLowTrial ? (
                    <Check className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-500/70" />
                  )}
                  <span>低起充 ≤¥10 / 卡密</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyModelVerified}
                  onClick={() => {
                    setOnlyModelVerified((v) => !v);
                    resetPage();
                  }}
                  title="仅保留当前选中模型已通过独立真调用实测回执的站点"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyModelVerified
                      ? "border-indigo-500 bg-indigo-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyModelVerified ? (
                    <Check className="h-2.5 w-2.5 shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500/70" />
                  )}
                  <span>Key 智商/指纹已验</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlyVerified((v) => !v);
                    setQuickTask(null);
                    resetPage();
                  }}
                  title="仅看通过人工真实对话实测的站点"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors tnum ${
                    onlyVerified
                      ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <span>站级已实测</span>
                  {data?.kpis.verifiedCount != null && (
                    <span className="text-[10px] opacity-75">{data.kpis.verifiedCount}</span>
                  )}
                </button>

                {activeVetoCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOnlyVerifiedRate(false);
                      setOnlyHasSupport(false);
                      setOnlyLowTrial(false);
                      setOnlyModelVerified(false);
                      resetPage();
                    }}
                    className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-rose-600 dark:text-slate-400"
                  >
                    <X className="h-3 w-3" />
                    <span>清空 ({activeVetoCount})</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] tnum">
                {data?.curationSummary && data.curationSummary.modelVerifiedCount > 0 && (
                  <span className="text-slate-500 dark:text-slate-400">
                    单模型已测 <b className="font-semibold text-emerald-700 dark:text-emerald-400">{data.curationSummary.modelVerifiedCount}</b>
                  </span>
                )}
                {data?.curationSummary && data.curationSummary.aliasMismatchCount > 0 && (
                  <span className="text-slate-500 dark:text-slate-400">
                    · 改名/前缀 <b className="font-semibold text-amber-700 dark:text-amber-400">{data.curationSummary.aliasMismatchCount}</b>
                  </span>
                )}
                <Link
                  href="/governance#curation-tiers"
                  className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                  title={TIER1_CRITERIA_TOOLTIP}
                >
                  严选准入准则 →
                </Link>
              </div>
            </div>

            {/* Section 3: 价格区间、预算、通道与排序 */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  价格区间、预算与充值折算
                </span>
                <div className="flex items-center gap-2">
                  <select
                    value={budget}
                    onChange={(e) => {
                      setBudget(e.target.value);
                      resetPage();
                    }}
                    aria-label="按月预算筛选"
                    className="rounded-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11.5px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="">不限月预算</option>
                    <option value="m10">≤ ¥10/月</option>
                    <option value="m30">≤ ¥30/月</option>
                    <option value="m60">≤ ¥60/月</option>
                    <option value="d30">省 70%+</option>
                    <option value="d50">省 50%+</option>
                  </select>
                  <span className="hidden sm:inline text-[11px] text-slate-400">
                    输入/输出/缓存单价单位：人民币每百万 Token
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 tnum">
                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium text-slate-500">月估范围（¥/月）</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={minPrice}
                      onChange={(e) => {
                        setMinPrice(e.target.value);
                        resetPage();
                      }}
                      placeholder="最低"
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                    <span className="text-slate-400">–</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={maxPrice}
                      onChange={(e) => {
                        setMaxPrice(e.target.value);
                        resetPage();
                      }}
                      placeholder="最高"
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-input" className="block text-[11px] font-medium text-slate-500">
                    输入单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-input"
                    type="number"
                    min="0"
                    step="any"
                    value={maxInput}
                    onChange={(e) => {
                      setMaxInput(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 15"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-output" className="block text-[11px] font-medium text-slate-500">
                    输出单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-output"
                    type="number"
                    min="0"
                    step="any"
                    value={maxOutput}
                    onChange={(e) => {
                      setMaxOutput(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 60"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-cache" className="block text-[11px] font-medium text-slate-500">
                    缓存单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-cache"
                    type="number"
                    min="0"
                    step="any"
                    value={maxCache}
                    onChange={(e) => {
                      setMaxCache(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 2"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                    <span>充值折算上限（¥=$1）</span>
                    {maxTopup && (
                      <button
                        type="button"
                        onClick={() => {
                          setMaxTopup("");
                          resetPage();
                        }}
                        className="text-blue-600 hover:underline"
                      >
                        不限
                      </button>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    {(["1", "2", "5"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => {
                          setMaxTopup(maxTopup === v ? "" : v);
                          resetPage();
                        }}
                        className={`shrink-0 rounded px-1.5 py-1 text-[11px] font-medium transition-colors ${
                          maxTopup === v
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        ≤¥{v}
                      </button>
                    ))}
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={maxTopup}
                      onChange={(e) => {
                        setMaxTopup(e.target.value);
                        resetPage();
                      }}
                      placeholder="自定义"
                      className="min-w-0 flex-1 rounded border border-slate-200 bg-slate-50/60 px-1.5 py-1 text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">渠道分层</span>
                <div className="inline-flex flex-wrap rounded-md border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                  {(
                    [
                      ["standard", "常规主力组"],
                      ["all", "全部渠道(含特惠)"],
                      ["caveat", "仅低价特惠组"],
                      ["welfare", "仅免费福利组"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setLane(val);
                        setQuickTask(null);
                        resetPage();
                      }}
                      className={`whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                        lane === val
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">计费模式</span>
                <div className="inline-flex rounded-md border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                  {(
                    [
                      ["token", "按量 Token"],
                      ["call", "按次计费"],
                      ["all", "全部"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setKind(val);
                        setQuickTask(null);
                        resetPage();
                      }}
                      className={`whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                        kind === val
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">全维排序</span>
                <select
                  value={sort}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSort(next);
                    setDir(DEFAULT_SORT_DIR[next] ?? "desc");
                    setQuickTask(null);
                    resetPage();
                  }}
                  aria-label="全维度排序方式"
                  className="rounded-md border border-slate-200/90 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {Object.entries(SORT_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      按{lbl}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setDir((d) => (d === "asc" ? "desc" : "asc"));
                    resetPage();
                  }}
                  className="rounded-md border border-slate-200/90 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {dir === "asc" ? "升序 ↑" : "降序 ↓"}
                </button>
              </div>
            </div>

            {/* Section 4: 15 类渠道来源标签 (embedded inside drawer) */}
            <ChannelFilterBar
              includeTags={includeChannels}
              excludeTags={excludeChannels}
              counts={data?.channelTagCounts}
              onChangeInclude={(next) => {
                setIncludeChannels(next);
                resetPage();
              }}
              onChangeExclude={(next) => {
                setExcludeChannels(next);
                resetPage();
              }}
              onlyCheckin={onlyCheckin}
              onlyOauth={onlyOauth}
              onToggleCheckin={() => {
                setOnlyCheckin((v) => !v);
                resetPage();
              }}
              onToggleOauth={() => {
                setOnlyOauth((v) => !v);
                resetPage();
              }}
              scopeLabel="渠道来源"
              collapsible={false}
              defaultExpanded
              embedded
            />

            {/* Section 5: 能力复选框 & 显示设置（密度 / 隐性成本列 / 重置） */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyCache}
                    onChange={(e) => {
                      setOnlyCache(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  仅标明缓存折扣
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyClaudeCode}
                    onChange={(e) => {
                      setOnlyClaudeCode(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  支持 Claude Code 原生
                </label>

                <label
                  title="排除同时提供低价特惠/逆向分组的站点，只保留全站纯常规渠道站"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={onlyClean}
                    onChange={(e) => {
                      setOnlyClean(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  仅纯常规站(无低价组)
                </label>

                <label
                  title="默认折叠同品牌多域名镜像以避免刷屏；取消勾选可展开显示全部域名"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={dedup}
                    onChange={(e) => {
                      setDedup(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  折叠同源镜像
                  <span className="text-[11px] font-normal text-slate-400">(关=展全部域)</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {viewMode === "table" && (
                  <div
                    className="inline-flex rounded-md border border-slate-200/90 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                    title="切换表格行高密度"
                  >
                    <button
                      type="button"
                      onClick={() => setDensity("compact")}
                      className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-all ${
                        density === "compact"
                          ? "bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      紧凑行高
                    </button>
                    <button
                      type="button"
                      onClick={() => setDensity("comfortable")}
                      className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-all ${
                        density === "comfortable"
                          ? "bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      舒适行高
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowHiddenCosts((v) => !v)}
                  aria-pressed={showHiddenCosts}
                  title="展示停服重试风险、首字等待体验、账单透明星级与企业合规开票支持"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    showHiddenCosts
                      ? "border-indigo-500 bg-indigo-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  }`}
                >
                  <Eye className="h-3.5 w-3.5 shrink-0" />
                  <span>隐性成本列</span>
                </button>

                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  <RotateCcw className="h-3 w-3" /> 重置筛选
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Flowing Blue Progress Bar (zero silent freeze on model/filter switch) */}
        <div className="relative h-[2px] w-full overflow-hidden bg-transparent">
          {isFetching && (
            <div
              className="h-full w-1/3 rounded-full bg-gradient-to-r from-blue-400 via-blue-600 to-indigo-500"
              style={{ animation: "rp-progress-slide 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite" }}
            />
          )}
        </div>

        {/* Free Trial Tip Banner */}
        {onlyFree && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/75 px-4 py-1.5 text-[12px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            <div className="flex items-center gap-1.5">
              <Gift className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>以下站点通常注册送体验金或含免费模型，建议先 0 元试跑再决定是否充值</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOnlyFree(false);
                if (quickTask === "free") {
                  setQuickTask(null);
                  setLane("standard");
                  setKind("token");
                  selectScenePreset("personal");
                  return;
                }
                resetPage();
              }}
              className="shrink-0 whitespace-nowrap font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-300"
            >
              查看全部站点
            </button>
          </div>
        )}
        </div>

        {/* Main Content: 7-Column High-Density Table OR 4-Column Compact Card Grid */}
        <div className="relative mt-4 md:mt-0">
          {isFetching && !isLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center bg-white/40 pt-14 backdrop-blur-[1px] dark:bg-slate-950/40">
              <div className="inline-flex items-center gap-2 rounded-full border border-blue-200/90 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-blue-700 shadow-md dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                正在加载该模型最新报价...
              </div>
            </div>
          )}

          {viewMode === "table" ? (
            <>
              {/* Desktop 7-Column Table (100% features preserved, table-auto prevents hidden-col 0px theft & right void) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/45 dark:text-slate-400">
                    <th className="w-8 py-2.5 pl-2.5 pr-1 text-center">#</th>
                    <th className="py-2.5 px-2.5 xl:w-[204px] xl:max-w-[206px]">
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        <span>站点</span>
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="score"
                          label="推荐"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title={`按算法综合推荐分排序（${PARTNER_TIER_ZERO_WEIGHT_NOTE}）`}
                        />
                      </div>
                    </th>
                    <th className="w-[164px] py-3 px-2">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-0.5 mr-0.5">
                          报价(¥/百万)
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="已按各站核实的人民币充值汇率统一折算；主数值为每百万 Token 实付输入/输出价，下方标注相对官网折数与缓存价"
                          >
                            <HelpCircle className="h-3 w-3" />
                          </span>
                        </span>
                        <SortBtn
                          field="price"
                          label="月"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按当前模型的月用量估算排序"
                        />
                        <SortBtn field="input" label="入" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按输入单价排序（¥/百万）" />
                        <SortBtn field="output" label="出" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按输出单价排序（¥/百万）" />
                        <SortBtn field="cache" label="缓" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按缓存单价排序（¥/百万）" />
                      </div>
                    </th>
                    <th className="hidden lg:table-cell w-[102px] py-3 px-2.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <SortBtn
                          field="topup"
                          label="汇率·门槛"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按充值汇率排序（¥=$1 越低越划算；下方同步展示已核实的起充门槛与支付方式）"
                        />
                        <span
                          className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                          title="¥=$1 表示购入 1 美元站内额度实际需要的人民币；已核=经过账单或官方公告交叉确认，自报=站方公开口径"
                        >
                          <HelpCircle className="h-3 w-3" />
                        </span>
                      </div>
                    </th>
                    <th className="w-[176px] max-w-[180px] py-3 px-2.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-0.5 mr-0.5">
                          可用性
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="第一行展示近 30 天可达率、采样次数与响应速度（区分模型真实出字 vs 站级抓价接口）；第二/三行展示 12 次心跳、分组直连、缓存覆盖率、24h 活跃与抓价更新"
                          >
                            <HelpCircle className="h-3 w-3" />
                          </span>
                        </span>
                        <SortBtn
                          field="uptime"
                          label="可达"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按近 30 天网站可达率排序（抓价接口，不是模型实测）"
                        />
                        <SortBtn
                          field="speed"
                          label="响应"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按响应延迟排序（优先本模型实测首字；当前列表无单模型实测时按站级抓价接口耗时排序，非模型出字速度）"
                        />
                      </div>
                    </th>
                    <th className="hidden xl:table-cell w-[192px] max-w-[196px] py-3 px-2.5">
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        <span>真伪·指纹</span>
                        <span
                          className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                          title="展示模型真伪/Key智商实测结论（含疑似套壳/降智预警）、支持的 API 协议指纹（OAI/Resp/Ant/Gem）、真实缓存命中与模型改名映射"
                        >
                          <HelpCircle className="h-3 w-3" />
                        </span>
                      </div>
                    </th>
                    <th className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} w-[166px] max-w-[170px] py-3 px-2.5`}>
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-0.5 mr-0.5">
                          信任·规模
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="展示建站年限、全球流量、7 项抗跑路/售后体检与全站收录模型数量，点击体检分数可逐项展开核对"
                          >
                            <HelpCircle className="h-3 w-3" />
                          </span>
                        </span>
                        <SortBtn
                          field="traffic"
                          label="流量"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按全球流量名次排序（名次越靠前越大站）"
                        />
                        <SortBtn
                          field="models"
                          label="款"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按全站收录模型总数排序"
                        />
                      </div>
                    </th>
                    {showHiddenCosts && (
                      <th
                        className="w-[108px] py-2.5 px-2 whitespace-nowrap"
                        title="停服重试风险 / 站点响应 / 账单透明星级 / 企业合规支持"
                      >
                        隐性成本
                      </th>
                    )}
                    <th className="rp-no-print w-[196px] py-3 pl-1 pr-2.5 text-right whitespace-nowrap">操作</th>
                  </tr>
                </thead>

                <tbody
                  className={`divide-y divide-slate-100 transition-opacity duration-150 dark:divide-slate-800/80 ${
                    isFetching && !isLoading ? "opacity-55" : ""
                  }`}
                >
                  {isLoading && (
                    <>
                      <tr>
                        <td
                          colSpan={tableColSpan}
                          className="py-4 text-center text-[12.5px] font-medium text-blue-600 dark:text-blue-400"
                        >
                          <span className="inline-flex items-center gap-2">
                            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                            正在加载该模型最新报价...
                          </span>
                        </td>
                      </tr>
                      {Array.from({ length: 8 }).map((_, idx) => (
                        <tr key={idx} className="animate-pulse">
                          <td className="py-2.5 pl-3 pr-1.5 text-center">
                            <div className="mx-auto h-3.5 w-4 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="flex items-center gap-2">
                              <div className="h-[26px] w-[26px] rounded-lg bg-slate-100 dark:bg-slate-800" />
                              <div className="space-y-1.5">
                                <div className="h-3.5 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                                <div className="h-2.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="hidden lg:table-cell py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-16 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="hidden xl:table-cell py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} py-2.5 px-2.5`}>
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-28 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          {showHiddenCosts && (
                            <td className="py-2.5 px-2">
                              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                            </td>
                          )}
                          <td className="rp-no-print py-2.5 pl-2 pr-3.5 text-right">
                            <div className="ml-auto h-6 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                        </tr>
                      ))}
                    </>
                  )}

                  {isError && (
                    <tr>
                      <td
                        colSpan={tableColSpan}
                        className={isPaginationLimit || isAuthRequired ? "p-4 sm:p-6" : "py-10 text-center text-sm text-rose-600"}
                      >
                        {isAuthRequired ? (
                          <div className="space-y-3">
                            <AuthGateWall
                              compact
                              title={page > 5 ? "免费登录后继续翻看第 6 页及全库明细" : "登录后解锁更多全库明细"}
                              subtitle="前 5 页（最多 100 家站点）已对所有访客免费开放场景切换、搜索与排序；为防止批量拖库，翻看第 6 页起需免费登录账号。"
                            />
                            {page > 1 && (
                              <div className="text-center">
                                <button
                                  type="button"
                                  onClick={resetPage}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页继续免费浏览
                                </button>
                              </div>
                            )}
                          </div>
                        ) : isPaginationLimit ? (
                          <PaginationLimitCard onResetPage={resetPage} />
                        ) : (
                          <>加载失败：{error instanceof Error ? error.message : "未知错误"}</>
                        )}
                      </td>
                    </tr>
                  )}

                  {!isLoading && !isError && data?.rows.length === 0 && (
                    <tr>
                      <td colSpan={tableColSpan} className="py-10 text-center text-sm text-slate-400">
                        <div>当前场景或筛选条件下暂无站点，可放宽条件或切换场景查看全量分布。</div>
                        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                          {tier !== "all" && (
                            <button
                              type="button"
                              onClick={() => selectCurationTier("all")}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                            >
                              切回「全部公开报价」
                            </button>
                          )}
                          {(activeAdvancedCount > 0 || activeVetoCount > 0 || activeChannelFilterCount > 0) && (
                            <button
                              type="button"
                              onClick={resetAllFilters}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> 一键重置筛选
                            </button>
                          )}
                          {scenePreset !== "all" && (
                            <button
                              type="button"
                              onClick={() => selectScenePreset("all")}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              查看「{getSceneDisplayLabel("all")}」
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}

                  {!isError && data?.rows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const truth = readRowTruth(row);
                    const isExpanded = expandedRow?.domain === siteId;
                    const expandFocus = isExpanded ? expandedRow?.focus : undefined;
                    const mirrorCount = row.mirrorCount ?? 1;
                    const cellPy = isCompact ? "py-2.5" : "py-3.5";
                    const isZoneMatch = highlightZone != null && row.quote.priceZone === highlightZone;
                    const showAlias = isNonStandardAlias(row.quote, data?.model);
                    const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";

                    const mirrorBtn =
                      mirrorCount > 1 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(siteId, "mirrors");
                          }}
                          title={
                            row.mirrorDomains && row.mirrorDomains.length > 0
                              ? `同源镜像域：${row.mirrorDomains.join("、")}（点击展开全部镜像对比）`
                              : `共收录 ${mirrorCount} 个同源域名，点击展开`
                          }
                          className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 text-[10.5px] leading-tight transition-colors ${
                            expandFocus === "mirrors"
                              ? "bg-blue-600 text-white"
                              : "text-slate-400 underline decoration-dotted underline-offset-2 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
                          }`}
                        >
                          <GitBranch className="h-2.5 w-2.5" />
                          <span>{mirrorCount}域{expandFocus === "mirrors" ? "▴" : "▾"}</span>
                        </button>
                      ) : undefined;

                    const cleanGroup = row.quote.groupName?.trim() || "";
                    const groupRatio = row.quote.groupRatio;
                    const needsGroupSwitch = row.quote.defaultGroupAvailable === false;
                    const groupLabel = cleanGroup || "default";
                    const groupRatioTxt =
                      groupRatio != null && Number.isFinite(groupRatio)
                        ? ` ×${Number(groupRatio.toFixed(2))}`
                        : "";
                    const groupSlot = (
                      <div className="flex min-w-0 items-center gap-1 text-[11px] leading-[1.35]">
                        <span
                          className={`inline-flex shrink-0 items-center rounded px-1 py-px text-[10px] font-medium whitespace-nowrap ${
                            needsGroupSwitch
                              ? "border border-amber-200/80 bg-amber-50/80 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300"
                              : "border border-slate-200/80 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400"
                          }`}
                          title={
                            needsGroupSwitch
                              ? `该模型位于指定分组「${groupLabel}」${groupRatioTxt}，点击右侧「配置」会自动带入`
                              : "当前使用默认直连分组"
                          }
                        >
                          {needsGroupSwitch ? "需切组" : "分组"}
                        </span>
                        <span
                          className="min-w-0 truncate font-mono text-slate-500 dark:text-slate-400"
                          title={`当前引用分组：${groupLabel}${groupRatioTxt}`}
                        >
                          {groupLabel}
                        </span>
                        {groupRatioTxt && (
                          <span className="shrink-0 font-mono text-[10.5px] text-slate-400 tnum dark:text-slate-500">
                            {groupRatioTxt.trim()}
                          </span>
                        )}
                      </div>
                    );

                    const partnerTier = resolvePartnerTier(row);
                    const tierRowCls = partnerTierRowClass(partnerTier);
                    const tierAccentCls = partnerTierAccentCellClass(partnerTier);
                    const rowHighlightCls = isExpanded
                      ? "bg-blue-50/35 dark:bg-blue-950/20"
                      : isZoneMatch
                        ? "bg-blue-50/40 hover:bg-blue-50/70 dark:bg-blue-950/25 dark:hover:bg-blue-950/40"
                        : tierRowCls || "hover:bg-slate-50/80 dark:hover:bg-slate-800/35";
                    const freeForThisModel = isRowFreeQuote(row);
                    const showChannelTags = !isFlaggedRow && Boolean(row.channelTags && row.channelTags.length > 0);
                    const hasRowSubMeta = showAlias || isFlaggedRow || showChannelTags;

                    const detailQs = new URLSearchParams();
                    const detailModelSlug = row.quote.modelSlug || data?.model.slug || model;
                    if (detailModelSlug) detailQs.set("model", detailModelSlug);
                    if (cleanGroup) detailQs.set("group", cleanGroup);
                    const detailSuffix = detailQs.toString() ? `?${detailQs.toString()}` : "";
                    const detailHref =
                      (row.siteToken
                        ? `/s/${encodeURIComponent(row.siteToken)}`
                        : `/site/${encodeURIComponent(displayDomain)}`) + detailSuffix;

                    return (
                      <Fragment key={siteId}>
                        <tr className={`group/row transition-colors ${rowHighlightCls}`}>
                          {/* Col 1: # Rank (gold/silver/bronze medals for top 3) */}
                          <td className={`${cellPy} pl-2.5 pr-1 text-center align-top text-[11.5px] font-medium tnum ${tierAccentCls}`}>
                            {rankNum === 1 ? (
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-100/90 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/70 dark:text-amber-300 dark:ring-amber-800">
                                1
                              </span>
                            ) : rankNum === 2 ? (
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-200/75 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-300/90 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700">
                                2
                              </span>
                            ) : rankNum === 3 ? (
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-orange-100/85 text-[11px] font-semibold text-orange-800 ring-1 ring-orange-300/80 dark:bg-orange-950/60 dark:text-orange-300 dark:ring-orange-800">
                                3
                              </span>
                            ) : (
                              <span className="inline-flex h-5 w-5 items-center justify-center text-slate-400 dark:text-slate-500">
                                {rankNum}
                              </span>
                            )}
                          </td>

                          {/* Col 2: Station — keep original score ring, group × ratio & badges */}
                          <td className={`${cellPy} max-w-[235px] lg:max-w-[245px] xl:w-[204px] xl:max-w-[206px] px-2.5 align-top overflow-hidden`}>
                            <StationIdentity
                              domain={displayDomain}
                              siteToken={row.siteToken}
                              name={row.name}
                              grade={row.grade}
                              score={row.score}
                              verifLevel={row.verifLevel}
                              groupCount={row.groupCount}
                              hasCaveatGroups={row.hasCaveatGroups}
                              hasFree={freeForThisModel}
                              partnerTier={partnerTier}
                              isSelfOperated={row.isSelfOperated}
                              isAffiliatePartner={row.isAffiliatePartner}
                              supportsInvoice={row.supportsInvoice}
                              compact
                              domainSuffix={mirrorBtn}
                              groupSlot={groupSlot}
                              detailQuery={detailSuffix}
                            />
                            {(isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken) ||
                              Boolean(row.verifReports?.some((rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed")) ||
                              (toolIntent === "codex" &&
                                (!row.quote.protocols || row.quote.protocols.length === 0))) && (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 pl-[34px]">
                                {(() => {
                                  const badRep = row.verifReports?.find(
                                    (rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed",
                                  );
                                  if (!badRep) return null;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(siteId, "verif")}
                                      className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0 text-[10px] font-bold text-rose-700 ring-1 ring-rose-300/85 transition-colors hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80"
                                      title="检测到疑似套壳/降智或实测未通过，点击查看核验详情"
                                    >
                                      <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                      <span>
                                        {badRep.verdict === "fake"
                                          ? "✕ 疑似套壳"
                                          : badRep.verdict === "downgraded"
                                            ? "✕ 疑似降智"
                                            : "✕ 验真未通过"}
                                      </span>
                                    </button>
                                  );
                                })()}
                                {isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken) && (
                                  <span
                                    className="inline-flex items-center rounded bg-amber-100/90 px-1.5 py-0 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-300/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70"
                                    title="该站点已在你的本地加密账号/Key 库中，可直接与周边候选对比价格与在线率"
                                  >
                                    ★ 我在用
                                  </span>
                                )}
                                {toolIntent === "codex" &&
                                  (!row.quote.protocols || row.quote.protocols.length === 0) && (
                                    <span
                                      className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                                      title="该站未公开声明 OpenAI Responses 协议支持，建议进对方后台确认后再用于 Codex"
                                    >
                                      协议未知
                                    </span>
                                  )}
                              </div>
                            )}
                            {hasRowSubMeta && (
                              <div className="mt-1 flex flex-wrap items-center gap-1 pl-[34px] opacity-80 transition-opacity group-hover/row:opacity-100">
                                {isFlaggedRow && (
                                  <span
                                    className="text-[11px] font-medium leading-tight text-rose-600 dark:text-rose-400"
                                    title="该站被标记为异常（疑似套壳 / 降智 / 价格异常），充值前请先核查"
                                  >
                                    ⚠ 被标记异常，疑似套壳 / 降智
                                  </span>
                                )}
                                {showChannelTags && (
                                  <ChannelTagBadges
                                    tags={row.channelTags}
                                    max={2}
                                    compact
                                    neutral
                                    activeTags={includeChannels}
                                    onTagClick={handleQuickChannelClick}
                                  />
                                )}
                                {showAlias && row.quote.rawModelName && (
                                  <RawModelCopyChip
                                    rawModelName={row.quote.rawModelName}
                                    mismatch={row.quote.rawModelAliasMismatch}
                                    maxWidthCls="max-w-[155px]"
                                  />
                                )}
                              </div>
                            )}
                          </td>

                          {/* Col 3: 本模型实付 — official-API discount, unit prices, cache */}
                          <td className={`${cellPy} px-2 align-top overflow-hidden`}>
                            <RowPriceCell
                              row={row}
                              truth={truth}
                              expanded={expandFocus === "overview"}
                              onToggleDetail={() => toggleExpand(siteId, "overview")}
                              sortField={sort}
                            />
                          </td>

                          {/* Col 4: 汇率·门槛 — the rate, its evidence level/age, plus conditional entry/payment facts */}
                          <td className={`hidden lg:table-cell ${cellPy} px-2.5 align-top overflow-hidden`}>
                            <RateCell row={row} truth={truth} />
                          </td>

                          {/* Col 5: 可用性 — detailed reachability, sample count, HTTP/TTFT latency, 12-bar heartbeat & freshness */}
                          <td className={`${cellPy} max-w-[180px] px-2.5 align-top overflow-hidden`}>
                            <StabilityMeter
                              uptime30d={row.uptime30d}
                              medianMs={row.medianMs}
                              hbStrip={row.hbStrip}
                              verifLevel={row.verifLevel}
                              verifTps={row.verifTps}
                              verifTtftMs={row.verifTtftMs}
                              onClick={() => setInspectRow(row)}
                              scope="model"
                              modelVerifLevel={row.modelVerif?.level}
                              modelVerdict={row.modelVerif?.verdict}
                              modelSlug={row.quote.modelSlug || data?.model.slug || model}
                              verifReports={row.verifReports}
                              verifOpen={expandFocus === "verif"}
                              onOpenVerifReport={() => toggleExpand(siteId, "verif")}
                              defaultGroupAvailable={row.quote.defaultGroupAvailable}
                              hasStatusPage={Boolean(
                                row.passport?.hasStatusPage || row.passport?.statusPageUrl || row.dossier?.statusPageUrl,
                              )}
                              statusPageUrl={row.passport?.statusPageUrl ?? row.dossier?.statusPageUrl ?? null}
                              hasModelTagged={Boolean(cleanGroup || (row.channelTags && row.channelTags.length > 0))}
                              hideShieldOnXl
                              hideGroupHint
                              cacheCoverage={row.cacheCoverage}
                              activity24h={row.activity24h}
                              fetchedAt={row.quote.fetchedAt}
                              truth={truth}
                            />
                          </td>

                          {/* Col 6: 真伪·指纹 — dedicated Authenticity, Key IQ, Protocol Fingerprint & Alias Mapping column */}
                          <td className={`hidden xl:table-cell max-w-[196px] ${cellPy} px-2.5 align-top overflow-hidden`}>
                            <AuthenticityFingerprintCell
                              verifLevel={row.verifLevel}
                              modelVerifLevel={row.modelVerif?.level}
                              modelVerdict={row.modelVerif?.verdict}
                              modelSlug={row.quote.modelSlug || data?.model.slug || model}
                              hasModelProbedTtft={truth.hasModelProbedTtft}
                              verifReports={row.verifReports}
                              verifCacheRate={row.verifCacheRate}
                              cacheCoverage={row.cacheCoverage}
                              protocols={row.quote.protocols}
                              hasAnthropic={row.hasAnthropic}
                              rawModelName={row.quote.rawModelName}
                              rawModelAliasMismatch={row.quote.rawModelAliasMismatch}
                              verifOpen={expandFocus === "verif"}
                              onOpenVerifReport={() => toggleExpand(siteId, "verif")}
                              onOpenKeyTester={() => {
                                const activeModelSlug = data?.model.slug || model;
                                appStore.openKeyTester(
                                  siteId,
                                  row.name,
                                  isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                  {
                                    model: activeModelSlug,
                                    rawModel: row.quote.rawModelName || undefined,
                                    group: row.quote.groupName || undefined,
                                    protocol:
                                      activeModelSlug.toLowerCase().includes("claude") && row.hasAnthropic
                                        ? "anthropic"
                                        : "openai",
                                  },
                                );
                              }}
                            />
                          </td>

                          {/* Col 7: 信任·规模 — site age / traffic, 7-gate checkup, after-sales channel & window/entry policy */}
                          <td
                            className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} max-w-[170px] ${cellPy} px-2.5 align-top overflow-hidden`}
                          >
                            <TrustScaleCell
                              row={row}
                              gatesOpen={expandFocus === "passport"}
                              onToggleGates={() => toggleExpand(siteId, "passport")}
                            />
                          </td>

                          {/* Optional Col: Hidden Costs (auto-enabled in production / enterprise) */}
                          {showHiddenCosts && (
                            <td className={`${cellPy} px-1.5 align-top overflow-hidden`}>
                              <HiddenCostCompactCell
                                row={row}
                                enterpriseFirst={activePreset.pinnedHiddenCols[0] === "compliance"}
                              />
                            </td>
                          )}

                          {/* Col 8: Fixed 2-Row Actions Grid (真窗/直达 + 配置 | 实测 · 测Key · 存这家 · +对比) */}
                          <td className={`rp-no-print ${cellPy} pl-1 pr-2.5 text-right whitespace-nowrap align-top`}>
                            {(() => {
                              const isSaved = isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken);
                              const activeModelSlug = data?.model.slug || model;
                              return (
                                <div className="inline-flex flex-col items-end gap-1">
                                  <div className="grid grid-cols-[90px_76px] gap-1.5">
                                    <SmartGateActionButton
                                      passport={row.passport}
                                      domain={displayDomain}
                                      siteToken={row.siteToken}
                                      name={row.name}
                                      compact
                                      className="w-full justify-center"
                                      onOpenPreview={() =>
                                        appStore.openMiniBrowser(
                                          siteId,
                                          row.name,
                                          row.siteToken,
                                          false,
                                          buildRowQuoteContext(row, activeModelSlug, data?.model.displayName),
                                        )
                                      }
                                      onOpenCompanion={() =>
                                        appStore.openMiniBrowser(
                                          siteId,
                                          row.name,
                                          row.siteToken,
                                          false,
                                          buildRowQuoteContext(row, activeModelSlug, data?.model.displayName),
                                        )
                                      }
                                      onOpenOutbound={() => void handleRowOutbound(row)}
                                    />
                                    <Link
                                      href={buildMarketSetupHref(row, activeModelSlug, toolIntent)}
                                      className="inline-flex h-[26px] w-full box-border items-center justify-center gap-1 whitespace-nowrap rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:hover:bg-emerald-600 dark:hover:text-white"
                                      title="带入该站与精确调用名，10 秒复制 Claude Code / Cherry Studio / Cursor 配置"
                                    >
                                      <Wrench className="h-2.5 w-2.5 shrink-0" />
                                      <span>配置</span>
                                    </Link>
                                  </div>

                                  <div className="grid grid-cols-[40px_36px_50px_44px] gap-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    <Link
                                      href={buildMarketPlaygroundHref(row, activeModelSlug)}
                                      className="inline-flex h-[22px] w-full box-border items-center justify-center gap-0.5 whitespace-nowrap rounded font-medium text-slate-500 transition-colors hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                                      title="进入 L1 免费实测沙盒横向对比 TTFT、吞吐与费用"
                                    >
                                      <FlaskConical className="h-2.5 w-2.5 shrink-0" />
                                      <span>实测</span>
                                    </Link>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        appStore.openKeyTester(
                                          siteId,
                                          row.name,
                                          isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                          {
                                            model: activeModelSlug,
                                            rawModel: row.quote.rawModelName || undefined,
                                            group: row.quote.groupName || undefined,
                                            protocol:
                                              activeModelSlug.toLowerCase().includes("claude") && row.hasAnthropic
                                                ? "anthropic"
                                                : "openai",
                                          },
                                        )
                                      }
                                      className="inline-flex h-[22px] w-full box-border items-center justify-center whitespace-nowrap rounded font-medium hover:text-emerald-600 dark:hover:text-emerald-400"
                                    >
                                      测Key
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        appStore.saveQuickSiteToVault({
                                          domain: siteId,
                                          name: row.name,
                                          siteToken: row.siteToken,
                                          baseUrl: isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                          model: activeModelSlug,
                                          group: row.quote.groupName || undefined,
                                        })
                                      }
                                      className={`inline-flex h-[22px] w-full box-border items-center justify-center gap-0.5 whitespace-nowrap rounded font-medium transition-colors ${
                                        isSaved
                                          ? "text-amber-600 dark:text-amber-400"
                                          : "hover:text-amber-600 dark:hover:text-amber-400"
                                      }`}
                                      title={isSaved ? "已存进本地加密密码本" : "一键保存该站点进本地加密密码本"}
                                    >
                                      <Star className={`h-2.5 w-2.5 shrink-0 ${isSaved ? "fill-amber-500 text-amber-500" : ""}`} />
                                      <span>{isSaved ? "已存" : "存这家"}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => toggleRowCompare(row)}
                                      className={`inline-flex h-[22px] w-full box-border items-center justify-center whitespace-nowrap rounded font-medium transition-colors ${
                                        isCmp
                                          ? "text-blue-600 dark:text-blue-400"
                                          : "hover:text-blue-600 dark:hover:text-blue-400"
                                      }`}
                                    >
                                      {isCmp ? "✓已对比" : "+对比"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>

                        {/* L2 Inline Progressive Disclosure Panel + Zero-Open Station Dossier */}
                        {isExpanded && data && (
                          <tr className="bg-slate-50/85 dark:bg-slate-900/65">
                            <td colSpan={tableColSpan} className="border-t border-blue-200/70 p-3 dark:border-blue-900/50">
                              <div className="space-y-2.5">
                                <div className="rp-no-print flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                                  <span className="text-[11px] font-medium text-slate-400">
                                    针对 {row.name || displayDomain} 的快捷操作
                                  </span>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Link
                                      href={buildMarketSetupHref(row, data.model.slug || model, toolIntent)}
                                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    >
                                      <Wrench className="h-3 w-3" /> 一键配置客户端
                                    </Link>
                                    <Link
                                      href={buildMarketPlaygroundHref(row, data.model.slug || model)}
                                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                    >
                                      <FlaskConical className="h-3 w-3" /> 在线实测速度
                                    </Link>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        appStore.openKeyTester(
                                          siteId,
                                          row.name,
                                          isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                          {
                                            model: data.model.slug || model,
                                            rawModel: row.quote.rawModelName || undefined,
                                            group: row.quote.groupName || undefined,
                                            protocol:
                                              (data.model.slug || model).toLowerCase().includes("claude") && row.hasAnthropic
                                                ? "anthropic"
                                                : "openai",
                                          },
                                        )
                                      }
                                      className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                    >
                                      测 Key
                                    </button>
                                    <Link
                                      href={detailHref}
                                      className="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
                                    >
                                      完整档案 <ArrowUpRight className="h-3 w-3" />
                                    </Link>
                                  </div>
                                </div>
                                {expandFocus === "verif" ? (
                                  <VerifReportCard
                                    row={row}
                                    siteId={siteId}
                                    activeModelSlug={data.model.slug || model}
                                    modelDisplayName={data.model.displayName}
                                    truth={truth}
                                    onClose={() => setExpandedRow(null)}
                                    onSwitchToOverview={() => toggleExpand(siteId, "overview")}
                                  />
                                ) : expandFocus === "passport" && row.passport ? (
                                  <SevenGateDetailCard passport={row.passport} />
                                ) : (
                                  <>
                                    {(row.dossier ||
                                      (row.modelGroups && row.modelGroups.length > 0) ||
                                      (row.channelTags && row.channelTags.length > 0)) && (
                                      <StationZeroOpenDossier
                                        dossier={row.dossier}
                                        modelGroups={row.modelGroups}
                                        channelTags={row.channelTags}
                                        siteId={row.siteToken || row.domain}
                                        mode="expanded-panel"
                                        onTagClick={handleQuickChannelClick}
                                        onOpenShots={() =>
                                          appStore.openMiniBrowser(row.siteToken || row.domain, row.name, row.siteToken)
                                        }
                                      />
                                    )}
                                    <PriceDisclosurePanel
                                      domain={displayDomain}
                                      siteToken={row.siteToken}
                                      stationName={row.name}
                                      modelSlug={data.model.slug}
                                      modelDisplayName={data.model.displayName}
                                      activeGroupName={row.quote.groupName}
                                      highlightMirrors={expandFocus === "mirrors"}
                                      passport={row.passport}
                                      truth={truth}
                                      onClose={() => setExpandedRow(null)}
                                    />
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}

                        {/* Native Inline Sponsor Row after Row #5 */}
                        {idx === 4 && inlineSponsor && (
                          <tr className="rp-no-print bg-slate-50/40 dark:bg-slate-950/30">
                            <td colSpan={tableColSpan} className="px-3 py-2">
                              <InlineSponsorBanner slot={inlineSponsor} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

              {/* Native Mobile Station Card List (< md: zero squished table, zero clipped numbers) */}
              <div
                className={`md:hidden transition-opacity duration-150 ${
                  isFetching && !isLoading ? "opacity-55" : ""
                }`}
              >
                {isLoading && (
                  <div className="divide-y divide-slate-100 p-3 dark:divide-slate-800 animate-pulse">
                    <div className="pb-3 text-center text-[12px] font-medium text-blue-600 dark:text-blue-400">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                        正在加载该模型最新报价...
                      </span>
                    </div>
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="space-y-2 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1.5">
                            <div className="h-4 w-36 rounded bg-slate-100 dark:bg-slate-800" />
                            <div className="h-3 w-28 rounded bg-slate-100 dark:bg-slate-800" />
                          </div>
                          <div className="space-y-1.5 text-right">
                            <div className="ml-auto h-4 w-16 rounded bg-slate-100 dark:bg-slate-800" />
                            <div className="ml-auto h-3 w-14 rounded bg-slate-100 dark:bg-slate-800" />
                          </div>
                        </div>
                        <div className="h-12 rounded-lg bg-slate-100/80 dark:bg-slate-800/70" />
                        <div className="flex gap-1.5">
                          <div className="h-8 flex-1 rounded-md bg-slate-100 dark:bg-slate-800" />
                          <div className="h-8 w-14 rounded-md bg-slate-100 dark:bg-slate-800" />
                          <div className="h-8 w-14 rounded-md bg-slate-100 dark:bg-slate-800" />
                          <div className="h-8 w-12 rounded-md bg-slate-100 dark:bg-slate-800" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {isError && (
                  <div className={isPaginationLimit || isAuthRequired ? "p-3" : "py-10 px-3 text-center text-sm text-rose-600"}>
                    {isAuthRequired ? (
                      <div className="space-y-3">
                        <AuthGateWall
                          compact
                          title={page > 5 ? "免费登录后继续翻看第 6 页及全库明细" : "登录后解锁更多全库明细"}
                          subtitle="前 5 页（最多 100 家站点）已对所有访客免费开放场景切换、搜索与排序；为防止批量拖库，翻看第 6 页起需免费登录账号。"
                        />
                        {page > 1 && (
                          <div className="text-center">
                            <button
                              type="button"
                              onClick={resetPage}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页继续免费浏览
                            </button>
                          </div>
                        )}
                      </div>
                    ) : isPaginationLimit ? (
                      <PaginationLimitCard onResetPage={resetPage} />
                    ) : (
                      <>加载失败：{error instanceof Error ? error.message : "未知错误"}</>
                    )}
                  </div>
                )}

                {!isLoading && !isError && data?.rows.length === 0 && (
                  <div className="px-3 py-10 text-center text-sm text-slate-400">
                    <div>当前场景或筛选条件下暂无站点，可放宽条件或切换场景查看全量分布。</div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                      {tier !== "all" && (
                        <button
                          type="button"
                          onClick={() => selectCurationTier("all")}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                        >
                          切回「全部公开报价」
                        </button>
                      )}
                      {(activeAdvancedCount > 0 || activeVetoCount > 0 || activeChannelFilterCount > 0) && (
                        <button
                          type="button"
                          onClick={resetAllFilters}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> 一键重置筛选
                        </button>
                      )}
                      {scenePreset !== "all" && (
                        <button
                          type="button"
                          onClick={() => selectScenePreset("all")}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          查看「{getSceneDisplayLabel("all")}」
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!isError && data && data.rows.length > 0 && (
                  <div className="space-y-4">
                    {data.rows.map((row, idx) => {
                      const rankNum = pageOffset + idx + 1;
                      const siteId = row.siteToken || row.domain;
                      const displayDomain = row.domainMasked || row.domain;
                      const isCmp = isRowInCompare(row);
                      const truth = readRowTruth(row);
                      const isExpanded = expandedRow?.domain === siteId;
                      const expandFocus = isExpanded ? expandedRow?.focus : undefined;
                      const mirrorCount = row.mirrorCount ?? 1;
                      const isZoneMatch = highlightZone != null && row.quote.priceZone === highlightZone;
                      const showAlias = isNonStandardAlias(row.quote, data?.model);
                      const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";
                      const cleanGroup = row.quote.groupName?.trim() || "";
                      const groupRatio = row.quote.groupRatio;
                      const partnerTier = resolvePartnerTier(row);
                      const tierRowCls = partnerTierRowClass(partnerTier);
                      const freeForThisModel = isRowFreeQuote(row);
                      const showChannelTags = !isFlaggedRow && Boolean(row.channelTags && row.channelTags.length > 0);
                      const rating = getUnifiedRating(row.score, row.verifLevel, row.grade);
                      const masked = isMaskedDomain(displayDomain);
                      const detailQs = new URLSearchParams();
                      const detailModelSlug = row.quote.modelSlug || data?.model.slug || model;
                      if (detailModelSlug) detailQs.set("model", detailModelSlug);
                      if (cleanGroup) detailQs.set("group", cleanGroup);
                      const detailSuffix = detailQs.toString() ? `?${detailQs.toString()}` : "";
                      const detailHref =
                        (row.siteToken
                          ? `/s/${encodeURIComponent(row.siteToken)}`
                          : `/site/${encodeURIComponent(displayDomain)}`) + detailSuffix;

                      const needsGroupSwitch = row.quote.defaultGroupAvailable === false;
                      const badRep = row.verifReports?.find(
                        (rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed",
                      );

                      // Availability calculation (aligned with StabilityMeter)
                      const uptimePct = row.uptime30d != null && Number.isFinite(row.uptime30d) ? Math.round(row.uptime30d) : null;
                      const hasProbedTtft = Boolean(truth.hasModelProbedTtft && truth.modelProbedTtftMs != null && truth.modelProbedTtftMs > 0);
                      const speedMs = hasProbedTtft
                        ? truth.modelProbedTtftMs!
                        : row.medianMs != null && row.medianMs > 0
                          ? row.medianMs
                          : null;
                      const speedLabel = speedMs != null
                        ? hasProbedTtft
                          ? `出字 ${(speedMs / 1000).toFixed(1)}s`
                          : `抓价 ${(speedMs / 1000).toFixed(1)}s`
                        : null;
                      const uptimeDotCls =
                        uptimePct == null
                          ? "bg-slate-300 dark:bg-slate-600"
                          : uptimePct >= 97
                            ? "bg-emerald-500"
                            : uptimePct >= 90
                              ? "bg-amber-500"
                              : "bg-rose-500";

                      const isExtremeLowRisk = row.quote.priceZone === "extreme-low-risk";
                      const isWarnOrFlagged =
                        isFlaggedRow || rating.tone === "warn" || Boolean(badRep);
                      const isVerifiedTier =
                        row.curationTier === "tier1_verified" ||
                        row.verifLevel === "L2+" ||
                        row.verifLevel === "L4+";
                      const cardSurfaceCls = getStationCardSurfaceClass({
                        isExpanded,
                        isZoneMatch,
                        isWarnOrFlagged,
                        isExtremeLowRisk,
                        partnerTier,
                        isFree: freeForThisModel,
                        isVerifiedTier,
                      });

                      return (
                        <Fragment key={siteId}>
                          <article className={`rounded-2xl border p-4 transition-all ${cardSurfaceCls}`}>
                            {/* Top Row: Rank + Full Station Name + Domain/Group + Meaningful Alerts */}
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`inline-flex shrink-0 items-center justify-center rounded px-1 py-0.5 text-[10.5px] font-semibold leading-none tnum ${
                                    rankNum <= 3
                                      ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70"
                                      : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                                  }`}
                                >
                                  #{rankNum}
                                </span>
                                {!row.siteToken && masked ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")
                                    }
                                    className="min-w-0 break-words text-left text-[14px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                                  >
                                    {row.name || displayDomain}
                                  </button>
                                ) : (
                                  <Link
                                    href={detailHref}
                                    className="min-w-0 break-words text-[14px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                                  >
                                    {row.name || displayDomain}
                                  </Link>
                                )}
                                <PartnerTierBadge tier={partnerTier} compact />
                                {rating.tone === "warn" ? (
                                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-rose-50 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/70 dark:text-rose-300 tnum">
                                    {rating.badgeText}
                                  </span>
                                ) : (
                                  <span
                                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-slate-100 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-slate-600 dark:bg-slate-800 dark:text-slate-300 tnum"
                                    title={rating.tooltip}
                                  >
                                    {rating.badgeText}
                                  </span>
                                )}
                                {freeForThisModel && (
                                  <span className="inline-flex shrink-0 items-center rounded bg-emerald-50 px-1.5 py-[2px] text-[10.5px] font-semibold leading-none text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                                    可免试
                                  </span>
                                )}
                                {row.supportsInvoice && (
                                  <span className="inline-flex shrink-0 items-center rounded bg-teal-50 px-1 py-[2px] text-[10.5px] font-medium leading-none text-teal-700 ring-1 ring-teal-200/70 dark:bg-teal-950/60 dark:text-teal-300">
                                    可开票
                                  </span>
                                )}
                                {badRep && (
                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(siteId, "verif")}
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1.5 py-[2px] text-[10.5px] font-bold leading-none text-rose-700 ring-1 ring-rose-300/85 dark:bg-rose-950/60 dark:text-rose-300"
                                  >
                                    <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                    <span>
                                      {badRep.verdict === "fake"
                                        ? "疑似套壳"
                                        : badRep.verdict === "downgraded"
                                          ? "疑似降智"
                                          : "验真未过"}
                                    </span>
                                  </button>
                                )}
                                {isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken) && (
                                  <span className="inline-flex shrink-0 items-center rounded bg-amber-100/90 px-1.5 py-[2px] text-[10.5px] font-semibold leading-none text-amber-800 ring-1 ring-amber-300/70 dark:bg-amber-950/60 dark:text-amber-300">
                                    ★ 我在用
                                  </span>
                                )}
                                <TrialBadgeChip row={row} />
                              </div>

                              <div className="mt-1 flex items-center gap-1.5 text-[11px] leading-tight text-slate-500 dark:text-slate-400">
                                <span className="min-w-0 flex-1 truncate font-mono">{displayDomain}</span>
                                {mirrorCount > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(siteId, "mirrors")}
                                    className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 text-[10.5px] transition-colors ${
                                      expandFocus === "mirrors"
                                        ? "bg-blue-600 text-white"
                                        : "text-blue-600 underline decoration-dotted dark:text-blue-400"
                                    }`}
                                  >
                                    <GitBranch className="h-2.5 w-2.5" />
                                    <span>{mirrorCount}域{expandFocus === "mirrors" ? "▴" : "▾"}</span>
                                  </button>
                                )}
                              </div>
                              <div className="mt-1 flex min-w-0 items-center gap-1 text-[11px] leading-tight">
                                <span
                                  className={`inline-flex shrink-0 items-center rounded px-1 py-px text-[10px] font-medium whitespace-nowrap ${
                                    needsGroupSwitch
                                      ? "border border-amber-200/80 bg-amber-50/80 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300"
                                      : "border border-slate-200/80 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400"
                                  }`}
                                >
                                  {needsGroupSwitch ? "需切组" : "分组"}
                                </span>
                                <span className="min-w-0 truncate font-mono text-slate-500 dark:text-slate-400">
                                  {cleanGroup || "default"}
                                </span>
                                {groupRatio != null && Number.isFinite(groupRatio) && (
                                  <span className="shrink-0 font-mono text-[10.5px] text-slate-400 tnum dark:text-slate-500">
                                    ×{Number(groupRatio.toFixed(2))}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Middle Layer: Unified Price Anchor + Rate/Threshold + Availability + 7-Gate (clean hairline separation, zero nested box) */}
                            <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3 tnum dark:border-slate-800/80">
                              <div className="grid grid-cols-[1.35fr_1fr] items-start gap-3">
                                <RowPriceCell
                                  row={row}
                                  truth={truth}
                                  expanded={expandFocus === "overview"}
                                  onToggleDetail={() => toggleExpand(siteId, "overview")}
                                  sortField={sort}
                                />
                                <div className="min-w-0 border-l border-slate-100 pl-3 dark:border-slate-800/80">
                                  <RateCell row={row} truth={truth} />
                                </div>
                              </div>

                              {/* Line 2: Availability & Speed + Authenticity Shield + 7-Gate */}
                              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800/80">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setInspectRow(row)}
                                    className="inline-flex items-center gap-1.5 text-left text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
                                    title="点击查看 30 天可达心跳与 7 维靠谱度拆解"
                                  >
                                    <span className={`h-2 w-2 shrink-0 rounded-full ${uptimeDotCls}`} />
                                    <span className="font-semibold">
                                      {uptimePct != null ? `可达 ${uptimePct}%` : "可达待采样"}
                                      {row.uptimeSamples ? `(${row.uptimeSamples}次)` : ""}
                                    </span>
                                    {speedLabel && (
                                      <span className="text-slate-500 dark:text-slate-400">· {speedLabel}</span>
                                    )}
                                  </button>
                                  <AuthenticityShieldPill
                                    state={resolveAuthenticityShield({
                                      verifLevel: row.verifLevel,
                                      modelVerifLevel: row.modelVerif?.level,
                                      modelVerdict: row.modelVerif?.verdict,
                                      hasModelProbedTtft: truth.hasModelProbedTtft,
                                      verifReports: row.verifReports,
                                      modelSlug: row.quote.modelSlug || data?.model.slug || model,
                                    })}
                                    open={expandFocus === "verif"}
                                    onClick={() => toggleExpand(siteId, "verif")}
                                    compact
                                  />
                                  {(() => {
                                    const pCodes = formatProtocolCodes(row.quote.protocols, row.hasAnthropic);
                                    if (pCodes.length === 0 && row.cacheCoverage == null) return null;
                                    return (
                                      <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                                        {pCodes.length > 0 && (
                                          <span className="font-mono text-slate-500 dark:text-slate-400">
                                            {pCodes.slice(0, 4).join("·")}
                                          </span>
                                        )}
                                        {row.cacheCoverage != null && <span>覆盖{Math.round(row.cacheCoverage)}%</span>}
                                      </span>
                                    );
                                  })()}
                                </div>

                                {row.passport && (
                                  <div className="flex items-center gap-1.5">
                                    {(() => {
                                      const we = getWindowEntrySummary(row.passport);
                                      if (!we) return null;
                                      return (
                                        <span className="inline-flex items-center gap-1 text-[10px]" title={we.tip}>
                                          <span className={we.winCls}>{we.winText}</span>
                                          {we.entryText && (
                                            <span className={we.entryCls}>· {we.entryText}</span>
                                          )}
                                        </span>
                                      );
                                    })()}
                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(siteId, "passport")}
                                      aria-expanded={expandFocus === "passport"}
                                      className={`rounded px-1 font-medium underline decoration-dotted underline-offset-2 ${
                                        expandFocus === "passport"
                                          ? "bg-blue-600 text-white no-underline"
                                          : "text-slate-600 hover:text-blue-600 dark:text-slate-300"
                                      }`}
                                    >
                                      体检{row.passport.passCount}/7
                                    </button>
                                  </div>
                                )}
                              </div>

                              {/* Optional Risk / Channel Tags / Non-standard Model Alias */}
                              {(isFlaggedRow || showChannelTags || (showAlias && row.quote.rawModelName)) && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                  {isFlaggedRow && (
                                    <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                                      ⚠ 被标记异常，疑似套壳 / 降智
                                    </span>
                                  )}
                                  {showChannelTags && (
                                    <ChannelTagBadges
                                      tags={row.channelTags}
                                      max={2}
                                      compact
                                      neutral
                                      activeTags={includeChannels}
                                      onTagClick={handleQuickChannelClick}
                                    />
                                  )}
                                  {showAlias && row.quote.rawModelName && (
                                    <RawModelCopyChip
                                      rawModelName={row.quote.rawModelName}
                                      mismatch={row.quote.rawModelAliasMismatch}
                                      maxWidthCls="max-w-[200px]"
                                    />
                                  )}
                                </div>
                              )}
                            </div>

                            {showHiddenCosts && <HiddenCostCardStrip row={row} />}

                            {/* Bottom Row: All 6 direct actions preserved cleanly without hiding */}
                            {(() => {
                              const isSaved = isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken);
                              const activeModelSlug = data?.model.slug || model;
                              return (
                                <div className="rp-no-print mt-3 grid grid-cols-[1.15fr_1fr_1fr] gap-1.5 border-t border-slate-100 pt-3 dark:border-slate-800/80">
                                  <SmartGateActionButton
                                    passport={row.passport}
                                    domain={displayDomain}
                                    siteToken={row.siteToken}
                                    name={row.name}
                                    compact
                                    className="min-h-[36px] w-full justify-center px-2 text-[11.5px]"
                                    onOpenPreview={() =>
                                      appStore.openMiniBrowser(
                                        siteId,
                                        row.name,
                                        row.siteToken,
                                        false,
                                        buildRowQuoteContext(row, activeModelSlug, data?.model.displayName),
                                      )
                                    }
                                    onOpenCompanion={() =>
                                      appStore.openMiniBrowser(
                                        siteId,
                                        row.name,
                                        row.siteToken,
                                        false,
                                        buildRowQuoteContext(row, activeModelSlug, data?.model.displayName),
                                      )
                                    }
                                    onOpenOutbound={() => void handleRowOutbound(row)}
                                  />
                                  <Link
                                    href={buildMarketSetupHref(row, activeModelSlug, toolIntent)}
                                    className="inline-flex min-h-[36px] w-full box-border items-center justify-center gap-1 whitespace-nowrap rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 text-[11.5px] font-medium text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800/80 dark:bg-emerald-950/55 dark:text-emerald-300"
                                    title="带入该站与精确调用名，10 秒复制客户端配置"
                                  >
                                    <Wrench className="h-3 w-3 shrink-0" />
                                    <span>配置</span>
                                  </Link>
                                  <Link
                                    href={buildMarketPlaygroundHref(row, activeModelSlug)}
                                    className="inline-flex min-h-[36px] w-full box-border items-center justify-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                  >
                                    <FlaskConical className="h-3 w-3 shrink-0" />
                                    <span>实测</span>
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      appStore.openKeyTester(
                                        siteId,
                                        row.name,
                                        isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                        {
                                          model: activeModelSlug,
                                          rawModel: row.quote.rawModelName || undefined,
                                          group: row.quote.groupName || undefined,
                                          protocol:
                                            activeModelSlug.toLowerCase().includes("claude") && row.hasAnthropic
                                              ? "anthropic"
                                              : "openai",
                                        },
                                      )
                                    }
                                    className="inline-flex min-h-[36px] w-full box-border items-center justify-center whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11.5px] font-medium text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  >
                                    测Key
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      appStore.saveQuickSiteToVault({
                                        domain: siteId,
                                        name: row.name,
                                        siteToken: row.siteToken,
                                        baseUrl: isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                        model: activeModelSlug,
                                        group: row.quote.groupName || undefined,
                                      })
                                    }
                                    className={`inline-flex min-h-[36px] w-full box-border items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                                      isSaved
                                        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                                        : "border-slate-200/90 bg-white text-slate-600 hover:border-amber-300 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                    }`}
                                  >
                                    <Star className={`h-3 w-3 shrink-0 ${isSaved ? "fill-amber-500 text-amber-500" : ""}`} />
                                    <span>{isSaved ? "已存" : "存"}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => toggleRowCompare(row)}
                                    className={`inline-flex min-h-[36px] w-full box-border items-center justify-center whitespace-nowrap rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                                      isCmp
                                        ? "border-blue-500 bg-blue-600 text-white"
                                        : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                    }`}
                                  >
                                    {isCmp ? "✓对比" : "+对比"}
                                  </button>
                                </div>
                              );
                            })()}

                            {/* Expanded L2 Disclosure Panel + Zero-Open Dossier on Mobile */}
                            {isExpanded && (
                              <div className="mt-2.5 space-y-2 rounded-xl border border-blue-200/80 bg-slate-50/85 p-2.5 dark:border-blue-900/60 dark:bg-slate-900/65">
                                {expandFocus === "verif" ? (
                                  <VerifReportCard
                                    row={row}
                                    siteId={siteId}
                                    activeModelSlug={data.model.slug || model}
                                    modelDisplayName={data.model.displayName}
                                    truth={truth}
                                    onClose={() => setExpandedRow(null)}
                                    onSwitchToOverview={() => toggleExpand(siteId, "overview")}
                                  />
                                ) : expandFocus === "passport" && row.passport ? (
                                  <SevenGateDetailCard passport={row.passport} />
                                ) : (
                                  <>
                                    {(row.dossier ||
                                      (row.modelGroups && row.modelGroups.length > 0) ||
                                      (row.channelTags && row.channelTags.length > 0)) && (
                                      <StationZeroOpenDossier
                                        dossier={row.dossier}
                                        modelGroups={row.modelGroups}
                                        channelTags={row.channelTags}
                                        siteId={row.siteToken || row.domain}
                                        mode="expanded-panel"
                                        onTagClick={handleQuickChannelClick}
                                        onOpenShots={() =>
                                          appStore.openMiniBrowser(row.siteToken || row.domain, row.name, row.siteToken)
                                        }
                                      />
                                    )}
                                    <PriceDisclosurePanel
                                      domain={displayDomain}
                                      siteToken={row.siteToken}
                                      stationName={row.name}
                                      modelSlug={data.model.slug}
                                      modelDisplayName={data.model.displayName}
                                      activeGroupName={row.quote.groupName}
                                      highlightMirrors={expandFocus === "mirrors"}
                                      passport={row.passport}
                                      truth={truth}
                                      onClose={() => setExpandedRow(null)}
                                    />
                                  </>
                                )}
                              </div>
                            )}
                          </article>

                          {/* Native Inline Sponsor Banner after Row #5 */}
                          {idx === 4 && inlineSponsor && (
                            <div className="rp-no-print rounded-2xl border border-amber-200/80 bg-white p-2.5 shadow-[0_2px_6px_rgba(15,23,42,0.03)] dark:border-amber-900/50 dark:bg-slate-900">
                              <InlineSponsorBanner slot={inlineSponsor} />
                            </div>
                          )}
                        </Fragment>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* 4-Column Compact Multi-Station Card Grid View */
            <div
              className={`p-2.5 sm:p-3.5 transition-opacity duration-150 ${
                isFetching && !isLoading ? "opacity-55" : ""
              }`}
            >
              {isLoading ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 animate-pulse">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-44 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900"
                    />
                  ))}
                </div>
              ) : isError ? (
                isAuthRequired ? (
                  <div className="space-y-3 py-3">
                    <AuthGateWall
                      compact
                      title={page > 5 ? "免费登录后继续翻看第 6 页及全库明细" : "登录后解锁更多全库明细"}
                      subtitle="前 5 页（最多 100 家站点）已对所有访客免费开放场景切换、搜索与排序；为防止批量拖库，翻看第 6 页起需免费登录账号。"
                    />
                    {page > 1 && (
                      <div className="text-center">
                        <button
                          type="button"
                          onClick={resetPage}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页继续免费浏览
                        </button>
                      </div>
                    )}
                  </div>
                ) : isPaginationLimit ? (
                  <div className="py-3">
                    <PaginationLimitCard onResetPage={resetPage} />
                  </div>
                ) : (
                  <div className="py-10 text-center text-sm text-rose-600">
                    加载失败：{error instanceof Error ? error.message : "未知错误"}
                  </div>
                )
              ) : data?.rows.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">
                  <div>当前场景或筛选条件下暂无站点，可放宽条件或切换场景查看全量分布。</div>
                  <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                    {tier !== "all" && (
                      <button
                        type="button"
                        onClick={() => selectCurationTier("all")}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                      >
                        切回「全部公开报价」
                      </button>
                    )}
                    {(activeAdvancedCount > 0 || activeVetoCount > 0 || activeChannelFilterCount > 0) && (
                      <button
                        type="button"
                        onClick={resetAllFilters}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> 一键重置筛选
                      </button>
                    )}
                    {scenePreset !== "all" && (
                      <button
                        type="button"
                        onClick={() => selectScenePreset("all")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        查看「{getSceneDisplayLabel("all")}」
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {data?.rows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const truth = readRowTruth(row);
                    const isExpanded = expandedRow?.domain === siteId;
                    const expandFocus = isExpanded ? expandedRow?.focus : undefined;
                    const mirrorCount = row.mirrorCount ?? 1;
                    const rowZone = row.quote.priceZone;
                    const isExtremeLowRisk = rowZone === "extreme-low-risk";
                    const isZoneMatch = highlightZone != null && rowZone === highlightZone;
                    const showAlias = isNonStandardAlias(row.quote, data?.model);
                    const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";
                    const cleanGroup = row.quote.groupName?.trim() || "";
                    const groupRatio = row.quote.groupRatio;
                    const partnerTier = resolvePartnerTier(row);
                    const rating = getUnifiedRating(row.score, row.verifLevel, row.grade);
                    const isVerifiedTier =
                      row.curationTier === "tier1_verified" ||
                      row.verifLevel === "L2+" ||
                      row.verifLevel === "L4+";
                    const cardSurfaceCls = getStationCardSurfaceClass({
                      isExpanded,
                      isZoneMatch,
                      isWarnOrFlagged: isFlaggedRow || rating.tone === "warn",
                      isExtremeLowRisk,
                      partnerTier,
                      isFree: isRowFreeQuote(row),
                      isVerifiedTier,
                    });

                    return (
                      <Fragment key={siteId}>
                        <div
                          className={`flex flex-col justify-between rounded-2xl border p-3.5 transition-all ${cardSurfaceCls}`}
                        >
                          <div>
                            {/* Card Header: Rank + Compact StationIdentity */}
                            <div className="flex items-start gap-1.5">
                              <span
                                className={`mt-1 w-5 shrink-0 text-center text-[11px] font-semibold tnum ${
                                  rankNum <= 3
                                    ? "text-blue-600 dark:text-blue-400"
                                    : "text-slate-400 dark:text-slate-500"
                                }`}
                              >
                                #{rankNum}
                              </span>
                              <div className="min-w-0 flex-1">
                                <StationIdentity
                                  domain={displayDomain}
                                  siteToken={row.siteToken}
                                  name={row.name}
                                  grade={row.grade}
                                  score={row.score}
                                  verifLevel={row.verifLevel}
                                  groupCount={row.groupCount}
                                  hasCaveatGroups={row.hasCaveatGroups}
                                  hasFree={isRowFreeQuote(row)}
                                  partnerTier={partnerTier}
                                  isSelfOperated={row.isSelfOperated}
                                  isAffiliatePartner={row.isAffiliatePartner}
                                  supportsInvoice={row.supportsInvoice}
                                  compact
                                />
                              </div>
                            </div>

                            {cleanGroup && (
                              <div className="mt-1 truncate pl-[26px] text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
                                {cleanGroup} ×{groupRatio != null ? Number(groupRatio.toFixed(2)) : "—"}
                                {row.quote.defaultGroupAvailable === false && (
                                  <span className="text-slate-400 dark:text-slate-500"> · 需切组</span>
                                )}
                              </div>
                            )}

                            {!isFlaggedRow && row.channelTags && row.channelTags.length > 0 && (
                              <div className="mt-1.5">
                                <ChannelTagBadges
                                  tags={row.channelTags}
                                  max={2}
                                  compact
                                  neutral
                                  activeTags={includeChannels}
                                  onTagClick={handleQuickChannelClick}
                                />
                              </div>
                            )}

                            {/* 本模型实付 + 汇率·门槛 */}
                            <div className="mt-2.5 grid grid-cols-2 gap-2 rounded-lg bg-slate-50/85 px-2.5 py-2 dark:bg-slate-950/60">
                              <RowPriceCell row={row} truth={truth} sortField={sort} />
                              <RateCell row={row} truth={truth} />
                            </div>

                            {/* 可用性 + 信任·售后 */}
                            <div className="mt-2 grid grid-cols-2 gap-2">
                              <StabilityMeter
                                uptime30d={row.uptime30d}
                                medianMs={row.medianMs}
                                hbStrip={row.hbStrip}
                                verifLevel={row.verifLevel}
                                verifTps={row.verifTps}
                                verifTtftMs={row.verifTtftMs}
                                onClick={() => setInspectRow(row)}
                                scope="model"
                                modelVerifLevel={row.modelVerif?.level}
                                modelVerdict={row.modelVerif?.verdict}
                                modelSlug={row.quote.modelSlug || data?.model.slug || model}
                                verifReports={row.verifReports}
                                verifOpen={expandFocus === "verif"}
                                onOpenVerifReport={() => toggleExpand(siteId, "verif")}
                                defaultGroupAvailable={row.quote.defaultGroupAvailable}
                                hasStatusPage={Boolean(
                                  row.passport?.hasStatusPage || row.passport?.statusPageUrl || row.dossier?.statusPageUrl,
                                )}
                                statusPageUrl={row.passport?.statusPageUrl ?? row.dossier?.statusPageUrl ?? null}
                                hasModelTagged={Boolean(cleanGroup || (row.channelTags && row.channelTags.length > 0))}
                                truth={truth}
                              />
                              <TrustScaleCell
                                row={row}
                                gatesOpen={expandFocus === "passport"}
                                onToggleGates={() => toggleExpand(siteId, "passport")}
                              />
                            </div>

                            {(showAlias || isFlaggedRow || row.trialBadge) && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                {showAlias && row.quote.rawModelName && (
                                  <RawModelCopyChip
                                    rawModelName={row.quote.rawModelName}
                                    mismatch={row.quote.rawModelAliasMismatch}
                                    maxWidthCls="max-w-[180px]"
                                  />
                                )}
                                {isFlaggedRow && (
                                  <span className="text-[11px] font-medium leading-tight text-rose-600 dark:text-rose-400">
                                    ⚠ 被标记异常，疑似套壳 / 降智
                                  </span>
                                )}
                                <TrialBadgeChip row={row} showUnknown />
                              </div>
                            )}

                            {showHiddenCosts && <HiddenCostCardStrip row={row} />}
                          </div>

                          {/* Card Footer Actions */}
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => toggleExpand(siteId, "overview")}
                                className={`rounded px-1.5 py-1 text-[11px] font-medium transition-colors ${
                                  isExpanded
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-100 text-slate-600 hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300"
                                }`}
                              >
                                {isExpanded ? "收起 ▴" : "明细 ▾"}
                              </button>
                              {mirrorCount > 1 && (
                                <button
                                  type="button"
                                  onClick={() => toggleExpand(siteId, "mirrors")}
                                  className="rounded bg-indigo-50 px-1.5 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                                >
                                  {mirrorCount}域
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-1">
                              <SmartGateActionButton
                                passport={row.passport}
                                domain={displayDomain}
                                siteToken={row.siteToken}
                                name={row.name}
                                compact
                                onOpenPreview={() =>
                                  appStore.openMiniBrowser(
                                    siteId,
                                    row.name,
                                    row.siteToken,
                                    false,
                                    buildRowQuoteContext(row, data?.model.slug || model, data?.model.displayName),
                                  )
                                }
                                onOpenCompanion={() =>
                                  appStore.openMiniBrowser(
                                    siteId,
                                    row.name,
                                    row.siteToken,
                                    false,
                                    buildRowQuoteContext(row, data?.model.slug || model, data?.model.displayName),
                                  )
                                }
                                onOpenOutbound={() => void handleRowOutbound(row)}
                              />
                              <Link
                                href={buildMarketSetupHref(row, data?.model.slug || model, toolIntent)}
                                className="inline-flex items-center gap-0.5 rounded border border-emerald-200 bg-emerald-50/75 px-1.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                                title="带入该站精确调用名，10 秒复制客户端配置"
                              >
                                <Wrench className="h-2.5 w-2.5" /> 配客户端
                              </Link>
                              <Link
                                href={buildMarketPlaygroundHref(row, data?.model.slug || model)}
                                className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                title="在 L1 免费沙盒中横向实测该模型"
                              >
                                <FlaskConical className="h-2.5 w-2.5" /> 实测
                              </Link>
                              <button
                                type="button"
                                onClick={() => toggleRowCompare(row)}
                                className={`rounded border px-1.5 py-1 text-[11px] font-medium ${
                                  isCmp
                                    ? "border-blue-500 bg-blue-600 text-white"
                                    : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {isCmp ? "✓已对比" : "+对比"}
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Full-width L2 Disclosure Panel + Zero-Open Dossier inside Card Grid */}
                        {isExpanded && data && (
                          <div className="col-span-full space-y-2 rounded-xl border border-blue-200/80 bg-slate-50/85 p-2.5 dark:border-blue-900/60 dark:bg-slate-900/65">
                            {expandFocus === "verif" ? (
                              <VerifReportCard
                                row={row}
                                siteId={siteId}
                                activeModelSlug={data.model.slug || model}
                                modelDisplayName={data.model.displayName}
                                truth={truth}
                                onClose={() => setExpandedRow(null)}
                                onSwitchToOverview={() => toggleExpand(siteId, "overview")}
                              />
                            ) : expandFocus === "passport" && row.passport ? (
                              <SevenGateDetailCard passport={row.passport} />
                            ) : (
                              <>
                                {(row.dossier ||
                                  (row.modelGroups && row.modelGroups.length > 0) ||
                                  (row.channelTags && row.channelTags.length > 0)) && (
                                  <StationZeroOpenDossier
                                    dossier={row.dossier}
                                    modelGroups={row.modelGroups}
                                    channelTags={row.channelTags}
                                    siteId={row.siteToken || row.domain}
                                    mode="expanded-panel"
                                    onTagClick={handleQuickChannelClick}
                                    onOpenShots={() =>
                                      appStore.openMiniBrowser(row.siteToken || row.domain, row.name, row.siteToken)
                                    }
                                  />
                                )}
                                <PriceDisclosurePanel
                                  domain={displayDomain}
                                  siteToken={row.siteToken}
                                  stationName={row.name}
                                  modelSlug={data.model.slug}
                                  modelDisplayName={data.model.displayName}
                                  activeGroupName={row.quote.groupName}
                                  highlightMirrors={expandFocus === "mirrors"}
                                  passport={row.passport}
                                  truth={truth}
                                  onClose={() => setExpandedRow(null)}
                                />
                              </>
                            )}
                          </div>
                        )}

                        {/* Native Inline Sponsor Row after Row #1 (4th card) */}
                        {idx === 3 && inlineSponsor && (
                          <div className="col-span-full">
                            <InlineSponsorBanner slot={inlineSponsor} />
                          </div>
                        )}
                      </Fragment>
                    );
                  })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Clean Server-Side Pagination Footer OR Strict Auth Gate Wall */}
        <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:mt-0 md:rounded-none md:border-0">
        {data && isAnonPreview ? (
          <div className="border-t border-slate-100 p-4 dark:border-slate-800">
            <AuthGateWall
              compact
              previewCount={data.rows.length}
              totalAvailable={data.authGate?.totalAvailable ?? data.pagination.total}
            />
          </div>
        ) : (
          data && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800">
              <span className="tnum">
                第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共{" "}
                {data.pagination.total.toLocaleString()} 家站点
                {!authToken && data.pagination.totalPages > 5 && (
                  <span className="ml-1.5 text-slate-400">（未登录自由浏览前 5 页）</span>
                )}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => {
                    setPage((p) => Math.max(1, p - 1));
                    setExpandedRow(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> 上一页
                </button>
                <button
                  type="button"
                  disabled={page >= data.pagination.totalPages}
                  onClick={() => {
                    setPage((p) => Math.min(data.pagination.totalPages, p + 1));
                    setExpandedRow(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                >
                  下一页 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )
        )}

        {/* Quiet Enterprise Compliance & Cooperation Footer Row (replaces top-of-table green block) */}
        <EnterpriseComplianceRow priceShield={data?.priceShield} contextLabel={`market:${model}`} />

        {/* Independence Footer Note */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              所有实测数据（含延迟、并发与起充门槛）对未注册用户永久免费开放 · 本榜单由独立数据规则自动生成，与自营 API 营收无 KPI 关联
            </span>
          </div>
          <Link
            href="/governance"
            className="shrink-0 whitespace-nowrap font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            查看 /governance 公开准则 →
          </Link>
        </div>
        </div>
      </div>
      </div>

      {/* Progressive-Disclosure Stability, Availability Evidence & Score Popover Modal */}
      {inspectRow && inspectRating && (() => {
        const inspectTruth = readRowTruth(inspectRow);
        const stripStr = (inspectRow.hbStrip || "............").slice(-12).padStart(12, ".");
        const hbSegColor: Record<string, string> = {
          o: "bg-emerald-500",
          l: "bg-emerald-400",
          s: "bg-amber-500",
          x: "bg-rose-500",
          e: "bg-rose-400",
        };
        const httpMs = inspectRow.medianMs != null && inspectRow.medianMs > 0 ? inspectRow.medianMs : null;
        const extMs =
          inspectTruth.externalStationLatencyMs != null && inspectTruth.externalStationLatencyMs > 0
            ? inspectTruth.externalStationLatencyMs
            : null;
        const latencyDiverged =
          httpMs != null && extMs != null && Math.max(httpMs, extMs) / Math.min(httpMs, extMs) >= 2;
        const statusUrl = inspectRow.passport?.statusPageUrl ?? inspectRow.dossier?.statusPageUrl ?? null;
        const hasStatus = Boolean(inspectRow.passport?.hasStatusPage || statusUrl);
        const inspectProtos = getNormalizedProtocols(inspectRow.quote.protocols).map((p) => p.label);
        const inspectPays = Array.from(
          new Set(
            (inspectRow.dossier?.payMethods ?? inspectRow.passport?.payMethods ?? [])
              .map(fmtPayMethodShort)
              .filter(Boolean),
          ),
        );
        const inspectMinTopup = inspectRow.dossier?.minTopupCny ?? inspectRow.minTopupCny ?? null;
        const isStationL2p = inspectRow.verifLevel === "L2+" || inspectRow.verifLevel === "L4+";

        return (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4 backdrop-blur-xs"
            onClick={() => setInspectRow(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${inspectRow.name} 可用性证据与靠谱度拆解`}
              className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold">{inspectRow.name} · 可用性证据与靠谱度拆解</h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {inspectRating.tone === "warn"
                      ? `${inspectRating.label} · 算法综合分 ${inspectRow.score.toFixed(1)} / 100（非用户评价）`
                      : `${inspectRating.badgeText} · ${inspectRating.label} · 算法综合分 ${inspectRow.score.toFixed(1)} / 100（非用户评价）`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectRow(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="关闭弹窗"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Section 1: Model vs Station Evidence Ledger */}
              <div className="mt-3.5 space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">证据分层状态</span>
                  {inspectTruth.hasModelProbedTtft && inspectTruth.modelProbedTtftMs ? (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      本模型已实测 · 首字 {(inspectTruth.modelProbedTtftMs / 1000).toFixed(1)}s
                      {inspectTruth.modelProbedTps ? ` · ${Math.round(inspectTruth.modelProbedTps)} t/s` : ""}
                    </span>
                  ) : inspectRow.modelVerif?.level === "model_verified" ? (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      本模型已验真（暂无首字耗时）
                    </span>
                  ) : (
                    <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      本模型未单测（以下为站级参考证据）
                    </span>
                  )}
                </div>

                {/* Heartbeat 12-bar strip & 30d reachability */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">30 天网站可达</span>
                    <span className="font-semibold tnum text-slate-900 dark:text-slate-100">
                      {inspectRow.uptime30d != null ? `${Math.round(inspectRow.uptime30d)}%` : "未知"}
                      {inspectTruth.uptimeSamples != null ? `（近 ${inspectTruth.uptimeSamples} 次）` : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-1" title="绿=正常、黄=偏慢、红=超时异常、灰=无记录">
                    {stripStr.split("").map((ch, idx) => (
                      <span
                        key={idx}
                        className={`h-3.5 w-1.5 rounded-full ${hbSegColor[ch] || "bg-slate-200 dark:bg-slate-700"}`}
                      />
                    ))}
                  </div>
                </div>

                {/* Multi-source latency comparison */}
                <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                  <div className="rounded-lg border border-slate-200/70 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-slate-400">站级抓价接口耗时（非模型出字）</div>
                    <div className="mt-0.5 font-semibold tnum text-slate-800 dark:text-slate-100">
                      {httpMs != null ? `${(httpMs / 1000).toFixed(2)}s (${Math.round(httpMs)}ms)` : "暂无记录"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/70 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center justify-between gap-1 text-slate-400">
                      <span>外部站级探测{inspectTruth.externalProbeSource ? `·${inspectTruth.externalProbeSource}` : ""}</span>
                      {latencyDiverged && (
                        <span className="rounded bg-amber-50 px-1 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                          数据源分歧
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 font-semibold tnum text-slate-800 dark:text-slate-100">
                      {extMs != null ? `${(extMs / 1000).toFixed(2)}s (${Math.round(extMs)}ms)` : "暂无外探数据"}
                    </div>
                  </div>
                </div>

                {/* Station-level verification & compatibility facts */}
                <div className="space-y-1 pt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  <div>
                    <span className="text-slate-400">站级验证：</span>
                    {isStationL2p
                      ? `${inspectRow.verifLevel} 站级真实对话通过（未必覆盖当前模型${
                          inspectRow.verifTtftMs ? `，站级历史首字 ${(inspectRow.verifTtftMs / 1000).toFixed(1)}s` : ""
                        }）`
                      : inspectRow.verifLevel === "L2!" || inspectRow.isFlagged
                        ? `⚠ 异常预警${inspectRow.curationReasons?.[0] ? `：${inspectRow.curationReasons[0]}` : "（疑似降智或套壳）"}`
                        : "仅公开接口巡检（L0）"}
                  </div>
                  <div>
                    <span className="text-slate-400">分组与协议：</span>
                    {inspectRow.quote.groupName || "default"}（
                    {inspectRow.quote.defaultGroupAvailable === true
                      ? "默认组直连"
                      : inspectRow.quote.defaultGroupAvailable === false
                        ? "需切指定组，点「配置」自动带入"
                        : "分组直连未知"}
                    ）
                    {inspectProtos.length > 0 ? ` · 协议：${inspectProtos.join(" / ")}` : ""}
                  </div>
                  {(inspectMinTopup != null || inspectPays.length > 0 || hasStatus) && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {inspectMinTopup != null && <span>起充 ¥{formatMinTopupShort(inspectMinTopup)}</span>}
                      {inspectPays.length > 0 && <span>支付：{inspectPays.join(" / ")}</span>}
                      {statusUrl ? (
                        <a
                          href={statusUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                        >
                          查看独立状态页 ↗
                        </a>
                      ) : hasStatus ? (
                        <span className="font-medium text-blue-600 dark:text-blue-400">
                          独立状态页：已验证（进入站点档案可查详情）
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>

              {/* Section 2: 7-Dimension Algorithmic Breakdown */}
              <div className="mt-4 space-y-2">
                {DIM_LABELS.map((lbl, i) => {
                  const v = inspectRow.dims[i] ?? 50;
                  return (
                    <div key={lbl} className="flex items-center gap-3 text-xs tnum">
                      <span className="w-16 shrink-0 text-slate-600 dark:text-slate-300">{lbl}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className={`h-full rounded-full ${
                            v >= 85 ? "bg-emerald-500" : v >= 60 ? "bg-blue-500" : "bg-amber-500"
                          }`}
                          style={{ width: `${Math.max(4, Math.min(100, v))}%` }}
                        />
                      </div>
                      <span className="w-8 text-right font-bold">{v}</span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
                <Link
                  href={buildMarketPlaygroundHref(inspectRow, data?.model.slug || model)}
                  onClick={() => setInspectRow(null)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <FlaskConical className="h-3.5 w-3.5" /> 去 L1 沙盒 30 秒补测本模型
                </Link>
                <Link
                  href={(() => {
                    const qs = new URLSearchParams();
                    const mSlug = inspectRow.quote.modelSlug || data?.model.slug || model;
                    if (mSlug) qs.set("model", mSlug);
                    if (inspectRow.quote.groupName?.trim()) qs.set("group", inspectRow.quote.groupName.trim());
                    const suffix = qs.toString() ? `?${qs.toString()}` : "";
                    return (
                      (inspectRow.siteToken
                        ? `/s/${encodeURIComponent(inspectRow.siteToken)}`
                        : `/site/${encodeURIComponent(inspectRow.domain)}`) + suffix
                    );
                  })()}
                  onClick={() => setInspectRow(null)}
                  className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-700"
                >
                  查看完整站点档案 →
                </Link>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
