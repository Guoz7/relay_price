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
  Layers,
  LayoutGrid,
  List,
  MessageCircle,
  Printer,
  RotateCcw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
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
import { getScenePreset, parseSceneId, SCENE_PRESETS, type SceneId } from "../lib/scenePresets";
import { appStore, useAppStore } from "../lib/store";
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
import { PriceDisclosurePanel } from "../components/PriceDisclosurePanel";
import { SevenGateDetailCard, SmartGateActionButton } from "../components/SevenGateStrip";
import { StabilityMeter } from "../components/StabilityMeter";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";
import { StationZeroOpenDossier } from "../components/StationZeroOpenDossier";
import {
  PARTNER_TIER_ZERO_WEIGHT_NOTE,
  partnerTierAccentCellClass,
  partnerTierCardClass,
  partnerTierRowClass,
  resolvePartnerTier,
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
}: {
  row: MarketRow;
  truth: RowTruth;
  expanded?: boolean;
  onToggleDetail?: () => void;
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

  return (
    <div className="min-w-0 tnum" title={tip || undefined}>
      <div className={`truncate whitespace-nowrap text-[13px] font-semibold leading-[18px] ${mainCls}`}>{main}</div>
      <div className="mt-0.5 truncate whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
        {passport ? sourceLabel : "未核验"}
        {when && !guarded ? `·${when}` : ""}
        {truth.rateExpired && <span className="text-amber-600 dark:text-amber-400">·过期</span>}
      </div>
      {entryBits.length > 0 && (
        <div className="mt-0.5 truncate whitespace-nowrap text-[10.5px] leading-[14px] text-slate-500 dark:text-slate-400">
          {entryBits.slice(0, 2).map((bit, i) => (
            <span key={bit.text} className={bit.cls}>
              {i > 0 ? "·" : ""}
              {bit.text}
            </span>
          ))}
        </div>
      )}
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

/** Column 5 · 信任·售后: station age and traffic on top; 7-gate checkup, after-sales channel and catalogue size below. */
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
  const protocols = getNormalizedProtocols(row.quote.protocols).map((p) => p.label);
  const support = supportLabel(row);
  const isNoSupport = (row.dossier?.supportGrade ?? row.passport?.supportGrade) === "NONE";
  const mainTip = [
    row.trafficRank ? `全球访问热度 ${fmtRank(row.trafficRank)}` : "未进入全球百万流量榜",
    `域名资历：${fmtAgeShort(row.domainAgeDays)}`,
    row.reviewCount > 0 && row.reviewAvg != null ? `社区口碑 ★${row.reviewAvg}（${row.reviewCount} 条评价）` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="min-w-0 tnum">
      <div className="truncate whitespace-nowrap text-[13px] font-semibold leading-[18px] text-slate-900 dark:text-slate-100" title={mainTip}>
        <span className={isNewSite ? "text-amber-600 dark:text-amber-400" : undefined}>{ageTxt}</span>
        <span className="font-normal text-slate-500 dark:text-slate-400">·{trafficTxt}</span>
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-0.5 whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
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
            className={`min-w-0 truncate ${isNoSupport ? "font-medium text-rose-600 dark:text-rose-400" : ""}`}
            title={isNoSupport ? "未检测到公开客服群、工单或文档，售后缺失风险较高" : `公开售后渠道：${support}`}
          >
            ·{support}
          </span>
        )}
        <span
          className="shrink-0"
          title={`全站 ${row.modelCount} 款模型 · ${row.groupCount} 个渠道分组；本模型协议：${
            protocols.length > 0 ? protocols.join(" / ") : "该站未声明"
          }`}
        >
          ·{row.modelCount}款
        </span>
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

function buildMarketSetupHref(row: MarketRow, activeModelSlug: string): string {
  const qs = new URLSearchParams();
  const slug = row.quote.modelSlug || activeModelSlug;
  qs.set("model", slug);
  if (row.quote.rawModelName) {
    qs.set("rawModel", row.quote.rawModelName);
  }
  if (row.name) {
    qs.set("name", row.name);
  }
  qs.set("mode", row.isSelfOperated ? "onekey" : "custom");
  if (row.domain && !isMaskedDomain(row.domain)) {
    qs.set("baseUrl", `https://${row.domain}`);
  }
  if (
    slug.toLowerCase().includes("claude") &&
    (row.hasAnthropic || row.quote.protocols?.some((p) => p.toLowerCase().includes("anthropic")))
  ) {
    qs.set("protocol", "anthropic");
  }
  return `/setup?${qs.toString()}`;
}

function buildMarketPlaygroundHref(row: MarketRow, activeModelSlug: string): string {
  const slug = row.quote.modelSlug || activeModelSlug;
  return `/playground?model=${encodeURIComponent(slug)}`;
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

  const ctaCls = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${theme.cta}`;

  return (
    <div
      className={`relative flex flex-wrap items-center justify-between gap-2.5 overflow-hidden rounded-lg border px-3.5 py-2 pl-4 ${theme.inlineWrap}`}
    >
      <span className={`absolute inset-y-0 left-0 w-[3px] ${theme.ribbon}`} aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
        <span
          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-semibold leading-none ${theme.badge}`}
        >
          {slot.badge || "赞助"}
        </span>
        <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
          {slot.title}
        </span>
        {slot.subtitle && (
          <span className="hidden md:inline truncate text-[12px] text-slate-500 dark:text-slate-400">
            {slot.subtitle}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {slot.promoCode && (
          <button
            type="button"
            onClick={handleCopy}
            title={`点击复制优惠码：${slot.promoCode}`}
            className="inline-flex items-center gap-1 rounded border border-dashed border-slate-300 bg-white/90 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
  const { compare, authToken, siteTokenMap, unfilteredMode } = useAppStore();
  const searchStr = useSearch();
  const [, setLocation] = useLocation();
  const urlSceneId = useMemo(
    () => parseSceneId(new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("scene")),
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

  // High-density defaults: compact table view
  const [density, setDensity] = useState<DensityMode>("compact");
  const [viewMode, setViewMode] = useState<ViewMode>("table");

  // Advanced price, channel & capability filter drawer + collapsible low-price watch
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [lane, setLane] = useState<LaneOption>("standard");
  const [kind, setKind] = useState<KindOption>("token");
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
  const [expandedRow, setExpandedRow] = useState<{ domain: string; focus?: "overview" | "mirrors" | "passport" } | null>(null);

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

  const toggleExpand = (domain: string, focus: "overview" | "mirrors" | "passport" = "overview") => {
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
    setOnlyClaudeCode(false);
    setBudget("");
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
        label: "单模型已实测",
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

  const visibleFlagships = useMemo(() => {
    const allFlagships = data?.flagships || [];
    const list = allFlagships.slice(0, 7);
    const modelLower = model.toLowerCase();
    if (list.some((m) => m.slug.toLowerCase() === modelLower)) {
      return list;
    }

    if (data?.model) {
      const dataModelInList = list.some(
        (m) => m.slug.toLowerCase() === data.model.slug.toLowerCase(),
      );
      if (data.model.slug.toLowerCase() === modelLower) {
        return [data.model, ...list];
      }
      if (!isFetching && !isError) {
        return dataModelInList ? list : [data.model, ...list];
      }
    }

    if (model) {
      const fromAll = allFlagships.find((m) => m.slug.toLowerCase() === modelLower);
      if (fromAll) return [fromAll, ...list];
      return [
        {
          slug: model,
          canonical: model,
          displayName: model,
          family: "",
          stationCount: 0,
          officialInCny: null,
          officialOutCny: null,
          officialCacheCny: null,
          medianMonthlyCny: null,
        },
        ...list,
      ];
    }
    return list;
  }, [data?.flagships, data?.model, model, isFetching, isError]);

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  const corpus = data?.corpus;
  const totalModelsCount = corpus?.totalModels ?? data?.families?.find((f) => f.id === "all")?.count ?? null;
  const isCompact = density === "compact";
  const pageSize = data?.pagination.pageSize ?? 20;
  const pageOffset = ((data?.pagination.page ?? page) - 1) * pageSize;
  const tableColSpan = showHiddenCosts ? 8 : 7;

  return (
    <div className="space-y-2">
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
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
          <h1
            className={`text-[20px] sm:text-[22px] font-semibold leading-tight text-slate-900 dark:text-white ${
              fromModelsCatalog ? "break-words" : "whitespace-nowrap"
            }`}
          >
            {fromModelsCatalog ? `${activeDisplayName} 全网实时比价` : "AI 中转站实时比价"}
          </h1>

          {corpus ? (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-tight text-slate-500 tnum dark:text-slate-400">
              <Database className="h-3 w-3 shrink-0 text-emerald-500" />
              <Link
                href="/stations?tier=gateway"
                title="查看含存活网关在内的全库收录站点"
                className="font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
              >
                {corpus.totalIndexed.toLocaleString()} 收录
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/stations"
                title="进入公开比价全站排行榜"
                className="font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
              >
                {corpus.pricedStations.toLocaleString()} 比价
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/models"
                title="进入全模型比价大厅"
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                {corpus.totalModels.toLocaleString()} 模型
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/stations?tier=verified"
                title="查看通过真实对话人工实测的站点"
                className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
              >
                {corpus.verifiedStations} 实测
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/trust?tab=flagged"
                title="查看因异常/疑似降智/失联已隔离的风险站点"
                className="inline-flex items-center gap-0.5 font-semibold text-rose-600 hover:underline dark:text-rose-400"
              >
                <ShieldAlert className="h-3 w-3" />
                <span>{corpus.flaggedStations} 隔离</span>
              </Link>
              {data?.updatedAt && (
                <span className="hidden xl:inline text-slate-400 dark:text-slate-500">
                  · {formatRelativeTime(data.updatedAt)}
                </span>
              )}
            </div>
          ) : (
            <span className="text-[12px] text-slate-400">
              按实付单价与 30 天在线率实时比价
              {data?.updatedAt ? ` · ${formatRelativeTime(data.updatedAt)}` : ""}
            </span>
          )}
        </div>

        {/* Right: Single clean primary utility CTA (task presets live in FilterDrawer) */}
        <div className="rp-no-print flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => appStore.openConfigGenerator()}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-blue-200 bg-blue-50/75 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            title="一键生成 Claude Code / Codex / Cursor / Cherry Studio 配置"
          >
            <Zap className="h-3 w-3 shrink-0" />
            <span>一键配客户端</span>
          </button>
        </div>
      </div>

      {/* Level 1: Single-Row Collapsible Spotlight + Live Rolling Marquee */}
      <div className="rp-no-print">
        <HomeShowcaseDeck
          marqueeStations={data?.marqueeStations}
          fallbackRows={data?.rows}
          recentDeals={data?.recentDeals}
          modelDisplayName={activeDisplayName}
          isLoading={isLoading}
        />
      </div>

      {/* High-Density Comparison Table / Card Grid Container (3-Level Progressive Disclosure Hierarchy) */}
      <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">

        {/* ═══ RESIDENT ROW A: 选模型 + 全部 N 模型 + 结果数/中位价 (no duplicate ⌘K) ═══ */}
        <div className="rp-no-print flex items-center gap-2 border-b border-slate-100 px-3.5 py-1 dark:border-slate-800">
          <span className="shrink-0 text-[11px] font-medium text-slate-400">选模型</span>
          <div className="rp-no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {visibleFlagships.map((m) => {
              const isActiveModel =
                model.toLowerCase() === m.slug.toLowerCase() ||
                (!isFetching && !isError && data?.model?.slug.toLowerCase() === m.slug.toLowerCase());
              return (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => {
                    selectModelSlug(m.slug);
                    if (quickTask === "chat" && m.family !== "deepseek") setQuickTask(null);
                    if (quickTask === "code" && m.family !== "claude") setQuickTask(null);
                    resetPage();
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-medium transition-colors ${
                    isActiveModel
                      ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                      : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <span>{m.slug === "deepseek-v3.2" ? "DeepSeek V3.2" : m.displayName}</span>
                  {m.stationCount > 0 && (
                    <span
                      className={`text-[10.5px] tnum ${
                        isActiveModel ? "text-blue-500 dark:text-blue-400" : "text-slate-400"
                      }`}
                    >
                      {m.stationCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-2 border-l border-slate-100 pl-2 dark:border-slate-800 tnum">
            <span className="hidden lg:inline whitespace-nowrap text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
              {data ? `${data.pagination.total.toLocaleString()} 家` : "加载中…"}
            </span>
            {data?.kpis.medianMonthlyCny != null && (
              <span
                className="hidden xl:inline-flex items-center whitespace-nowrap rounded bg-slate-100/80 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800/70 dark:text-slate-300"
                title="当前模型全网中位月估费用"
              >
                中位 {fmtMoney(data.kpis.medianMonthlyCny)}/月
              </span>
            )}
            <Link
              href="/models"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2 py-0.5 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/80 transition-colors hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800 dark:hover:bg-blue-900/60"
            >
              <Sparkles className="h-3 w-3" />
              <span>全部 {totalModelsCount ? totalModelsCount.toLocaleString() : "17,000+"} 模型 ▸</span>
            </Link>
          </div>
        </div>

        {/* ═══ RESIDENT ROW B: 场景 + 严选分层 + 低价折叠触发 + 快捷排序 | 搜索 + 筛选(N) + 列表/卡片 ═══ */}
        <div className="rp-no-print flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/55 px-3.5 py-1 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {/* Compact 1-click Scene Selector */}
            <select
              value={scenePreset}
              onChange={(e) => selectScenePreset(e.target.value as SceneId)}
              aria-label="选站场景预设"
              title={`${activePreset.label}：${activePreset.highlight}`}
              className={`rounded-md border px-2 py-0.5 text-[11.5px] font-semibold focus:outline-none ${SCENE_ACTIVE_CLS[scenePreset]}`}
            >
              {SCENE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  场景：{p.label}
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
                  className="inline-flex items-center rounded-full border border-slate-200/90 bg-white p-0.5 tnum dark:border-slate-700 dark:bg-slate-900"
                  role="tablist"
                  aria-label="三层严选池筛选"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "all"}
                    onClick={() => selectCurationTier("all")}
                    title="查看当前模型全部公开抓取与实测站点报价"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      tier === "all"
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    }`}
                  >
                    <span>全部</span>
                    {allCount != null && <span className="text-[10px] opacity-75">{allCount}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier1"}
                    onClick={() => selectCurationTier("tier1")}
                    title={TIER1_CRITERIA_TOOLTIP}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      tier === "tier1"
                        ? "bg-emerald-600 text-white shadow-2xs"
                        : "text-slate-500 hover:text-emerald-700 dark:text-slate-400 dark:hover:text-emerald-300"
                    }`}
                  >
                    <CheckCircle2
                      className={`h-3 w-3 shrink-0 ${
                        tier === "tier1" ? "text-white" : "text-emerald-500 dark:text-emerald-400"
                      }`}
                    />
                    <span>严选</span>
                    {cs && <span className="text-[10px] opacity-80">{cs.tier1Count}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier2"}
                    onClick={() => selectCurationTier("tier2")}
                    title="公开报价已收录，但当前模型尚未独立实测、24h 活跃度未验或稳定延迟暂未达严选池标准"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      tier === "tier2"
                        ? "bg-blue-600 text-white"
                        : "text-slate-500 hover:text-blue-700 dark:text-slate-400 dark:hover:text-blue-300"
                    }`}
                  >
                    <span>常规</span>
                    {cs && <span className="text-[10px] opacity-75">{cs.tier2Count}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tier === "tier3"}
                    onClick={() => selectCurationTier("tier3")}
                    title="极低价高风险、模型不在 default 默认分组、起充 ≥¥50 或 24h 零调用的需重点核实站点"
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      tier === "tier3"
                        ? "bg-amber-600 text-white"
                        : "text-slate-500 hover:text-amber-700 dark:text-slate-400 dark:hover:text-amber-300"
                    }`}
                  >
                    <AlertTriangle
                      className={`h-3 w-3 shrink-0 ${
                        tier === "tier3" ? "text-white" : "text-amber-500 dark:text-amber-400"
                      }`}
                    />
                    <span>观察</span>
                    {cs && <span className="text-[10px] opacity-80">{cs.tier3Count}</span>}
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
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-[11.5px] dark:bg-slate-800/90">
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
                  className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-all ${
                    sort === k
                      ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                  {sort === k ? (dir === "asc" ? "↑" : "↓") : ""}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {/* Station Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="搜站名/域名..."
                className="w-28 sm:w-32 xl:w-36 rounded-md border border-slate-200/90 bg-white py-0.5 pl-7 pr-2 text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            {/* Optional Partner Tier Filter Chip (never changes ranking order) */}
            <button
              type="button"
              onClick={() => {
                setOnlyPartner((v) => !v);
                resetPage();
              }}
              aria-pressed={onlyPartner}
              title="主动筛选官方试运行 / 平台认证 / 合作伙伴站点（不改变自然排序）"
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                onlyPartner
                  ? "border-blue-500 bg-blue-600 text-white shadow-2xs"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span>仅看 自营 / 认证 / 合作</span>
            </button>

            {/* Unified Progressive-Disclosure Filter Drawer Toggle */}
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors ${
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

            {/* View Mode Toggle */}
            <div
              className="inline-flex rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800/90"
              title="切换列表视图与多站卡片网格视图"
            >
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-all ${
                  viewMode === "table"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <List className="h-3 w-3" />
                <span>列表</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-all ${
                  viewMode === "cards"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
                <span>卡片</span>
              </button>
            </div>
          </div>
        </div>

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
            <div className="rp-no-print flex flex-wrap items-center gap-1.5 shrink-0">
              <Link
                href="/business"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-indigo-700"
              >
                <span>测算团队账单与开票方案 →</span>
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
                        <span>{preset.label}</span>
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
                    实测广场 →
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
                  aria-pressed={onlyLowTrial}
                  onClick={() => {
                    setOnlyLowTrial((v) => !v);
                    resetPage();
                  }}
                  title="仅保留支持 0 元免试、卡密兑换或最低起充 ≤ ¥10 的低门槛站点"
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
                  <span>可免试/低起充 ≤¥10</span>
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
                  <span>单模型已实测</span>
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

        {/* Main Content: 7-Column High-Density Table OR 4-Column Compact Card Grid */}
        <div className="relative">
          {isFetching && !isLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center bg-white/40 pt-14 backdrop-blur-[1px] dark:bg-slate-950/40">
              <div className="inline-flex items-center gap-2 rounded-full border border-blue-200/90 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-blue-700 shadow-md dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                正在加载该模型最新报价...
              </div>
            </div>
          )}

          {viewMode === "table" ? (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/70 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <th className="w-7 py-2 pl-2 pr-1 text-center">#</th>
                    <th className="py-2 px-1.5">
                      <div className="flex min-w-0 items-center gap-1 whitespace-nowrap">
                        <span>站点</span>
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="score"
                          label="推荐"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按算法综合推荐分排序（非用户评价）"
                        />
                        <span
                          className="hidden md:inline min-w-0 truncate pl-1 text-[10.5px] font-normal text-slate-400 dark:text-slate-500"
                          title={PARTNER_TIER_ZERO_WEIGHT_NOTE}
                        >
                          · {PARTNER_TIER_ZERO_WEIGHT_NOTE}
                        </span>
                      </div>
                    </th>
                    <th className="w-[18%] py-2 px-1.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="mr-0.5">实付</span>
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
                    <th className="hidden lg:table-cell w-[11%] py-2 px-1.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <SortBtn
                          field="topup"
                          label="汇率·门槛"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按充值汇率排序（¥=$1 越低越划算；下方同步展示已核实的起充门槛与支付方式）"
                        />
                      </div>
                    </th>
                    <th className="w-[16%] py-2 px-1.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="mr-0.5">可用性</span>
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
                    <th className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} w-[16%] py-2 px-1.5`}>
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="mr-0.5">信任·规模</span>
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
                          title="按全站模型款数排序"
                        />
                      </div>
                    </th>
                    {showHiddenCosts && (
                      <th
                        className="w-[110px] py-2 px-1.5 whitespace-nowrap"
                        title="停服重试风险 / 站点响应 / 账单透明星级 / 企业合规支持"
                      >
                        隐性成本
                      </th>
                    )}
                    <th className="rp-no-print w-[156px] py-2 pl-1 pr-2.5 text-right whitespace-nowrap">操作</th>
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
                              查看「全量原始榜」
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
                    const cellPy = isCompact ? "py-1.5" : "py-2.5";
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
                          className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 text-[11px] leading-tight transition-colors ${
                            expandFocus === "mirrors"
                              ? "bg-blue-600 text-white"
                              : "text-slate-500 underline decoration-dotted underline-offset-2 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                          }`}
                        >
                          <GitBranch className="h-2.5 w-2.5" />
                          <span>含{mirrorCount}域{expandFocus === "mirrors" ? "▴" : "▾"}</span>
                        </button>
                      ) : undefined;

                    const cleanGroup = row.quote.groupName?.trim() || "";
                    const groupRatio = row.quote.groupRatio;
                    const groupMeta = (
                      <>
                        {cleanGroup && (
                          <span
                            className="min-w-0 max-w-[130px] shrink truncate"
                            title={`当前报价分组：${cleanGroup}，分组倍率 ${groupRatio != null ? `×${Number(groupRatio.toFixed(2))}` : "未公开"}`}
                          >
                            · {cleanGroup} ×{groupRatio != null ? Number(groupRatio.toFixed(2)) : "—"}
                          </span>
                        )}
                        {row.quote.defaultGroupAvailable === false && (
                          <span
                            className="shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500"
                            title="该模型位于指定分组，点击右侧「配置」会自动带入对应分组与调用名"
                          >
                            · 需切组
                          </span>
                        )}
                        {mirrorBtn}
                      </>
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

                    return (
                      <Fragment key={siteId}>
                        <tr className={`transition-colors ${rowHighlightCls}`}>
                          {/* Col 1: # Rank */}
                          <td
                            className={`${cellPy} pl-2 pr-1 text-center align-middle text-[11.5px] font-medium tnum ${tierAccentCls} ${
                              rankNum <= 3
                                ? "font-semibold text-blue-600 dark:text-blue-400"
                                : "text-slate-400 dark:text-slate-500"
                            }`}
                          >
                            {rankNum}
                          </td>

                          {/* Col 2: Station — 2 fixed lines; optional 3rd line for neutral self-claimed channel tags, alias, or red risk flag */}
                          <td className={`${cellPy} px-1.5 align-middle overflow-hidden`}>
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
                              domainSuffix={groupMeta}
                            />
                            {hasRowSubMeta && (
                              <div className="mt-1 flex flex-wrap items-center gap-1 pl-[34px]">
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

                          {/* Col 3: 本模型实付 — official-API discount, unit prices, cache (or an honest range when the rate is unverified) */}
                          <td className={`${cellPy} px-1.5 align-middle overflow-hidden`}>
                            <RowPriceCell
                              row={row}
                              truth={truth}
                              expanded={expandFocus === "overview"}
                              onToggleDetail={() => toggleExpand(siteId, "overview")}
                            />
                          </td>

                          {/* Col 4: 汇率·门槛 — the rate, its evidence level/age, plus conditional entry/payment facts */}
                          <td className={`hidden lg:table-cell ${cellPy} px-1.5 align-middle overflow-hidden`}>
                            <RateCell row={row} truth={truth} />
                          </td>

                          {/* Col 5: 可用性 — honest multi-tier evidence ladder (model TTFT -> model verified -> 30d reachability + heartbeat + HTTP latency) */}
                          <td className={`${cellPy} px-1.5 align-middle overflow-hidden`}>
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
                              defaultGroupAvailable={row.quote.defaultGroupAvailable}
                              hasStatusPage={Boolean(
                                row.passport?.hasStatusPage || row.passport?.statusPageUrl || row.dossier?.statusPageUrl,
                              )}
                              statusPageUrl={row.passport?.statusPageUrl ?? row.dossier?.statusPageUrl ?? null}
                              hasModelTagged={Boolean(cleanGroup || (row.channelTags && row.channelTags.length > 0))}
                              truth={truth}
                            />
                          </td>

                          {/* Col 6: 信任·规模 — site age / traffic, 7-gate checkup, after-sales, catalogue size */}
                          <td
                            className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} ${cellPy} px-1.5 align-middle overflow-hidden`}
                          >
                            <TrustScaleCell
                              row={row}
                              gatesOpen={expandFocus === "passport"}
                              onToggleGates={() => toggleExpand(siteId, "passport")}
                            />
                          </td>

                          {/* Optional Col: Hidden Costs (auto-enabled in production / enterprise) */}
                          {showHiddenCosts && (
                            <td className={`${cellPy} px-1.5 align-middle overflow-hidden`}>
                              <HiddenCostCompactCell
                                row={row}
                                enterpriseFirst={activePreset.pinnedHiddenCols[0] === "compliance"}
                              />
                            </td>
                          )}

                          {/* Col 7: Equal-Weight Dual Actions (Direct Outbound + 10s Setup + Playground) */}
                          <td className={`rp-no-print ${cellPy} pl-1 pr-2.5 text-right whitespace-nowrap align-middle`}>
                            <div className="inline-flex flex-col items-end gap-1">
                              <div className="inline-flex items-center justify-end gap-1">
                                <SmartGateActionButton
                                  passport={row.passport}
                                  domain={displayDomain}
                                  siteToken={row.siteToken}
                                  name={row.name}
                                  compact
                                  onOpenPreview={() => appStore.openMiniBrowser(siteId, row.name, row.siteToken)}
                                  onOpenCompanion={() => appStore.openMiniBrowser(siteId, row.name, row.siteToken)}
                                  onOpenOutbound={() => void handleRowOutbound(row)}
                                />
                                <Link
                                  href={buildMarketSetupHref(row, data?.model.slug || model)}
                                  className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border border-emerald-200/90 bg-emerald-50/75 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:hover:bg-emerald-600 dark:hover:text-white"
                                  title="带入该站与精确调用名，10 秒复制 Claude Code / Cherry Studio / Cursor 配置"
                                >
                                  <Wrench className="h-2.5 w-2.5" /> 配置
                                </Link>
                              </div>
                              <div className="inline-flex items-center justify-end gap-1">
                                <Link
                                  href={buildMarketPlaygroundHref(row, data?.model.slug || model)}
                                  className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
                                  title="进入 L1 免费实测沙盒横向对比 TTFT、吞吐与费用"
                                >
                                  <FlaskConical className="h-2.5 w-2.5" /> 实测
                                </Link>
                                <button
                                  type="button"
                                  onClick={() => appStore.openKeyTester(siteId, row.name)}
                                  className="whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                                >
                                  测Key
                                </button>
                                <button
                                  type="button"
                                  onClick={() => toggleRowCompare(row)}
                                  className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors ${
                                    isCmp
                                      ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
                                      : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  }`}
                                >
                                  {isCmp ? (
                                    <>
                                      <Check className="h-2.5 w-2.5" /> PK
                                    </>
                                  ) : (
                                    "+PK"
                                  )}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>

                        {/* L2 Inline Progressive Disclosure Panel + Zero-Open Station Dossier */}
                        {isExpanded && data && (
                          <tr className="bg-slate-50/85 dark:bg-slate-900/65">
                            <td colSpan={tableColSpan} className="border-t border-blue-200/70 p-2.5 dark:border-blue-900/50">
                              <div className="space-y-2">
                                {expandFocus === "passport" && row.passport ? (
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
          ) : (
            /* 4-Column Compact Multi-Station Card Grid View */
            <div
              className={`p-3.5 transition-opacity duration-150 ${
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
                        查看「全量原始榜」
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
                    const tierCardCls = partnerTierCardClass(partnerTier);

                    return (
                      <Fragment key={siteId}>
                        <div
                          className={`flex flex-col justify-between rounded-xl border p-3 transition-all ${
                            isExpanded
                              ? "border-blue-400 bg-blue-50/25 ring-2 ring-blue-500/15 dark:border-blue-700 dark:bg-blue-950/20"
                              : isExtremeLowRisk
                                ? "border-amber-300/90 bg-amber-50/35 hover:border-amber-400 dark:border-amber-800/80 dark:bg-amber-950/15"
                                : isZoneMatch
                                  ? "border-blue-300 bg-blue-50/30 ring-1 ring-blue-200/80 dark:border-blue-700 dark:bg-blue-950/20"
                                  : tierCardCls
                                    ? `border-slate-200/85 hover:border-blue-300/80 hover:shadow-xs dark:border-slate-800 dark:hover:border-slate-700 ${tierCardCls}`
                                    : "border-slate-200/85 bg-white hover:border-blue-300/80 hover:shadow-xs dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
                          }`}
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
                              <RowPriceCell row={row} truth={truth} />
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
                                onOpenPreview={() => appStore.openMiniBrowser(siteId, row.name, row.siteToken)}
                                onOpenCompanion={() => appStore.openMiniBrowser(siteId, row.name, row.siteToken)}
                                onOpenOutbound={() => void handleRowOutbound(row)}
                              />
                              <Link
                                href={buildMarketSetupHref(row, data?.model.slug || model)}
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
                                {isCmp ? "✓PK" : "+PK"}
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Full-width L2 Disclosure Panel + Zero-Open Dossier inside Card Grid */}
                        {isExpanded && data && (
                          <div className="col-span-full space-y-2 rounded-xl border border-blue-200/80 bg-slate-50/85 p-2.5 dark:border-blue-900/60 dark:bg-slate-900/65">
                            {expandFocus === "passport" && row.passport ? (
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
            onClick={() => setInspectRow(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${inspectRow.name} 可用性证据与靠谱度拆解`}
              className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900"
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
                  href={
                    inspectRow.siteToken
                      ? `/s/${encodeURIComponent(inspectRow.siteToken)}`
                      : `/site/${encodeURIComponent(inspectRow.domain)}`
                  }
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
