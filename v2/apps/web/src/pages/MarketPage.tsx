import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Award,
  BookOpen,
  Building2,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Coins,
  Copy,
  Database,
  Eye,
  FileText,
  Flame,
  FlaskConical,
  Gift,
  GitBranch,
  Globe,
  Headphones,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  List,
  MessageCircle,
  Network,
  Printer,
  ReceiptText,
  RotateCcw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Terminal,
  Timer,
  TrendingDown,
  TrendingUp,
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
  type MarketRow,
  type PriceZone,
  type SevenGatePassport,
} from "@relay/shared";
import {
  ApiError,
  fetchPublicAds,
  isMaskedDomain,
  readRowTruth,
  revealSite,
  type AdSlotItem,
  type CurationTierFilter,
  type LiveBenchStationRecord,
  type MarketRowTruthed,
  type RowTruth,
} from "../lib/api";
import {
  ParrotEvidenceDrawer,
  MiniBenchStatusStrip,
  fmtBenchRatioX,
  fmtBenchRatioRange,
  fmtBenchLatency,
  fmtBenchPct,
  type ParrotDrawerTarget,
  type ParrotFamilyTab,
} from "../components/ParrotEvidenceDrawer";
import {
  fetchMarketWithTrust,
  formatRowTrustBadge,
  getVaultRowBadge,
  isRowTrapGroup,
  readRowTrustLayer,
} from "../lib/marketTrust";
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
import type { PreferredClientId } from "../lib/clientConfigTemplates";
import { buildSelfOpUrl } from "../lib/utm";
import { AuthGateWall } from "../components/AuthGateWall";
import { ChannelFilterBar, ChannelTagBadges } from "../components/ChannelTagBadges";
import {
  EnterpriseComplianceRow,
  LowRiskWatchTrigger,
  PriceShieldBanner,
} from "../components/PriceShieldBanner";
import { getAdAccentTheme, HomeShowcaseDeck, normalizeAdHref } from "../components/HomeShowcaseDeck";
import { PriceZoneDistributionBar, SevenDimSparkBars } from "../components/MarketDataVisuals";
import { isRateGuarded, PriceDisplay } from "../components/PriceDisplay";
import { PaymentMethodBadges } from "../components/PaymentMethodIcons";
import { PartnerTierBadge } from "../components/PartnerTierBadge";
import { ParrotMicroLogo, PlatformMicroIcon } from "../components/StationBrandMark";
import { MarketStationDetails, type MarketDetailFocus } from "../components/MarketStationDetails";
import { SmartGateActionButton } from "../components/SevenGateStrip";
import {
  resolveAuthenticityShield,
  StabilityMeter,
  type AuthenticityShieldState,
  type StabilityPeakHint,
} from "../components/StabilityMeter";
import {
  CHECKIN_TIP,
  formatPayMethods,
  hasDailyCheckin,
  resolveBonusOffer,
  type BonusOfferInfo,
} from "../components/StationZeroOpenDossier";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";
import { ModelSelectorBar } from "../components/ModelSelectorBar";
import { Input } from "../components/ui/input";
import { usePageSeo } from "../lib/usePageSeo";
import {
  PARTNER_TIER_ZERO_WEIGHT_NOTE,
  partnerTierAccentCellClass,
  partnerTierRowClass,
  resolvePartnerTier,
  type PartnerTier,
} from "../lib/partnerTier";

type QuickTask = "chat" | "code" | "free" | null;
type LaneOption = "standard" | "all" | "caveat" | "welfare";
type KindOption = "token" | "call" | "all";
type SortDir = "asc" | "desc";
type DensityMode = "compact" | "comfortable";
type ViewMode = "table" | "cards";
type VaultScope = "all" | "saved" | "hide_eliminated";

const INTENT_CLIENT: Partial<Record<ToolIntentId, PreferredClientId>> = {
  "claude-code": "claude_code", codex: "codex", cursor: "cursor", chat: "sdk",
};
const CLIENT_LABEL: Record<PreferredClientId, string> = {
  claude_code: "Claude Code", codex: "Codex", cursor: "Cursor", sdk: "SDK",
};

// The responsive table and mobile cards coexist; mount only one copy of the active dossier.
function useDesktopMarket() {
  const [desktop, setDesktop] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 48rem)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 48rem)");
    const update = () => setDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return desktop;
}

function isRecordClick(event: MouseEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.detail > 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  if (target.closest('a,button,input,label,select,textarea,summary,details,[contenteditable],[role="button"],[role="link"],[role="menu"],[role="menuitem"],[role="checkbox"],[tabindex]')) return false;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
    const anchorInRow = sel.anchorNode ? event.currentTarget.contains(sel.anchorNode) : false;
    const focusInRow = sel.focusNode ? event.currentTarget.contains(sel.focusNode) : false;
    if (anchorInRow || focusInRow) return false;
  }
  return true;
}

const TIER1_CRITERIA_TOOLTIP =
  "公开准入标准（零自营加权）：本模型已单独实测（或站级已实测且 30 天在线 ≥97% & 延迟 ≤2.5s）、30 天在线 ≥95%、默认组可用、非极低价异常且无高额起充锁死（≤¥10 或支持免费试用）。";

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
  if (clean === "reliable" || clean === "steady" || clean === "stable") {
    return "production";
  }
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

/** Legacy trialBadge uses ¥5/¥10 cutoffs; classify the reported amount by the public ¥10/¥50 rules. */
function marketTrial(row: MarketRow): {
  minAmt: string;
  canFree: boolean;
  band: "low" | "mid" | "high" | "unknown";
} {
  const amount = row.dossier?.minTopupCny ?? row.minTopupCny;
  const minAmt = formatMinTopupShort(amount);
  const canFree = row.hasFree || row.trialBadge === "free_trial" || isRowFreeQuote(row);
  const band = amount == null || !minAmt ? "unknown" : amount <= 10 ? "low" : amount < 50 ? "mid" : "high";
  return { minAmt, canFree, band };
}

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
    "ring-1 ring-slate-950/[0.025] shadow-[0_1px_2px_rgba(15,23,42,0.03),0_8px_20px_-12px_rgba(15,23,42,0.10)] dark:ring-white/[0.04] dark:shadow-none";
  if (opts.isExpanded || opts.isZoneMatch) {
    return `${depth} border-blue-300/90 border-l-[3px] border-l-blue-600 bg-blue-50/30 ring-blue-500/15 dark:border-blue-700/80 dark:border-l-blue-500 dark:bg-slate-900`;
  }
  if (opts.isWarnOrFlagged) {
    return `${depth} border-rose-200/85 border-l-[3px] border-l-rose-400 bg-rose-50/25 dark:border-rose-900/70 dark:border-l-rose-500 dark:bg-slate-900`;
  }
  if (opts.isExtremeLowRisk) {
    return `${depth} border-amber-200/90 border-l-[3px] border-l-amber-400 bg-amber-50/25 dark:border-amber-800/75 dark:border-l-amber-500 dark:bg-slate-900`;
  }
  if (opts.partnerTier === "self") {
    return `${depth} border-blue-200/85 border-l-[3px] border-l-blue-500 bg-blue-50/25 dark:border-blue-800/75 dark:border-l-blue-500 dark:bg-slate-900`;
  }
  if (opts.partnerTier === "certified") {
    return `${depth} border-emerald-200/85 border-l-[3px] border-l-emerald-500 bg-emerald-50/25 dark:border-emerald-800/75 dark:border-l-emerald-500 dark:bg-slate-900`;
  }
  if (opts.partnerTier === "affiliate") {
    return `${depth} border-amber-200/85 border-l-[3px] border-l-amber-500 bg-amber-50/25 dark:border-amber-800/75 dark:border-l-amber-500 dark:bg-slate-900`;
  }
  if (opts.isFree || opts.isVerifiedTier) {
    return `${depth} border-emerald-200/75 border-l-[3px] border-l-emerald-500/85 bg-white hover:border-emerald-300 dark:border-emerald-800/60 dark:border-l-emerald-500/80 dark:bg-slate-900`;
  }
  return `${depth} border-slate-200/85 border-l-[3px] border-l-blue-400/55 bg-white hover:border-blue-300/80 hover:border-l-blue-500 dark:border-slate-800 dark:border-l-blue-500/60 dark:bg-slate-900 dark:hover:border-slate-700`;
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

function comparableInput(row: MarketRow): number | null {
  const { inputCny, kind } = row.quote;
  if (kind === "call" || isRateGuarded(row.passport) || row.passport?.rateGrade === "L-D") return null;
  return inputCny != null && Number.isFinite(inputCny) && inputCny >= 0 ? inputCny : null;
}

interface PriceBillingTag {
  label: string;
  title: string;
  cls: string;
}

/** At most 1 concise billing/cache verification tag shown alongside price. */
function resolvePriceBillingTag(sig: MarketRow["intelSignals"]): PriceBillingTag | null {
  if (!sig) return null;
  const cap = sig.capability ?? null;
  const redlines = new Set((sig.redlines ?? []).map((r) => r.trim().toLowerCase()));

  if (cap?.billingConsistent === false) {
    const rawRatio = cap.billingRatio;
    const ratio =
      rawRatio != null && Number.isFinite(rawRatio) && rawRatio > 1.05
        ? String(Number(rawRatio.toFixed(1)))
        : null;
    return {
      label: `⚠多扣${ratio ? `${ratio}倍` : "钱"}`,
      title: `实测扣费高于站方标价${ratio ? `约 ${ratio} 倍` : ""}`,
      cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75",
    };
  }
  if (cap?.errorStillCharged === true) {
    return {
      label: "⚠失败扣钱",
      title: "实测请求出错时依然扣了余额",
      cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75",
    };
  }
  if (cap?.promptCacheHit === true) {
    return {
      label: "有缓存✓",
      title: "实测连续对话命中缓存，能省输入费用",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70",
    };
  }
  if (cap?.billingConsistent === true) {
    return {
      label: "扣费准✓",
      title: "实测扣费与站方标价一致",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70",
    };
  }
  if (redlines.has("long_context_surcharge")) {
    return {
      label: "长文加价",
      title: "站方公告提示超长上下文会阶梯加价",
      cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/75",
    };
  }
  return null;
}

/** Concise evening-peak (20:00–24:00 BJT) / concurrency hint rendered beside the heartbeat bar in Col 4. */
function resolveStabilityPeakHint(sig: MarketRow["intelSignals"]): StabilityPeakHint | null {
  if (!sig) return null;
  const cap = sig.capability ?? null;
  if (cap?.rateLimited429 === true) {
    return {
      label: "⚠并发限流",
      tone: "rose",
      title: "实测同时发 3 条请求触发限流",
    };
  }
  const peakSamples = sig.peakSamples ?? 0;
  const peakRate = sig.peakRate;
  const peakDropPct = sig.peakDropPct;
  if (
    peakSamples >= 3 &&
    peakDropPct != null &&
    Number.isFinite(peakDropPct) &&
    peakDropPct >= 10 &&
    peakRate != null &&
    Number.isFinite(peakRate)
  ) {
    const rateDisp = Number(peakRate.toFixed(1));
    const dropDisp = Number(peakDropPct.toFixed(1));
    return {
      label: `晚20-24点 ${Math.round(peakRate)}%`,
      tone: "amber",
      title: `北京时间 20:00–24:00 实测可达率 ${rateDisp}%（${peakSamples} 次采样），较凌晨掉稳 ${dropDisp}%`,
    };
  }
  if (peakSamples >= 3 && peakRate != null && Number.isFinite(peakRate) && peakRate >= 98) {
    const rateDisp = Number(peakRate.toFixed(1));
    return {
      label: `晚20-24点 ${Math.round(peakRate)}%`,
      tone: "emerald",
      title: `北京时间 20:00–24:00 实测可达率 ${rateDisp}%（${peakSamples} 次采样），与白天/凌晨持平`,
    };
  }
  if (cap?.concurrencyOk === true) {
    return {
      label: "并发稳",
      tone: "emerald",
      title: "实测同时发 3 条请求均正常返回",
    };
  }
  return null;
}

/** Column 3 · 本模型实付: official-API discount first, unit prices second, locked to crisp 2-line rhythm on desktop. */
function RowPriceCell({
  row,
  truth,
  savedInput,
  expanded,
  onToggleDetail,
  sortField,
  variant = "full",
  tableCompact = false,
}: {
  row: MarketRow & { liveBench?: LiveBenchStationRecord | null };
  truth: RowTruth;
  savedInput: number | null;
  expanded?: boolean;
  onToggleDetail?: () => void;
  sortField?: string;
  variant?: "full" | "input" | "output";
  tableCompact?: boolean;
}) {
  const passport = row.passport;
  const guarded = !isRowFreeQuote(row) && isRateGuarded(passport);
  const input = comparableInput(row);
  const billingTag = variant === "full" ? resolvePriceBillingTag(row.intelSignals) : null;
  const hasSaving =
    savedInput != null && savedInput > 0 && input != null && input < savedInput * 0.95;
  const saving = hasSaving
    ? Math.min(input === 0 ? 100 : 99, Math.round((1 - input / savedInput!) * 100))
    : null;

  const billingNode = billingTag ? (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[0.5px] text-[9.5px] font-semibold leading-[13px] tnum ${billingTag.cls}`}
      title={billingTag.title}
    >
      {billingTag.label}
    </span>
  ) : null;

  const savingNode =
    saving != null ? (
      <span
        className="min-w-0 truncate whitespace-nowrap text-[10px] leading-[13px] text-emerald-600 tnum dark:text-emerald-400"
        title={`按本页已存站中最低的同模型输入单价 ${fmtMoney(savedInput!)}/百万 Token 对比，不含输出与缓存`}
      >
        比你在用省 {saving}%
      </span>
    ) : null;

  const trailingTag =
    billingNode && savingNode ? (
      <>
        {billingNode}
        {savingNode}
      </>
    ) : (
      billingNode ?? savingNode ?? undefined
    );

  const lb = row.liveBench;
  const slugLow = (row.quote.modelSlug || "").toLowerCase();
  const curFam: ParrotFamilyTab | null = slugLow.includes("deepseek")
    ? "ds"
    : slugLow.includes("claude")
      ? "claude"
      : slugLow.includes("gpt") || slugLow.includes("codex")
        ? "gpt"
        : null;
  const curRep =
    curFam === "ds" ? lb?.ds : curFam === "gpt" ? lb?.gpt : curFam === "claude" ? lb?.claude : undefined;
  const curFamShort = curFam === "ds" ? "DS" : curFam === "gpt" ? "GPT" : curFam === "claude" ? "Claude" : "";
  const p = lb?.probe;
  const curCache =
    curFam === "ds"
      ? p?.cacheDs
      : curFam === "gpt"
        ? p?.cacheGpt
        : curFam === "claude"
          ? p?.cacheClaude
          : undefined;
  const fallbackCachePair =
    curCache == null && p
      ? p.cacheClaude != null
        ? { lbl: "C", val: p.cacheClaude }
        : p.cacheGpt != null
          ? { lbl: "G", val: p.cacheGpt }
          : p.cacheDs != null
            ? { lbl: "DS", val: p.cacheDs }
            : null
      : null;

  const inlineCompactMeta = tableCompact
    ? curRep
      ? (
          <span
            className="inline-flex min-w-0 items-center gap-0.5 truncate font-mono text-[10.5px] font-medium text-slate-600 dark:text-slate-300"
            title={`优选 ${curFamShort} 代表分组：${curRep.prefG} · 倍率区间 ${fmtBenchRatioRange(curRep)}${lb?.lowR != null ? ` · 另检出待核低价 ${fmtBenchRatioX(lb.lowR)}（不参与排序）` : ""}${lb?.fxTxt ? ` · 充值 ${lb.fxTxt}` : ""}`}
          >
            <Layers className="h-[10px] w-[10px] shrink-0 text-slate-400 dark:text-slate-500" />
            <span className="truncate">优选{fmtBenchRatioX(curRep.prefR)}</span>
          </span>
        )
      : lb?.lowR != null
        ? (
            <span
              className="shrink-0 font-mono text-[10.5px] font-medium text-amber-700 dark:text-amber-400"
              title="检出逆向、福利或超低特惠渠道，未纳入主力优选排序"
            >
              待核{fmtBenchRatioX(lb.lowR)}
            </span>
          )
        : saving != null
          ? (
              <span
                className="min-w-0 truncate text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400"
                title={`按本页已存站中最低的同模型输入单价 ${fmtMoney(savedInput!)}/百万 Token 对比`}
              >
                省{saving}%
              </span>
            )
          : billingTag && !billingTag.label.includes("缓存")
            ? (
                <span
                  className="shrink-0 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400"
                  title={billingTag.title}
                >
                  {billingTag.label.replace(/✓$/, "")}
                </span>
              )
            : null
    : null;

  return (
    <div className="min-w-0">
      <PriceDisplay
        monthlyCny={row.quote.monthlyCny}
        inputCny={row.quote.inputCny}
        outputCny={row.quote.outputCny}
        cacheCny={row.quote.cacheCny}
        topupPrice={row.topupPrice}
        priceZone={row.quote.priceZone}
        kind={row.quote.kind}
        callCny={row.quote.callCny}
        groupCount={row.groupCount}
        expanded={expanded}
        onToggleDetail={onToggleDetail}
        rateGrade={passport?.rateGrade}
        rateFlag={passport?.rateFlag}
        rateUpdatedAt={passport?.gates?.find((g) => g.key === "rate")?.probedAt ?? row.quote.fetchedAt}
        rateGuarded={guarded}
        guardReason={guarded ? rateGuardReason(passport) : undefined}
        truth={truth}
        sortField={sortField}
        variant={variant}
        trailingTag={tableCompact ? undefined : trailingTag}
        tableCompact={tableCompact}
        inlineMeta={inlineCompactMeta}
      />
      {!tableCompact && (curRep || lb?.gpt || lb?.claude || lb?.ds || p) && (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] leading-tight tnum">
          {curRep ? (
            <span
              className="inline-flex max-w-[155px] items-center gap-0.5 rounded bg-emerald-50/90 px-1 py-px font-mono font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/60"
              title={`优选 ${curFamShort} 代表分组：${curRep.prefG} · 倍率区间 ${fmtBenchRatioRange(curRep)}${lb?.fxTxt ? ` · 充值 ${lb.fxTxt}` : ""}`}
            >
              <span>优选 {fmtBenchRatioX(curRep.prefR)}</span>
              {curRep.prefG && curRep.prefG.toLowerCase() !== "default" && (
                <span className="truncate font-sans font-normal text-emerald-600/85 dark:text-emerald-300/80">
                  ·{curRep.prefG}
                </span>
              )}
            </span>
          ) : (lb?.gpt || lb?.claude || lb?.ds) ? (
            <span
              className="inline-flex items-center gap-1 rounded bg-slate-100/90 px-1 py-px font-mono font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              title={[
                lb?.ds ? `DS优选 ${fmtBenchRatioX(lb.ds.prefR)} (${lb.ds.prefG})` : "",
                lb?.gpt ? `GPT优选 ${fmtBenchRatioX(lb.gpt.prefR)} (${lb.gpt.prefG})` : "",
                lb?.claude ? `Claude优选 ${fmtBenchRatioX(lb.claude.prefR)} (${lb.claude.prefG})` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              {lb?.ds && <span>DS {fmtBenchRatioX(lb.ds.prefR)}</span>}
              {lb?.gpt && <span>G {fmtBenchRatioX(lb.gpt.prefR)}</span>}
              {lb?.claude && <span>C {fmtBenchRatioX(lb.claude.prefR)}</span>}
            </span>
          ) : null}

          {lb?.lowR != null && (
            <span
              className="inline-flex items-center rounded bg-slate-100 px-1 py-px font-mono text-[9.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              title="检出逆向、福利或超低特惠渠道，未纳入主力优选排序"
            >
              待核{fmtBenchRatioX(lb.lowR)}·不排
            </span>
          )}

          {p && (
            curCache != null ? (
              <span
                className="inline-flex items-center rounded bg-emerald-50/90 px-1 py-px font-mono font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/60"
                title={`本模型家族双轮同前缀第 2 轮实测缓存命中率 ${curCache.toFixed(1)}%`}
              >
                实测缓存 {curCache.toFixed(1)}%
              </span>
            ) : fallbackCachePair ? (
              <span
                className="inline-flex items-center rounded bg-emerald-50/80 px-1 py-px font-mono font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                title="该站双轮同前缀第 2 轮实测缓存命中率"
              >
                缓存 {fallbackCachePair.lbl} {fallbackCachePair.val.toFixed(1)}%
              </span>
            ) : (
              <span className="inline-flex items-center rounded bg-slate-100/85 px-1 py-px text-slate-400 dark:bg-slate-800/75 dark:text-slate-500">
                缓存样本不足
              </span>
            )
          )}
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

function fmtDomainAgeTag(days: number | null | undefined): {
  label: string;
  shortYears: string;
  isNew: boolean;
  isVeteran: boolean;
} | null {
  if (days == null || !Number.isFinite(days) || days < 0) return null;
  const isNew = days < 90;
  const isVeteran = days >= 730;
  const shortYears = isNew ? `${Math.max(1, Math.round(days))}天新站` : `${(days / 365).toFixed(1)}年`;
  return {
    label: isNew ? shortYears : isVeteran ? `${shortYears}老站` : shortYears,
    shortYears,
    isNew,
    isVeteran,
  };
}

type P0Line2Item =
  | {
      kind: "chip";
      key: string;
      label: string;
      title: string;
      cls: string;
    }
  | {
      kind: "verif-btn";
      key: string;
      label: string;
      title: string;
      tone: "alert" | "model" | "station";
    };

/**
 * Column 5 · 赠金 · 起充 · 支付 (ALWAYS VISIBLE on md+):
 * Line 1: Signup bonus / claim form + minimum top-up + payment method icons (honest muted line when all missing).
 * Line 2: At most 1-2 plain-Chinese pitfall/redline or verified capability chips (no domain-age/model-count duplication with Col 6).
 */
function P0TrialAndPitfallCell({
  row,
  shield,
  verifOpen,
  onOpenVerif,
}: {
  row: MarketRow;
  shield: AuthenticityShieldState;
  verifOpen: boolean;
  onOpenVerif: () => void;
}) {
  const dossier = row.dossier;
  const passport = row.passport;
  const sig = row.intelSignals;
  const cap = sig?.capability ?? null;
  const redlines = new Set((sig?.redlines ?? []).map((r) => r.trim().toLowerCase()));

  const { minAmt } = marketTrial(row);
  const checkin = hasDailyCheckin(dossier);
  const bonusOffer = resolveBonusOffer({
    signupBonus: dossier?.signupBonus,
    checkinEnabled: checkin,
    hasFree: Boolean(row.hasFree || row.quote.isFree),
    isFreeQuote: isRowFreeQuote(row),
    trialBadge: row.trialBadge,
    noticeExcerpt: dossier?.noticeExcerpt,
  });
  const rawPayMethods =
    dossier?.payMethods && dossier.payMethods.length > 0
      ? dossier.payMethods
      : passport?.payMethods;
  const payFull = formatPayMethods(rawPayMethods, 5);
  const hasTrialFact = Boolean(bonusOffer || minAmt);
  const hasPayFact =
    Boolean((dossier?.payMethods?.length ?? 0) > 0 || (passport?.payMethods?.length ?? 0) > 0) &&
    Boolean(payFull);

  const reportCount = row.verifReports?.length ?? 0;

  const roseCls =
    "bg-rose-50 text-rose-700 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75";
  const amberCls =
    "bg-amber-50 text-amber-800 ring-amber-200/85 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/75";
  const emeraldCls =
    "bg-emerald-50 text-emerald-700 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70";
  const blueCls =
    "bg-blue-50 text-blue-700 ring-blue-200/80 dark:bg-blue-950/55 dark:text-blue-300 dark:ring-blue-800/70";
  const slateCls =
    "bg-slate-100 text-slate-600 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";

  const line2Items: P0Line2Item[] = [];
  const pushItem = (item: P0Line2Item) => {
    if (line2Items.length < 2) line2Items.push(item);
  };

  // Priority 1: Red pitfalls & policy redlines
  if (shield.isAlert) {
    pushItem({
      kind: "verif-btn",
      key: "shield-alert",
      label: shield.label,
      title: shield.title,
      tone: "alert",
    });
  }
  if (cap?.modelMatch === false) {
    pushItem({
      kind: "chip",
      key: "model-mismatch",
      label: "⚠疑似换模型",
      title: "实测返回模型名与标称不一致，展开详情查看实测记录",
      cls: roseCls,
    });
  }
  if (cap?.toolCallOk === false) {
    pushItem({
      kind: "chip",
      key: "tool-fail",
      label: "⚠调工具失败",
      title: "实测工具/函数调用失败，编程 Agent 可能不可用",
      cls: roseCls,
    });
  }
  if (cap?.context16kOk === false) {
    pushItem({
      kind: "chip",
      key: "ctx-fail",
      label: "⚠长文截断",
      title: "实测 16K 长上下文异常或被截断",
      cls: roseCls,
    });
  }
  if (redlines.has("ban_jailbreak")) {
    pushItem({
      kind: "chip",
      key: "ban_jailbreak",
      label: "禁破甲",
      title: "站方明示红线：禁破甲/越狱（违规封号）",
      cls: amberCls,
    });
  }
  if (redlines.has("no_refund")) {
    pushItem({
      kind: "chip",
      key: "no_refund",
      label: "不退款",
      title: "站方明示红线：充值或封号不退款",
      cls: amberCls,
    });
  }
  if (redlines.has("geo_restricted")) {
    pushItem({
      kind: "chip",
      key: "geo_restricted",
      label: "限大陆IP",
      title: "站方明示限制大陆直连 IP",
      cls: amberCls,
    });
  }
  if (redlines.has("quota_expiry")) {
    pushItem({
      kind: "chip",
      key: "quota_expiry",
      label: "限有效期",
      title: "站方明示额度或卡密有有效期",
      cls: amberCls,
    });
  }

  // Priority 2: Verified capability & model verification
  const imgPxRaw = (cap?.imageActualPx || "").trim();
  if (imgPxRaw) {
    const imgPx = imgPxRaw.replace(/\s*[xX×]\s*/g, "×");
    const imgModel = (cap?.imageModel || "").trim();
    pushItem({
      kind: "chip",
      key: "image-px",
      label: `真图${imgPx}`,
      title: imgModel
        ? `实测生图模型 ${imgModel}，真实输出分辨率 ${imgPx}`
        : `实测生图真实输出分辨率 ${imgPx}`,
      cls: blueCls,
    });
  }
  if (cap?.context16kOk === true) {
    pushItem({
      kind: "chip",
      key: "ctx-ok",
      label: "长文可用✓",
      title: "16K 长上下文实测通过",
      cls: emeraldCls,
    });
  }
  if (cap?.toolCallOk === true) {
    pushItem({
      kind: "chip",
      key: "tool-ok",
      label: "工具可用✓",
      title: "工具调用实测通过",
      cls: emeraldCls,
    });
  }
  if (cap?.thinkingOk === true) {
    pushItem({
      kind: "chip",
      key: "think-ok",
      label: "支持思考✓",
      title: "实测支持思考链输出",
      cls: blueCls,
    });
  }
  if (!shield.isAlert) {
    if (shield.tone === "model_verified") {
      pushItem({
        kind: "verif-btn",
        key: "model-verif",
        label: shield.label,
        title: shield.title,
        tone: "model",
      });
    } else if (shield.tone === "station_verified" || reportCount > 0) {
      pushItem({
        kind: "verif-btn",
        key: "station-verif",
        label: shield.tone === "station_verified" ? "站级实测" : `实测${reportCount}条`,
        title: `已收录 ${Math.max(1, reportCount)} 条外部或人工实测记录（点击查看）`,
        tone: "station",
      });
    }
  }

  // Priority 3: Same-owner hint ONLY if Line 2 still empty
  if (
    line2Items.length === 0 &&
    sig?.clusterSize != null &&
    Number.isFinite(sig.clusterSize) &&
    sig.clusterSize >= 2
  ) {
    const count = Math.round(sig.clusterSize);
    pushItem({
      kind: "chip",
      key: "cluster",
      label: `同主 ${count} 站`,
      title: `检测到同源关联共 ${count} 个域名，展开或进入档案查看同主图谱`,
      cls: slateCls,
    });
  }

  const line2Fallback =
    row.groupCount > 1
      ? `${row.groupCount}个分组`
      : row.quote.defaultGroupAvailable === true
        ? "默认组直连"
        : "公开按量价";

  const mainTip = [
    bonusOffer && `${bonusOffer.label}：${bonusOffer.title}`,
    checkin && bonusOffer?.claimForm !== "daily_checkin" && CHECKIN_TIP,
    minAmt ? `最低起充 ¥${minAmt}` : "起充门槛未披露",
    payFull ? `支付方式：${payFull}` : "",
    ...line2Items.map((it) => it.title),
    row.supportsInvoice ? "支持开具增值税发票" : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const isRiskLine2Item = (item: P0Line2Item) =>
    (item.kind === "verif-btn" && item.tone === "alert") ||
    (item.kind === "chip" &&
      (item.key === "model-mismatch" ||
        item.key === "tool-fail" ||
        item.key === "ctx-fail" ||
        item.key === "ban_jailbreak" ||
        item.key === "no_refund" ||
        item.key === "geo_restricted" ||
        item.key === "quota_expiry"));

  return (
    <div className="min-w-0 space-y-1 tnum" title={mainTip}>
      {/* Line 1: Clean typographic bonus + min top-up + payment icons (no loud box clutter) */}
      <div className="flex h-[20px] min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11.5px] leading-[20px]">
        {hasTrialFact || hasPayFact ? (
          <>
            {hasTrialFact ? (
              <TrialBadgeChip row={row} offer={bonusOffer} title={mainTip} plain />
            ) : (
              <span
                className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500"
                title="最低起充门槛待核实"
              >
                起充待核
              </span>
            )}
            {hasPayFact && (
              <span className="inline-flex shrink-0 items-center">
                <PaymentMethodBadges methods={rawPayMethods} max={3} iconOnly />
              </span>
            )}
          </>
        ) : (
          <span className="truncate text-[11px] text-slate-400 dark:text-slate-500">
            暂无赠金 · 支付待核
          </span>
        )}
      </div>

      {/* Line 2: Quiet inline capability text (tinted badge reserved strictly for real risk/warnings) */}
      <div className="flex h-[18px] min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] leading-[18px]">
        {line2Items.length > 0 ? (
          line2Items.map((item, itemIdx) => {
            const isRisk = isRiskLine2Item(item);
            const prevItem = itemIdx > 0 ? line2Items[itemIdx - 1] : undefined;
            const showDot = prevItem !== undefined && !isRisk && !isRiskLine2Item(prevItem);
            if (item.kind === "verif-btn") {
              return (
                <Fragment key={item.key}>
                  {showDot && <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenVerif();
                    }}
                    aria-expanded={verifOpen}
                    title={item.title}
                    className={
                      item.tone === "alert"
                        ? "inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1.5 py-px text-[10px] font-semibold leading-tight text-rose-700 ring-1 ring-rose-200/85 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75"
                        : item.tone === "model"
                          ? "inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                          : verifOpen
                            ? "inline-flex shrink-0 items-center gap-0.5 rounded bg-blue-600 px-1.5 py-px text-[10px] font-semibold text-white"
                            : "inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    }
                  >
                    {item.tone === "alert" ? (
                      <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                    ) : item.tone === "model" ? (
                      <ShieldCheck className="h-[11px] w-[11px] shrink-0" />
                    ) : (
                      <FlaskConical className="h-[11px] w-[11px] shrink-0" />
                    )}
                    <span>{item.label}</span>
                  </button>
                </Fragment>
              );
            }
            if (isRisk) {
              return (
                <span
                  key={item.key}
                  className={`inline-flex max-w-[116px] shrink-0 items-center truncate rounded px-1.5 py-px text-[10px] font-semibold leading-tight ring-1 tnum ${item.cls}`}
                  title={item.title}
                >
                  {item.label}
                </span>
              );
            }
            const capIcon =
              item.key === "tool-ok" ? (
                <Wrench className="h-[11px] w-[11px] shrink-0 text-emerald-600/80 dark:text-emerald-400/80" />
              ) : item.key === "think-ok" ? (
                <Sparkles className="h-[11px] w-[11px] shrink-0 text-indigo-500/80 dark:text-indigo-400/80" />
              ) : item.key === "ctx-ok" ? (
                <FileText className="h-[11px] w-[11px] shrink-0 text-emerald-600/80 dark:text-emerald-400/80" />
              ) : item.key === "image-px" ? (
                <ImageIcon className="h-[11px] w-[11px] shrink-0 text-blue-500/85 dark:text-blue-400/85" />
              ) : item.key === "cluster" ? (
                <Network className="h-[11px] w-[11px] shrink-0 text-slate-400 dark:text-slate-500" />
              ) : null;
            return (
              <Fragment key={item.key}>
                {showDot && <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>}
                <span
                  className="inline-flex min-w-0 items-center gap-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400"
                  title={item.title}
                >
                  {capIcon}
                  <span className="truncate">{item.label.replace(/✓$/, "")}</span>
                </span>
              </Fragment>
            );
          })
        ) : row.supportsInvoice ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-teal-700 dark:text-teal-400"
            title="已登记支持开具增值税发票"
          >
            <ReceiptText className="h-[11px] w-[11px] shrink-0" />
            支持开票
          </span>
        ) : (
          <span className="truncate text-[11px] text-slate-400 dark:text-slate-500">
            {line2Fallback}
          </span>
        )}
      </div>
    </div>
  );
}

/** Column 6 · 资历 · 保障 (xl+ only): Domain age + support channel + 7-dim sparkbars + global traffic rank. */
function StationProfileSupportCell({ row }: { row: MarketRow }) {
  const passport = row.passport;
  const dossier = row.dossier;
  const ageInfo = fmtDomainAgeTag(row.domainAgeDays);
  const trafficTxt =
    row.trafficRank && row.trafficRank > 0
      ? `Top ${fmtTrafficRank(row.trafficRank).replace(/名$/, "")}`
      : null;
  const isHotTraffic = row.trafficRank != null && row.trafficRank > 0 && row.trafficRank <= 100_000;

  const supportGrade = dossier?.supportGrade ?? passport?.supportGrade ?? null;
  const supportInfo =
    supportGrade === "FULL"
      ? { text: "客服群/工单", cls: "font-medium text-emerald-700 dark:text-emerald-400" }
      : supportGrade === "BASIC"
        ? { text: "有售后", cls: "font-medium text-blue-600 dark:text-blue-400" }
        : supportGrade === "NONE"
          ? { text: "无公开客服", cls: "font-medium text-rose-600 dark:text-rose-400" }
          : passport?.hasStatusPage
            ? { text: "文档·状态页", cls: "text-slate-600 dark:text-slate-300" }
            : { text: "文档/公告", cls: "text-slate-500 dark:text-slate-400" };

  const tip = [
    row.domainAgeDays != null && Number.isFinite(row.domainAgeDays) && row.domainAgeDays >= 0
      ? `域名资历：${fmtAgeShort(row.domainAgeDays)}`
      : "",
    supportLabel(row) ? `售后渠道：${supportLabel(row)}` : `售后：${supportInfo.text}`,
    trafficTxt ? `全球访问热度 ${fmtRank(row.trafficRank!)}（访问热度 ≠ 站内调用量）` : "",
    row.modelCount > 0 ? `全站收录 ${row.modelCount} 款模型 · ${row.groupCount} 个分组` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="min-w-0 space-y-1 tnum" title={tip}>
      {/* Line 1: Domain Age + Support Channel */}
      <div className="flex h-[20px] min-w-0 items-center gap-1 whitespace-nowrap text-[11px] leading-[20px]">
        {ageInfo && (
          <>
            <span
              className={`inline-flex shrink-0 items-center gap-0.5 ${
                ageInfo.isNew
                  ? "font-semibold text-amber-700 dark:text-amber-300"
                  : ageInfo.isVeteran
                    ? "font-semibold text-slate-800 dark:text-slate-100"
                    : "font-medium text-slate-700 dark:text-slate-200"
              }`}
            >
              {ageInfo.isVeteran ? (
                <Award className="h-[11px] w-[11px] shrink-0 text-amber-500" />
              ) : ageInfo.isNew ? (
                <Sparkles className="h-[11px] w-[11px] shrink-0 text-amber-500" />
              ) : (
                <Clock className="h-[10.5px] w-[10.5px] shrink-0 text-slate-400 dark:text-slate-500" />
              )}
              {ageInfo.label}
            </span>
            <span className="text-slate-300 dark:text-slate-600">·</span>
          </>
        )}
        <span className={`inline-flex min-w-0 items-center gap-0.5 truncate ${supportInfo.cls}`}>
          {supportGrade === "FULL" || supportGrade === "BASIC" ? (
            <Headphones className="h-[10.5px] w-[10.5px] shrink-0 opacity-80" />
          ) : supportGrade !== "NONE" ? (
            <BookOpen className="h-[10.5px] w-[10.5px] shrink-0 opacity-70" />
          ) : null}
          <span className="truncate">{supportInfo.text}</span>
        </span>
      </div>

      {/* Line 2: 7-Dim Sparkbars + Traffic Top (or model scale) */}
      <div className="flex h-[18px] min-w-0 items-center gap-1.5 whitespace-nowrap leading-[18px]">
        {row.dims && row.dims.length > 0 && <SevenDimSparkBars dims={row.dims} compact />}
        {trafficTxt ? (
          <span
            className={`inline-flex min-w-0 items-center gap-0.5 truncate text-[10px] ${
              isHotTraffic
                ? "rounded bg-blue-50/85 px-1.5 py-[0.5px] font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                : "text-slate-500 dark:text-slate-400"
            }`}
          >
            {isHotTraffic ? (
              <Flame className="h-[10px] w-[10px] shrink-0 text-orange-500" />
            ) : (
              <TrendingUp className="h-[10px] w-[10px] shrink-0 text-slate-400 dark:text-slate-500" />
            )}
            <span className="truncate">{trafficTxt}</span>
          </span>
        ) : row.modelCount > 0 ? (
          <span className="inline-flex min-w-0 items-center gap-0.5 truncate text-[10px] text-slate-400 dark:text-slate-500">
            <Layers className="h-[10px] w-[10px] shrink-0 opacity-75" />
            <span className="truncate">
              {row.modelCount}模{row.groupCount > 1 ? `·${row.groupCount}组` : ""}
            </span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function buildRowQuoteContext(
  row: MarketRow,
  modelSlug: string,
  displayName?: string,
) {
  const slug = row.quote.modelSlug || modelSlug;
  const protocols = row.quote.protocols ?? [];
  const anthropic = protocols.includes("anthropic")
    ? !protocols.includes("openai") || slug.toLowerCase().includes("claude")
    : !protocols.length && slug.toLowerCase().includes("claude") && Boolean(row.hasAnthropic);
  const billingMode: "token" | "call" | "free" = row.quote.isFree
    ? "free"
    : row.quote.kind === "call"
      ? "call"
      : "token";
  return {
    modelSlug: slug,
    displayName: displayName || slug,
    rawModel: row.quote.rawModelName || undefined,
    groupName: row.quote.groupName || undefined,
    groupRatio: row.quote.groupRatio ?? null,
    protocol: anthropic ? ("anthropic" as const) : ("openai" as const),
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

function marketShield(row: MarketRow, modelSlug: string, modelCanonical?: string) {
  return resolveAuthenticityShield({
    verifLevel: row.verifLevel, modelVerifLevel: row.modelVerif?.level, modelVerdict: row.modelVerif?.verdict,
    hasModelProbedTtft: readRowTruth(row).hasModelProbedTtft, verifReports: row.verifReports, modelSlug, modelCanonical,
  });
}

function trialPriority(row: MarketRow) {
  if (row.trialBadge === "free_trial" || row.hasFree || isRowFreeQuote(row)) return -1;
  const amount = row.dossier?.minTopupCny ?? row.minTopupCny;
  return amount != null && Number.isFinite(amount) && amount >= 0 ? amount : Infinity;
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
          ? `该站调用名与标准名不同：${rawModelName}（点击复制）`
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

function MinTopupChip({
  amt,
  band,
  title,
}: {
  amt: string;
  band: "low" | "mid" | "high" | "unknown";
  title?: string;
}) {
  if (!amt || band === "unknown") return null;
  if (band === "low") {
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-teal-50 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-teal-700 ring-1 ring-teal-200/80 tnum dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
        title={title ?? `低起充（≤¥10）：最低起充 ¥${amt}`}
      >
        ¥{amt}起充
      </span>
    );
  }
  if (band === "mid") {
    return (
      <span
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-slate-100 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-slate-700 ring-1 ring-slate-200/90 tnum dark:bg-slate-800/90 dark:text-slate-300 dark:ring-slate-700/80"
        title={title ?? `中起充（高于 ¥10、低于 ¥50）：最低起充 ¥${amt}`}
      >
        ¥{amt}起充
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-amber-50 px-1.5 py-[1px] text-[10px] font-semibold leading-tight text-amber-800 ring-1 ring-amber-300/85 tnum dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
      title={title ?? `高起充（≥¥50）：最低起充 ¥${amt}，充值前建议先查口碑或用沙盒对比`}
    >
      ¥{amt}起充
    </span>
  );
}

function bonusOfferChipCls(claimForm: BonusOfferInfo["claimForm"]): string {
  if (claimForm === "signup_auto" || claimForm === "free_models") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75";
  }
  if (
    claimForm === "signup_declared" ||
    claimForm === "group_claim" ||
    claimForm === "invite_code" ||
    claimForm === "cdk" ||
    claimForm === "support_ticket"
  ) {
    return "bg-amber-50 text-amber-800 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/75";
  }
  return "bg-slate-100 text-slate-600 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";
}

function TrialBadgeChip({
  row,
  offer: precomputedOffer,
  title,
  plain = false,
}: {
  row: MarketRow;
  offer?: BonusOfferInfo | null;
  title?: string;
  plain?: boolean;
}) {
  const { minAmt: amt, band } = marketTrial(row);
  const offer =
    precomputedOffer !== undefined
      ? precomputedOffer
      : resolveBonusOffer({
          signupBonus: row.dossier?.signupBonus,
          checkinEnabled: hasDailyCheckin(row.dossier),
          hasFree: Boolean(row.hasFree || row.quote.isFree),
          isFreeQuote: isRowFreeQuote(row),
          trialBadge: row.trialBadge,
          noticeExcerpt: row.dossier?.noticeExcerpt,
        });
  const hasPositiveMinTopup = Boolean(amt) && Number(amt) > 0;

  if (plain) {
    const offerTextCls =
      offer?.claimForm === "signup_auto" || offer?.claimForm === "free_models"
        ? "font-semibold text-emerald-700 dark:text-emerald-400"
        : offer?.claimForm === "signup_declared" ||
            offer?.claimForm === "group_claim" ||
            offer?.claimForm === "invite_code" ||
            offer?.claimForm === "cdk" ||
            offer?.claimForm === "support_ticket"
          ? "font-medium text-amber-700 dark:text-amber-300"
          : "font-medium text-slate-700 dark:text-slate-200";
    const plainOfferLabel = offer ? offer.label.replace(/^注册即送\s*/, "送 ") : null;
    const minTopupCls =
      band === "high"
        ? "font-semibold text-amber-700 dark:text-amber-300"
        : "font-medium text-slate-700 dark:text-slate-200";
    const offerIcon =
      offer?.claimForm === "daily_checkin" ? (
        <CalendarCheck className="h-[11.5px] w-[11.5px] shrink-0 text-blue-500 dark:text-blue-400" />
      ) : offer?.claimForm === "free_models" ? (
        <Sparkles className="h-[11.5px] w-[11.5px] shrink-0 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <Gift className="h-[11.5px] w-[11.5px] shrink-0 text-emerald-600 dark:text-emerald-400" />
      );
    if (offer) {
      return (
        <>
          <span
            className={`inline-flex min-w-0 items-center gap-1 truncate text-[11.5px] tnum ${offerTextCls}`}
            title={offer.title}
          >
            {offerIcon}
            <span className="truncate">{plainOfferLabel}</span>
          </span>
          {hasPositiveMinTopup && (
            <>
              <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
              <span
                className={`shrink-0 text-[11px] tnum ${minTopupCls}`}
                title={`最低起充 ¥${amt}`}
              >
                ¥{amt}起充
              </span>
            </>
          )}
        </>
      );
    }
    if (band !== "unknown" && amt) {
      return (
        <span className={`inline-flex shrink-0 items-center gap-1 text-[11.5px] tnum ${minTopupCls}`} title={title ?? `最低起充 ¥${amt}`}>
          <Coins className="h-[11.5px] w-[11.5px] shrink-0 text-slate-400 dark:text-slate-500" />
          ¥{amt}起充
        </span>
      );
    }
    return (
      <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400" title={title}>
        {row.quote.defaultGroupAvailable === true ? "默认直连" : row.quote.kind === "call" ? "按次计费" : "按量计费"}
      </span>
    );
  }

  if (offer) {
    const isAmountChip = offer.claimForm === "signup_auto" || offer.claimForm === "signup_declared";
    return (
      <>
        <span
          className={`inline-flex max-w-full shrink-0 items-center truncate rounded px-1.5 py-[1px] text-[10px] font-semibold leading-tight ring-1 tnum ${
            isAmountChip ? "font-mono " : ""
          }${bonusOfferChipCls(offer.claimForm)}`}
          title={offer.title}
        >
          {offer.label}
        </span>
        {hasPositiveMinTopup && <MinTopupChip amt={amt} band={band} />}
      </>
    );
  }
  if (band !== "unknown" && amt) {
    return <MinTopupChip amt={amt} band={band} title={title} />;
  }
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-slate-100/90 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300" title={title}>
      {row.quote.defaultGroupAvailable === true ? "默认直连" : row.quote.kind === "call" ? "按次计费" : "按量计费"}
    </span>
  );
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
  price: "综合估算",
  input: "输入单价",
  output: "输出单价",
  cache: "缓存单价",
  topup: "¥/美元站内额度",
  speed: "响应速度",
  uptime: "网站可达率",
  traffic: "访问热度",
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
  m10: "参考预算 ≤ ¥10",
  m30: "参考预算 ≤ ¥30",
  m60: "参考预算 ≤ ¥60",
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

const MARKET_NAV_KEY = "rp_market_nav_v1";

// A URL alone cannot distinguish Back from a fresh visit to the same market.
// Only the originating history entry carries the matching, tab-local marker.
function readMarketNav() {
  if (typeof window === "undefined" || window.location.pathname !== "/") return null;
  try {
    const entry = window.history.state?.[MARKET_NAV_KEY];
    if (!entry) return null;
    const saved = JSON.parse(sessionStorage.getItem(MARKET_NAV_KEY) || "null");
    if (saved?.entry !== entry || saved.key !== window.location.pathname + window.location.search ||
        !saved.restore || !Number.isFinite(saved.scrollY) || !Number.isSafeInteger(saved.page) || saved.page < 1) return null;
    const text = (field: string): string => typeof saved[field] === "string" ? saved[field] : "";
    const flag = (field: string) => saved[field] === true;
    const sort = text("sort");
    return {
      scrollY: Math.max(0, saved.scrollY), page: Number(saved.page), model: text("model"),
      sort: Object.hasOwn(DEFAULT_SORT_DIR, sort) ? sort : undefined,
      dir: saved.dir === "asc" ? "asc" as const : "desc" as const,
      tier: parseTierParam(text("tier")), toolIntent: parseToolIntentId(text("toolIntent")), goalMode: parseGoalModeId(text("goalMode")),
      quickTask: (["code", "chat", "free"] as const).find((v) => v === saved.quickTask) ?? null,
      lane: (["standard", "all", "caveat", "welfare"] as const).find((v) => v === saved.lane),
      kind: (["token", "call", "all"] as const).find((v) => v === saved.kind),
      vaultScope: (["all", "saved", "hide_eliminated"] as const).find((v) => v === saved.vaultScope) ?? "all",
      highlightZone: PRICE_ZONE_ORDER.find((v) => v === saved.highlightZone) ?? null,
      includeChannels: parseChannelTagCsv(text("includeChannels")), excludeChannels: parseChannelTagCsv(text("excludeChannels")),
      budget: text("budget"), q: text("q"), minPrice: text("minPrice"), maxPrice: text("maxPrice"),
      maxInput: text("maxInput"), maxOutput: text("maxOutput"), maxCache: text("maxCache"), maxTopup: text("maxTopup"),
      flag,
    };
  } catch {
    return null;
  }
}

function useMarketNavigation(snapshot: string, savedY: number | undefined, ready: boolean) {
  const pending = useRef(savedY);
  const initialSnapshot = useRef(snapshot);
  useLayoutEffect(() => {
    if (snapshot !== initialSnapshot.current) pending.current = undefined;
    if (window.location.pathname !== "/") return;
    const values = JSON.parse(snapshot);
    const entry = window.history.state?.[MARKET_NAV_KEY] || Date.now().toString(36);
    const save = (restore: boolean) => {
      try {
        sessionStorage.setItem(MARKET_NAV_KEY, JSON.stringify({ ...values, entry, restore, scrollY: window.scrollY }));
      } catch { /* Storage may be disabled. */ }
    };
    try {
      if (!window.history.state?.[MARKET_NAV_KEY]) {
        window.history.replaceState({ ...window.history.state, [MARKET_NAV_KEY]: entry }, "");
      }
    } catch { return; }
    const leave = () => save(true);
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) leave();
    };
    if (pending.current == null) save(false);
    const frame = pending.current != null && ready ? window.requestAnimationFrame(() => {
      if (pending.current == null || values.key !== window.location.pathname + window.location.search) return;
      window.scrollTo({ top: pending.current, behavior: "instant" });
      pending.current = undefined;
      save(false);
    }) : null;
    window.addEventListener("pagehide", onPageHide);
    return () => {
      if (frame != null) window.cancelAnimationFrame(frame);
      window.removeEventListener("pagehide", onPageHide);
      // Wouter has changed the path, but React has not removed the list yet.
      if (window.location.pathname !== "/") leave();
    };
  }, [snapshot, ready]);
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
  const { compare, authToken, siteTokenMap, unfilteredMode, vault, preferredClient } = useAppStore();
  const vaultDomainSet = useMemo(() => {
    const s = new Set<string>();
    for (const v of vault) {
      if (v.domain) s.add(v.domain.trim().toLowerCase());
    }
    return s;
  }, [vault]);
  const searchStr = useSearch();
  const [, setLocation] = useLocation();
  const [restoredNav] = useState(() => fromModelsCatalog ? null : readMarketNav());
  const marketPath = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/";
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
  const urlCapVerified = useMemo(() => {
    const raw = (
      new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("cap") || ""
    )
      .trim()
      .toLowerCase();
    return raw === "1" || raw === "true";
  }, [searchStr]);
  const urlOnlyAntiDowngrade = useMemo(() => {
    const raw = (
      new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("onlyAntiDowngrade") || ""
    )
      .trim()
      .toLowerCase();
    return raw === "1" || raw === "true";
  }, [searchStr]);
  const urlOnlyLiveProbed = useMemo(() => {
    const raw = (
      new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("onlyLiveProbed") || ""
    )
      .trim()
      .toLowerCase();
    return raw === "1" || raw === "true";
  }, [searchStr]);
  const urlHideTrapGroups = useMemo(() => {
    const raw = (
      new URLSearchParams(searchStr || (typeof window !== "undefined" ? window.location.search : "")).get("hideTrapGroups") || ""
    )
      .trim()
      .toLowerCase();
    return raw === "1" || raw === "true";
  }, [searchStr]);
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
  const [tier, setTier] = useState<CurationTierFilter>(restoredNav?.tier ?? urlTier);
  const [toolIntent, setToolIntent] = useState<ToolIntentId | null>(restoredNav ? restoredNav.toolIntent : urlToolIntent);
  const [goalMode, setGoalMode] = useState<GoalModeId | null>(restoredNav ? restoredNav.goalMode : urlGoalMode);
  const [quickTask, setQuickTask] = useState<QuickTask>(() => {
    if (restoredNav) return restoredNav.quickTask;
    if (!effectiveUrlModel) return "chat";
    const low = effectiveUrlModel.toLowerCase();
    if (low.includes("deepseek")) return "chat";
    if (low.includes("claude")) return "code";
    return null;
  });
  const [model, setModel] = useState<string>(effectiveUrlModel || restoredNav?.model || "deepseek-v4.1-flash");
  const [sort, setSort] = useState<string>(restoredNav?.sort ?? initialPreset.defaultSort);
  const [dir, setDir] = useState<SortDir>(restoredNav?.dir ?? initialPreset.defaultDir);
  const [budget, setBudget] = useState(restoredNav?.budget ?? "");
  const [parrotTarget, setParrotTarget] = useState<ParrotDrawerTarget | null>(null);
  const [showHiddenCosts, setShowHiddenCosts] = useState<boolean>(restoredNav?.flag("showHiddenCosts") ?? initialPreset.autoShowHiddenCosts);
  const [highlightZone, setHighlightZone] = useState<PriceZone | null>(restoredNav?.highlightZone ?? null);
  const lastUrlSceneRef = useRef<SceneId>(urlSceneId);
  const lastUrlTierRef = useRef<CurationTierFilter>(urlTier);
  const lastUrlCapVerifiedRef = useRef<boolean>(urlCapVerified);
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
    if (urlCapVerified !== lastUrlCapVerifiedRef.current) {
      lastUrlCapVerifiedRef.current = urlCapVerified;
      setOnlyCapVerified(urlCapVerified);
      setPage(1);
      setExpandedRow(null);
    }
  }, [urlCapVerified]);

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
  const [showLegend, setShowLegend] = useState(restoredNav?.flag("showLegend") ?? false);
  const [corpusOpen, setCorpusOpen] = useState(restoredNav?.flag("corpusOpen") ?? false);
  const [usageOpen, setUsageOpen] = useState<boolean>(restoredNav?.flag("usageOpen") ?? Boolean(urlToolIntent || urlGoalMode));

  // High-density defaults: compact table view
  const [density, setDensity] = useState<DensityMode>(restoredNav?.flag("comfortable") ? "comfortable" : "compact");
  const [viewMode, setViewMode] = useState<ViewMode>(restoredNav?.flag("cards") ? "cards" : "table");

  // Advanced price, channel & capability filter drawer + collapsible low-price watch
  const [showAdvanced, setShowAdvanced] = useState(restoredNav?.flag("showAdvanced") ?? false);
  const [watchOpen, setWatchOpen] = useState(restoredNav?.flag("watchOpen") ?? false);
  const [lane, setLane] = useState<LaneOption>(restoredNav?.lane ?? "standard");
  const [kind, setKind] = useState<KindOption>(restoredNav?.kind ?? urlKind);
  const [minPrice, setMinPrice] = useState(restoredNav?.minPrice ?? "");
  const [maxPrice, setMaxPrice] = useState(restoredNav?.maxPrice ?? "");
  const [maxInput, setMaxInput] = useState(restoredNav?.maxInput ?? "");
  const [maxOutput, setMaxOutput] = useState(restoredNav?.maxOutput ?? "");
  const [maxCache, setMaxCache] = useState(restoredNav?.maxCache ?? "");
  const [maxTopup, setMaxTopup] = useState(restoredNav?.maxTopup ?? "");
  const [onlyVerified, setOnlyVerified] = useState(restoredNav?.flag("onlyVerified") ?? false);
  const [onlyPartner, setOnlyPartner] = useState(restoredNav?.flag("onlyPartner") ?? false);
  const [onlyFree, setOnlyFree] = useState(restoredNav?.flag("onlyFree") ?? false);
  const [onlyBonus, setOnlyBonus] = useState(restoredNav?.flag("onlyBonus") ?? false);
  const [onlyStable99, setOnlyStable99] = useState(restoredNav?.flag("onlyStable99") ?? false);
  const [onlyClean, setOnlyClean] = useState(restoredNav?.flag("onlyClean") ?? false);
  const [onlyCache, setOnlyCache] = useState(restoredNav?.flag("onlyCache") ?? false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(restoredNav?.flag("onlyClaudeCode") ?? false);
  const [onlyVerifiedRate, setOnlyVerifiedRate] = useState(restoredNav?.flag("onlyVerifiedRate") ?? false);
  const [onlyHasSupport, setOnlyHasSupport] = useState(restoredNav?.flag("onlyHasSupport") ?? false);
  const [onlyLowTrial, setOnlyLowTrial] = useState(restoredNav?.flag("onlyLowTrial") ?? false);
  const [onlyModelVerified, setOnlyModelVerified] = useState(restoredNav?.flag("onlyModelVerified") ?? false);
  const [onlyCapVerified, setOnlyCapVerified] = useState(
    urlCapVerified || (restoredNav?.flag("onlyCapVerified") ?? false),
  );
  const [onlyAntiDowngrade, setOnlyAntiDowngrade] = useState(
    urlOnlyAntiDowngrade || (restoredNav?.flag("onlyAntiDowngrade") ?? false),
  );
  const [onlyLiveProbed, setOnlyLiveProbed] = useState(
    urlOnlyLiveProbed || (restoredNav?.flag("onlyLiveProbed") ?? false),
  );
  const [hideTrapGroups, setHideTrapGroups] = useState(
    urlHideTrapGroups || (restoredNav?.flag("hideTrapGroups") ?? false),
  );
  const [vaultScope, setVaultScope] = useState<VaultScope>(restoredNav?.vaultScope ?? "all");
  const [includeChannels, setIncludeChannels] = useState<ChannelTagId[]>(restoredNav?.includeChannels ?? urlIncludeChannels);
  const [excludeChannels, setExcludeChannels] = useState<ChannelTagId[]>(restoredNav?.excludeChannels ?? urlExcludeChannels);
  const [onlyCheckin, setOnlyCheckin] = useState(restoredNav?.flag("onlyCheckin") ?? false);
  const [onlyOauth, setOnlyOauth] = useState(restoredNav?.flag("onlyOauth") ?? false);
  const [dedup, setDedup] = useState(restoredNav?.flag("dedup") ?? true);

  const [q, setQ] = useState(restoredNav?.q ?? "");
  const [page, setPage] = useState(restoredNav?.page ?? 1);

  const desktopMarket = useDesktopMarket();
  const [mobilePicksOpen, setMobilePicksOpen] = useState(true);
  const [mobileGuideOpen, setMobileGuideOpen] = useState(false);
  const listId = useId();
  const [expandedRow, setExpandedRow] = useState<{ domain: string; focus: MarketDetailFocus } | null>(null);
  const scrollAnchor = useRef<{ element: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (anchor?.element.isConnected) {
      const delta = anchor.element.getBoundingClientRect().top - anchor.top;
      if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    }
  }, [expandedRow]);

  const dq = useDebouncedValue(q.trim(), 220);
  const dMinPrice = useDebouncedValue(cleanNumParam(minPrice), 260);
  const dMaxPrice = useDebouncedValue(cleanNumParam(maxPrice), 260);
  const dMaxInput = useDebouncedValue(cleanNumParam(maxInput), 260);
  const dMaxOutput = useDebouncedValue(cleanNumParam(maxOutput), 260);
  const dMaxCache = useDebouncedValue(cleanNumParam(maxCache), 260);
  const dMaxTopup = useDebouncedValue(cleanNumParam(maxTopup), 260);

  const { data, isLoading, isFetching, isPlaceholderData, isError, error } = useQuery({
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
      onlyBonus,
      onlyStable99,
      onlyClean,
      onlyCache,
      onlyClaudeCode,
      onlyVerifiedRate,
      onlyHasSupport,
      onlyLowTrial,
      onlyModelVerified,
      onlyCapVerified,
      onlyAntiDowngrade,
      onlyLiveProbed,
      hideTrapGroups,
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
      fetchMarketWithTrust(
        {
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
          onlyBonus,
          onlyStable99,
          onlyClean,
          onlyCache,
          onlyClaudeCode,
          onlyVerifiedRate,
          onlyHasSupport,
          onlyLowTrial,
          onlyModelVerified,
          onlyCapVerified,
          channel: includeChannels.length > 0 ? includeChannels : undefined,
          excludeChannel: excludeChannels.length > 0 ? excludeChannels : undefined,
          onlyCheckin,
          onlyOauth,
          dedup,
          q: dq,
          page,
          pageSize: 20,
        },
        {
          onlyAntiDowngrade,
          onlyLiveProbed,
          hideTrapGroups,
        },
      ),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: (count, err) =>
      !(
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403 || err.status === 429 || err.code === "pagination_limit" || err.code === "auth_required")
      ) && count < 2,
  });

  const currentMarket = !isError && !isPlaceholderData ? data : undefined;
  useMarketNavigation(JSON.stringify({
    key: marketPath, model, tier, toolIntent, goalMode, quickTask, sort, dir, budget, lane, kind, page, q,
    minPrice, maxPrice, maxInput, maxOutput, maxCache, maxTopup,
    onlyVerified, onlyPartner, onlyFree, onlyBonus, onlyStable99, onlyClean, onlyCache, onlyClaudeCode, onlyVerifiedRate,
    onlyHasSupport, onlyLowTrial, onlyModelVerified, onlyCapVerified, onlyAntiDowngrade, onlyLiveProbed, hideTrapGroups, vaultScope, onlyCheckin, onlyOauth, dedup,
    includeChannels: includeChannels.join(","), excludeChannels: excludeChannels.join(","),
    showHiddenCosts, highlightZone, showLegend, corpusOpen, usageOpen, showAdvanced, watchOpen,
    comfortable: density === "comfortable", cards: viewMode === "cards",
  }), restoredNav?.scrollY, Boolean(currentMarket));

  const isPaginationLimit = isError && error instanceof ApiError && error.code === "pagination_limit";
  const isAuthRequired =
    isError && error instanceof ApiError && (error.status === 401 || error.code === "auth_required");
  const isAnonPreview = Boolean(data?.authGate?.required);

  const hasEliminatedInVault = useMemo(
    () => vault.some((v) => v.status === "paused" || (v.tag || "").includes("淘汰")),
    [vault],
  );

  const effectiveVaultScope: VaultScope = vault.length > 0 ? vaultScope : "all";

  const cycleVaultScope = () => {
    setVaultScope((prev) => {
      if (prev === "all") return "saved";
      if (prev === "saved") return hasEliminatedInVault ? "hide_eliminated" : "all";
      return "all";
    });
    setExpandedRow(null);
  };

  const visibleRows = useMemo(() => {
    const rows = data?.rows ?? [];
    if (effectiveVaultScope === "all") return rows;
    return rows.filter((row) => {
      const vb = getVaultRowBadge(vault, siteTokenMap, row.domain, row.siteToken);
      if (effectiveVaultScope === "saved") return Boolean(vb && vb.status !== "eliminated");
      return vb?.status !== "eliminated";
    });
  }, [data?.rows, effectiveVaultScope, vault, siteTokenMap]);

  const savedInput = useMemo(() => {
    if (!vaultDomainSet.size || !currentMarket) return null;
    let lowest: number | null = null;
    for (const row of currentMarket.rows) {
      const price = comparableInput(row);
      if (price == null || !isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken)) continue;
      if (lowest == null || price < lowest) lowest = price;
    }
    return lowest;
  }, [currentMarket, vaultDomainSet, vault, siteTokenMap]);

  const trialSites = useMemo(() => {
    if (!currentMarket) return [];
    const { rows, model: activeModel } = currentMarket;
    const seen = new Set<string>();
    return rows.filter((row) => {
      const id = (row.siteToken || row.domain).trim();
      if (!id.startsWith("rp_") && (!id.includes(".") || isMaskedDomain(id))) return false;
      if (row.isFlagged || row.curationTier === "tier3_caution" || row.quote.priceZone === "extreme-low-risk" || isRateGuarded(row.passport) ||
          row.activity24h === "idle_24h" || row.passport?.registrationEnabled === false ||
          marketShield(row, row.quote.modelSlug || activeModel.slug, activeModel.canonical).isAlert) return false;
      const key = siteTokenMap[id] || (!row.domain || isMaskedDomain(row.domain) ? id : row.domain.toLowerCase());
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => trialPriority(a) - trialPriority(b)).slice(0, 3).map((row) => ({
      domain: row.siteToken || row.domain, name: row.name, siteToken: row.siteToken,
      quoteContext: buildRowQuoteContext(row, activeModel.slug, activeModel.displayName),
    }));
  }, [currentMarket, siteTokenMap]);

  const mobileTop3Picks = useMemo(() => {
    if (desktopMarket || visibleRows.length < 2) return [];
    const activeSlug = data?.model.slug || model;
    const activeCanonical = data?.model.canonical;
    const isSafeCandidate = (row: MarketRow) =>
      !row.isFlagged &&
      row.verifLevel !== "L2!" &&
      !marketShield(row, row.quote.modelSlug || activeSlug, activeCanonical).isAlert;

    const pickedIds = new Set<string>();
    const out: Array<{
      siteId: string;
      tag: string;
      tagCls: string;
      name: string;
      fact: string;
      caution?: string;
    }> = [];

    const fmtCompactQuote = (row: MarketRow) => {
      if (row.quote.isFree) return "免费";
      if (row.quote.kind === "call" && row.quote.callCny != null && row.quote.callCny > 0) {
        return `${fmtMoney(row.quote.callCny)}/次`;
      }
      const inCny = comparableInput(row);
      if (inCny != null) return `入 ${fmtMoney(inCny)}`;
      return "";
    };

    // 1. 口碑大站：综合流量热度（Tranco Top）+ 建站年限 + 综合口碑分 + 30天在线 + 平台实测
    const safePool = visibleRows.filter(
      (r) => isSafeCandidate(r) && !isRowTrapGroup(r) && r.quote.priceZone !== "extreme-low-risk",
    );
    const bigSiteScore = (r: MarketRow): number => {
      let s = (Number.isFinite(r.score) ? r.score : 0) * 0.5;
      const tr = r.trafficRank;
      if (tr != null && tr > 0) {
        if (tr <= 50_000) s += 40;
        else if (tr <= 150_000) s += 32;
        else if (tr <= 500_000) s += 22;
        else if (tr <= 2_000_000) s += 12;
      }
      if (r.domainAgeDays != null && r.domainAgeDays >= 730) s += 16;
      else if (r.domainAgeDays != null && r.domainAgeDays >= 365) s += 8;
      if (r.uptime30d != null && r.uptime30d >= 99) s += 10;
      if (r.verifLevel === "L4+" || r.verifLevel === "L2+") s += 12;
      return s;
    };
    const stablePick = [...safePool].sort((a, b) => bigSiteScore(b) - bigSiteScore(a))[0];
    if (stablePick) {
      const id = stablePick.siteToken || stablePick.domain;
      pickedIds.add(id);
      const ageTag = fmtDomainAgeTag(stablePick.domainAgeDays);
      const hasBigTraffic =
        stablePick.trafficRank != null &&
        stablePick.trafficRank > 0 &&
        stablePick.trafficRank <= 2_000_000;
      const parts: string[] = [];
      if (hasBigTraffic) {
        parts.push(`Top ${fmtTrafficRank(stablePick.trafficRank!).replace(/名$/, "")}`);
      }
      if (ageTag && ageTag.isVeteran) {
        parts.push(ageTag.label);
      } else if (stablePick.uptime30d != null) {
        parts.push(`30天${stablePick.uptime30d}%`);
      }
      if (parts.length < 2 && Number.isFinite(stablePick.score) && stablePick.score > 0) {
        parts.push(`口碑${Math.round(stablePick.score)}`);
      }
      out.push({
        siteId: id,
        tag: "口碑大站",
        tagCls:
          "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75",
        name: stablePick.name || stablePick.domainMasked || stablePick.domain,
        fact: parts.slice(0, 2).join(" · ") || "高口碑稳健",
      });
    }

    // 2. 门槛最低：有赠金/免费或 ≤¥10 低起充
    const lowTrialPick = safePool
      .filter((r) => !pickedIds.has(r.siteToken || r.domain))
      .sort((a, b) => trialPriority(a) - trialPriority(b))
      .find((r) => trialPriority(r) <= 10);
    if (lowTrialPick) {
      const id = lowTrialPick.siteToken || lowTrialPick.domain;
      pickedIds.add(id);
      const { minAmt } = marketTrial(lowTrialPick);
      const offer = resolveBonusOffer({
        signupBonus: lowTrialPick.dossier?.signupBonus,
        checkinEnabled: hasDailyCheckin(lowTrialPick.dossier),
        hasFree: Boolean(lowTrialPick.hasFree || lowTrialPick.quote.isFree),
        isFreeQuote: isRowFreeQuote(lowTrialPick),
        trialBadge: lowTrialPick.trialBadge,
        noticeExcerpt: lowTrialPick.dossier?.noticeExcerpt,
      });
      const parts: string[] = [];
      if (offer?.label) parts.push(offer.label);
      else if (minAmt) parts.push(`¥${minAmt}起充`);
      const qTxt = fmtCompactQuote(lowTrialPick);
      if (qTxt) parts.push(qTxt);
      out.push({
        siteId: id,
        tag: "门槛最低",
        tagCls:
          "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75",
        name: lowTrialPick.name || lowTrialPick.domainMasked || lowTrialPick.domain,
        fact: parts.join(" · ") || "低起充试水",
      });
    }

    // 3. 报价最低：当前页公开报价最低（如实标注低价风险/未核实汇率）
    const priceCandidates = visibleRows
      .filter((r) => isSafeCandidate(r) && !pickedIds.has(r.siteToken || r.domain))
      .map((r) => {
        const val =
          r.quote.kind === "call"
            ? r.quote.callCny != null && r.quote.callCny > 0
              ? r.quote.callCny
              : null
            : comparableInput(r);
        return { row: r, val };
      })
      .filter((x): x is { row: MarketRow; val: number } => x.val != null && Number.isFinite(x.val) && x.val > 0)
      .sort((a, b) => a.val - b.val);
    const cheapestPick = priceCandidates[0]?.row;
    if (cheapestPick) {
      const id = cheapestPick.siteToken || cheapestPick.domain;
      pickedIds.add(id);
      const qTxt = fmtCompactQuote(cheapestPick);
      const caution =
        cheapestPick.quote.priceZone === "extreme-low-risk"
          ? "极低价需留意"
          : isRateGuarded(cheapestPick.passport)
            ? "汇率未核实"
            : undefined;
      out.push({
        siteId: id,
        tag: "报价最低",
        tagCls:
          "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/75",
        name: cheapestPick.name || cheapestPick.domainMasked || cheapestPick.domain,
        fact: qTxt || "公开低价",
        caution,
      });
    }

    return out;
  }, [desktopMarket, visibleRows, data?.model, model]);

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

  const updateCapVerified = (next: boolean) => {
    lastUrlCapVerifiedRef.current = next;
    setOnlyCapVerified(next);
    resetPage();
    const sp = new URLSearchParams(
      typeof window !== "undefined" ? window.location.search : searchStr,
    );
    if (next) {
      sp.set("cap", "1");
    } else {
      sp.delete("cap");
    }
    if (fromModelsCatalog) {
      sp.delete("model");
      const mqs = sp.toString();
      setLocation(`/model/${encodeURIComponent(model)}${mqs ? `?${mqs}` : ""}`, { replace: true });
    } else {
      const qs = sp.toString();
      setLocation(qs ? `/?${qs}` : "/", { replace: true });
    }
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
      const activeModelSlug = row.quote.modelSlug || data?.model.slug || model;
      appStore.openMiniBrowser(
        siteId,
        row.name,
        row.siteToken,
        false,
        buildRowQuoteContext(row, activeModelSlug, data?.model.displayName),
      );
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

  const toggleExpand = (domain: string, focus?: MarketDetailFocus) => {
    // Avoid a jump when switching away from an earlier, taller record above this one.
    if (expandedRow && expandedRow.domain !== domain) {
      const element = document.getElementById(`${listId}-record-${domain}`);
      if (element) scrollAnchor.current = { element, top: element.getBoundingClientRect().top };
    }
    setExpandedRow((prev) => prev?.domain === domain && (!focus || prev.focus === focus) ? null : { domain, focus: focus ?? "overview" });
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
    setOnlyBonus(false);
    setOnlyStable99(false);
    setOnlyClean(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
    setOnlyVerifiedRate(false);
    setOnlyHasSupport(false);
    setOnlyLowTrial(false);
    setOnlyModelVerified(false);
    setOnlyAntiDowngrade(false);
    setOnlyLiveProbed(false);
    setHideTrapGroups(false);
    setVaultScope("all");
    if (onlyCapVerified || urlCapVerified) {
      lastUrlCapVerifiedRef.current = false;
      setOnlyCapVerified(false);
      const sp = new URLSearchParams(
        searchStr || (typeof window !== "undefined" ? window.location.search : ""),
      );
      if (sp.has("cap")) {
        sp.delete("cap");
        if (fromModelsCatalog) {
          sp.delete("model");
          const mqs = sp.toString();
          setLocation(`/model/${encodeURIComponent(model)}${mqs ? `?${mqs}` : ""}`, { replace: true });
        } else {
          const qs = sp.toString();
          setLocation(qs ? `/?${qs}` : "/", { replace: true });
        }
      }
    }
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
    const client = INTENT_CLIENT[id];
    if (toolIntent === id) {
      setToolIntent(null);
      if (client) appStore.setPreferredClient(null);
      if (preset.requireAnthropic) setOnlyClaudeCode(false);
      resetPage();
      return;
    }
    if (client) appStore.setPreferredClient(client);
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
      selectScenePreset("all");
      return;
    }
    setGoalMode(id);
    selectScenePreset(preset.scene);
    if (!desktopMarket) {
      setShowHiddenCosts(false);
    }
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
          ? `参考估 ¥${minPrice.trim()}–¥${maxPrice.trim()}`
          : minPrice.trim()
            ? `参考估 ≥ ¥${minPrice.trim()}`
            : `参考估 ≤ ¥${maxPrice.trim()}`;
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
        label: `站内额度购入 ≤ ¥${maxTopup.trim()} / 美元额度`,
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
    (onlyFree ? 1 : 0) +
    (onlyBonus ? 1 : 0) +
    (onlyStable99 ? 1 : 0) +
    (onlyVerified ? 1 : 0) +
    (onlyVerifiedRate ? 1 : 0) +
    (onlyHasSupport ? 1 : 0) +
    (onlyLowTrial ? 1 : 0) +
    (onlyModelVerified ? 1 : 0) +
    (onlyCapVerified ? 1 : 0) +
    (onlyAntiDowngrade ? 1 : 0) +
    (onlyLiveProbed ? 1 : 0) +
    (hideTrapGroups ? 1 : 0);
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
          setQuickTask((task) => task === "free" ? null : task);
          resetPage();
        },
      });
    }
    if (onlyBonus) {
      chips.push({ key: "onlyBonus", label: "有赠金", clear: () => { setOnlyBonus(false); resetPage(); } });
    }
    if (onlyStable99) {
      chips.push({ key: "onlyStable99", label: "高稳 ≥99%", clear: () => { setOnlyStable99(false); resetPage(); } });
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
        label: "汇率已核实",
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
        label: "免费试用/低起充 ≤¥10",
        clear: () => {
          setOnlyLowTrial(false);
          resetPage();
        },
      });
    }
    if (onlyModelVerified) {
      chips.push({
        key: "onlyModelVerified",
        label: "本模型有实测",
        clear: () => {
          setOnlyModelVerified(false);
          resetPage();
        },
      });
    }
    if (onlyCapVerified) {
      chips.push({
        key: "onlyCapVerified",
        label: "已实测靠谱",
        clear: () => {
          updateCapVerified(false);
        },
      });
    }
    if (onlyAntiDowngrade) {
      chips.push({
        key: "onlyAntiDowngrade",
        label: "过防降智",
        clear: () => {
          setOnlyAntiDowngrade(false);
          resetPage();
        },
      });
    }
    if (onlyLiveProbed) {
      chips.push({
        key: "onlyLiveProbed",
        label: "已实压验真",
        clear: () => {
          setOnlyLiveProbed(false);
          resetPage();
        },
      });
    }
    if (hideTrapGroups) {
      chips.push({
        key: "hideTrapGroups",
        label: "剔除混池/逆向",
        clear: () => {
          setHideTrapGroups(false);
          resetPage();
        },
      });
    }
    if (effectiveVaultScope !== "all") {
      chips.push({
        key: "vaultScope",
        label: effectiveVaultScope === "saved" ? "我的主力/备选" : "隐藏已淘汰",
        clear: () => {
          setVaultScope("all");
          setExpandedRow(null);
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
    onlyBonus,
    onlyStable99,
    onlyPartner,
    highlightZone,
    onlyVerifiedRate,
    onlyHasSupport,
    onlyLowTrial,
    onlyModelVerified,
    onlyCapVerified,
    onlyAntiDowngrade,
    onlyLiveProbed,
    hideTrapGroups,
    effectiveVaultScope,
    fromModelsCatalog,
    model,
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

  usePageSeo({
    title: fromModelsCatalog
      ? `${activeDisplayName} 中转站比价 · 每百万 Token 单价与稳定性 | AI中转站比价`
      : "AI中转站比价 · 按模型对比真实单价、稳定性与起充门槛",
    description: fromModelsCatalog
      ? `对比 ${activeDisplayName}（${activeCanonical}）在各 AI API 中转站的真实输入、输出与缓存读取每百万 Token 单价、稳定性与起充门槛。`
      : "按模型对比全网 AI API 中转站真实输入、输出与缓存读取每百万 Token 单价、稳定性与起充门槛，帮你挑便宜又稳的站。",
    canonicalPath: fromModelsCatalog ? `/model/${encodeURIComponent(model)}` : "/",
  });

  const corpus = data?.corpus;
  const totalModelsCount = corpus?.totalModels ?? data?.families?.find((f) => f.id === "all")?.count ?? null;
  const isCompact = density === "compact";
  const pageSize = data?.pagination.pageSize ?? 20;
  const pageOffset = ((data?.pagination.page ?? page) - 1) * pageSize;
  const tableColSpan = showHiddenCosts ? 8 : 7;

  const stationDisclosure = (row: MarketRowTruthed, view: "desktop" | "mobile" | "tile") => {
    const siteId = row.siteToken || row.domain;
    const active = view === "tile" || (view === "desktop") === desktopMarket;
    const controls = `${listId}-${view}-${siteId}`;
    const expanded = expandedRow?.domain === siteId;
    const focus = expanded ? expandedRow.focus : undefined;
    const onToggle = () => toggleExpand(siteId);
    const truth = readRowTruth(row);
    const modelSlug = row.quote.modelSlug || data?.model.slug || model;
    const shield = marketShield(row, modelSlug, data?.model.canonical);
    const trustBadge = formatRowTrustBadge(readRowTrustLayer(row));
    const preview = () => appStore.openMiniBrowser(siteId, row.name, row.siteToken, false, buildRowQuoteContext(row, modelSlug, data?.model.displayName));
    return {
      controls, expanded, focus, preview,
      record: {
        id: active ? `${listId}-record-${siteId}` : undefined,
        onClick: (event: MouseEvent<HTMLElement>) => { if (isRecordClick(event)) onToggle(); },
      },
      inlineAction: { controls, expanded, onToggle },
      toggle: (
        <button
          type="button"
          id={`${controls}-toggle`}
          aria-expanded={expanded}
          aria-controls={controls}
          aria-label={`${expanded ? "收起" : "展开"}${row.name || row.domain}详情`}
          onClick={onToggle}
          className="inline-flex min-h-8 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 md:min-h-[26px]"
        >
          {expanded ? "收起" : "详情"} <ChevronDown className={`h-3 w-3 ${expanded ? "rotate-180" : ""}`} />
        </button>
      ),
      stability: (() => {
        const p = row.liveBench?.probe;
        const slugL = modelSlug.toLowerCase();
        const prefFam: ParrotFamilyTab | null = slugL.includes("deepseek")
          ? "ds"
          : slugL.includes("claude")
            ? "claude"
            : slugL.includes("gpt") || slugL.includes("codex")
              ? "gpt"
              : null;
        if (p && p.n7d >= 6) {
          const pCur =
            prefFam === "ds" ? p.pDs : prefFam === "claude" ? p.pClaude : prefFam === "gpt" ? p.pGpt : null;
          const parrotBadges: Array<{ lbl: string; pass: number; tot: number }> = [];
          if (pCur) {
            parrotBadges.push({
              lbl: prefFam === "ds" ? "DS" : prefFam === "claude" ? "C" : "G",
              pass: pCur.pass,
              tot: pCur.tot,
            });
          }
          if (p.pGpt && prefFam !== "gpt") parrotBadges.push({ lbl: "G", pass: p.pGpt.pass, tot: p.pGpt.tot });
          if (p.pClaude && prefFam !== "claude") parrotBadges.push({ lbl: "C", pass: p.pClaude.pass, tot: p.pClaude.tot });
          if (p.pDs && prefFam !== "ds" && parrotBadges.length < 2) {
            parrotBadges.push({ lbl: "DS", pass: p.pDs.pass, tot: p.pDs.tot });
          }

          const liveCachePct =
            prefFam === "ds"
              ? p.cacheDs
              : prefFam === "gpt"
                ? p.cacheGpt
                : prefFam === "claude"
                  ? p.cacheClaude
                  : undefined;
          const fallbackCachePct =
            liveCachePct == null
              ? p.cacheClaude ?? p.cacheGpt ?? p.cacheDs ?? undefined
              : undefined;
          const displayCachePct = liveCachePct ?? fallbackCachePct;
          const primaryParrot = parrotBadges[0] ?? null;
          const parrotFullSummary = parrotBadges.map((b) => `${b.lbl} ${b.pass}/${b.tot}`).join(" · ");
          const probeLine1Tip = [
            `本站真 Key 实测 · 7日可用率 ${fmtBenchPct(p.sr7d)}%（${p.n7d}次）`,
            `最近首字 ${fmtBenchLatency(p.ttftLast)} · 7日均 ${fmtBenchLatency(p.ttftAvg)}`,
            p.tps != null ? `流式速度 ${p.tps} TPS` : "",
            p.hhmm ? `最近采样 ${p.hhmm}` : "",
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <div className="min-w-0 space-y-1 tnum">
              {/* Line 1: Live status dot + 7d success rate + count + 10-bar strip + TPS */}
              <div
                className="flex h-[20px] items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11.5px] leading-[20px]"
                title={probeLine1Tip}
              >
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-slate-900 dark:text-white">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      p.sr7d >= 95 ? "bg-emerald-500" : p.sr7d >= 80 ? "bg-amber-400" : "bg-rose-500"
                    }`}
                    aria-hidden="true"
                  />
                  7日 {fmtBenchPct(p.sr7d)}%
                </span>
                <span className="shrink-0 text-[10.5px] text-slate-400 dark:text-slate-500">
                  {p.n7d}次
                </span>
                <MiniBenchStatusStrip bars={p.bars} totalSlots={10} mode="heartbeat" barClassName="h-2.5 w-[2.5px]" />
                {p.tps != null && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] font-semibold text-slate-700 dark:text-slate-200">
                    <Zap className="h-[10.5px] w-[10.5px] shrink-0 text-amber-500" />
                    {p.tps} TPS
                  </span>
                )}
              </div>

              {/* Line 2: First token + measured cache hit rate + clickable Parrot test evidence */}
              <div className="flex h-[18px] items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] leading-[18px] text-slate-500 dark:text-slate-400">
                <span
                  className="inline-flex shrink-0 items-center gap-0.5"
                  title={`最近首字 ${fmtBenchLatency(p.ttftLast)} · 7日均 ${fmtBenchLatency(p.ttftAvg)}${p.hhmm ? ` · 采样 ${p.hhmm}` : ""}`}
                >
                  <Timer className="h-[10.5px] w-[10.5px] shrink-0 text-slate-400 dark:text-slate-500" />
                  首字 {fmtBenchLatency(p.ttftLast)}
                </span>
                {displayCachePct != null && (
                  <>
                    <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400"
                      title={`双轮同前缀第 2 轮实测缓存命中率 ${displayCachePct.toFixed(1)}%`}
                    >
                      <Database className="h-[10px] w-[10px] shrink-0 text-emerald-600/80 dark:text-emerald-400/80" />
                      缓存{displayCachePct.toFixed(0)}%
                    </span>
                  </>
                )}
                {primaryParrot && (
                  <>
                    <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setParrotTarget({
                          name: row.name,
                          domain: row.domain,
                          domainMasked: row.domainMasked,
                          siteToken: row.siteToken,
                          liveBench: row.liveBench!,
                          preferredFamily: prefFam,
                        });
                      }}
                      title={`点击查看 12 轮模型指纹·鹦鹉测试逐轮采样回执（${parrotFullSummary}）`}
                      className="inline-flex min-w-0 items-center gap-0.5 truncate rounded bg-emerald-50/90 px-1.5 py-px text-[10px] font-semibold leading-tight text-emerald-800 ring-1 ring-emerald-200/70 transition-colors hover:bg-emerald-100 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70"
                    >
                      <ParrotMicroLogo />
                      <span className="font-mono">
                        {primaryParrot.pass}/{primaryParrot.tot}
                      </span>
                      <ChevronRight className="h-2.5 w-2.5 shrink-0" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        }

        return (
          <div className="min-w-0">
            <StabilityMeter
              scope="model"
              marketObservation
              compact
              modelSlug={modelSlug}
              modelVerifLevel={row.modelVerif?.level}
              modelVerdict={row.modelVerif?.verdict}
              uptime30d={row.uptime30d}
              uptime7d={row.dossier?.overallStability?.uptime7d}
              stableDays={row.dossier?.overallStability?.stableDays}
              medianMs={row.medianMs}
              p90Ms={row.p90Ms}
              hbStrip={row.hbStrip}
              fetchedAt={row.quote.fetchedAt}
              cacheCoverage={row.cacheCoverage}
              verifReports={row.verifReports}
              hasStatusPage={row.passport?.hasStatusPage}
              statusPageMeta={row.dossier?.statusPageMeta}
              publicTelemetry={row.publicTelemetry}
              activity24h={row.activity24h}
              peakHint={resolveStabilityPeakHint(row.intelSignals)}
              capability={row.intelSignals?.capability}
              onOpenVerifReport={() => toggleExpand(siteId, "verif")}
              truth={truth}
            />
            {view !== "desktop" && trustBadge && (
              <div className="mt-1 flex items-center">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpand(siteId, "overview");
                  }}
                  title={trustBadge.title}
                  className={`inline-flex max-w-full items-center gap-0.5 truncate rounded px-1.5 py-[0.5px] text-[10px] font-semibold leading-tight ring-1 transition-colors tnum ${
                    trustBadge.tone === "danger"
                      ? "bg-rose-50 text-rose-700 ring-rose-200/90 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80"
                      : trustBadge.tone === "pass"
                        ? "bg-emerald-50 text-emerald-700 ring-emerald-200/85 hover:bg-emerald-100 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/75"
                        : "bg-blue-50 text-blue-700 ring-blue-200/80 hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300 dark:ring-blue-800/75"
                  }`}
                >
                  {trustBadge.tone === "danger" ? (
                    <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                  ) : trustBadge.tone === "pass" ? (
                    <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                  ) : null}
                  <span className="truncate">{trustBadge.label}</span>
                </button>
              </div>
            )}
          </div>
        );
      })(),
      evidence: (
        <P0TrialAndPitfallCell
          row={row}
          shield={shield}
          verifOpen={focus === "verif"}
          onOpenVerif={() => toggleExpand(siteId, "verif")}
        />
      ),
      details: active && focus && data ? (
        <MarketStationDetails
          key={siteId} row={row} model={data.model} focus={focus} onTagClick={handleQuickChannelClick}
          onPreview={preview} onOutbound={() => void handleRowOutbound(row)} playgroundHref={buildMarketPlaygroundHref(row, modelSlug)}
          onClose={() => {
            setExpandedRow(null);
            document.getElementById(`${controls}-toggle`)?.focus({ preventScroll: true });
          }}
        />
      ) : null,
    };
  };

  const renderQuickToggles = (visibilityCls: string) => (
    <>
      <button
        type="button"
        onClick={() => {
          setOnlyModelVerified((v) => !v);
          resetPage();
        }}
        aria-pressed={onlyModelVerified}
        title="仅看当前模型有通过记录的站点，覆盖范围见验证证据"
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
        <span>本模型有实测</span>
        {(data?.curationSummary?.modelVerifiedCount ?? 0) > 0 && (
          <span className={`text-[10px] ${onlyModelVerified ? "text-emerald-100" : "text-slate-400"}`}>
            {data!.curationSummary!.modelVerifiedCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => { setOnlyStable99((v) => !v); resetPage(); }}
        aria-pressed={onlyStable99}
        title="近 30 天网站可达率 ≥99%，且至少 8 次巡检样本；站级指标，不代表单模型可用"
        className={`${visibilityCls} shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors tnum ${
          onlyStable99
            ? "border-emerald-600 bg-emerald-600 font-semibold text-white"
            : "border-slate-200/90 bg-white text-slate-700 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        }`}
      >
        高稳 ≥99%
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

      {/* Ultra-Compact Top Command Bar */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5 sm:gap-y-2">
        <div className="min-w-0 max-w-full space-y-0.5">
          <div className="flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            <h1
              className={`text-[20px] sm:text-[22px] font-semibold leading-tight text-slate-900 dark:text-white ${
                fromModelsCatalog ? "break-words" : "whitespace-nowrap"
              }`}
            >
              {fromModelsCatalog ? `${activeDisplayName} 中转站比价` : "中转站比价"}
            </h1>

            {corpus && (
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
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  已收录 {corpus.totalIndexed.toLocaleString()} 站
                </span>
                <span className="text-slate-400">
                  · {corpus.pricedStations.toLocaleString()} 公开比价
                </span>
                <span className="hidden md:inline text-slate-400">
                  · {corpus.totalModels.toLocaleString()} 模型
                </span>
                {corpusOpen ? <ChevronUp className="h-3 w-3 opacity-70" /> : <ChevronDown className="h-3 w-3 opacity-70" />}
              </button>
            )}
          </div>

          <p className="text-[12px] leading-snug text-slate-500 dark:text-slate-400">
            {fromModelsCatalog
              ? `对比 ${activeDisplayName} 在各站的输入/输出/缓存单价、稳定性与起充门槛`
              : "按模型对比真实输入/输出/缓存单价、稳定性与起充门槛"}
            {!corpus && data?.updatedAt ? ` · 快照入库 ${formatRelativeTime(data.updatedAt)}` : ""}
          </p>
        </div>

        {/* Selection view switcher and on-demand legend */}
        <div className="rp-no-print flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
          <SelectionSubNav className="w-full sm:w-auto" />

          <button
            type="button"
            onClick={() => setShowLegend((v) => !v)}
            aria-expanded={showLegend}
            className={`hidden sm:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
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
            {(corpus.gatewayWithGroups ?? 0) > 0 && (
              <>
                <span className="text-slate-200 dark:text-slate-700">|</span>
                <Link href="/stations?tier=gateway" className="hover:text-cyan-600 dark:hover:text-cyan-400">
                  闭源实采倍率 <strong className="font-semibold text-cyan-700 dark:text-cyan-400">{(corpus.gatewayWithGroups ?? 0).toLocaleString()}</strong>
                </Link>
              </>
            )}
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
            {data?.updatedAt && <span>报价快照入库于 {formatRelativeTime(data.updatedAt)}</span>}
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
              选站指南 · 选模型与用法 → 对比报价和历史稳定性 → 展开站点查看验证证据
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
              <div className="font-semibold text-slate-800 dark:text-slate-100">本模型报价 · 折算依据</div>
              <div className="text-slate-500 dark:text-slate-400">
                按充值系数和分组倍率折算公开报价，未必等于实际扣费。展开详情可核对折算依据、分组和缓存价。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">严选 / 常规 / 观察</div>
              <div className="text-slate-500 dark:text-slate-400">
                分层依据包括收录的测试记录、站点巡检、分组和起充门槛。严选不保证当前可用，自然排名零商业加权。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">站点历史可达率</div>
              <div className="text-slate-500 dark:text-slate-400">
                可达率是 30 天站级历史统计，摘要格数不是巡检次数。站点响应不代表当前模型可用。
              </div>
            </div>
            <div className="rounded-lg bg-white/85 px-2.5 py-1.5 ring-1 ring-slate-200/70 dark:bg-slate-900/80 dark:ring-slate-800">
              <div className="font-semibold text-slate-800 dark:text-slate-100">验证证据</div>
              <div className="text-slate-500 dark:text-slate-400">
                点击站点查看报告的型号、分组、来源和时间。协议声明不能证明模型身份；有 Key 时可主动测试。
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
      <div className="pt-2">
      <div className="md:relative md:rounded-2xl md:border md:border-slate-200/90 md:bg-white md:shadow-xs md:dark:border-slate-800 md:dark:bg-slate-900">
        <div className="relative overflow-visible rounded-2xl border border-slate-200/90 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900 md:rounded-none md:border-0 md:shadow-none">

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
          modelTraffic={currentMarket?.model?.traffic}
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

        {/* ═══ CLEAN LAYER 1 CONTROL TOOLBAR (Progressive Disclosure: Sort + Usage | Search + Filter Drawer + View) ═══ */}
        <div className="rp-no-print flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3 sm:px-4 py-2 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="rp-no-scrollbar flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto">
            {/* Primary Sort Segmented Control */}
            <div className="inline-flex shrink-0 rounded-lg bg-slate-100/90 p-0.5 text-[11.5px] dark:bg-slate-800/90">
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
                  className={`whitespace-nowrap rounded-md px-1.5 py-1 font-medium transition-colors lg:px-2.5 ${
                    sort === k
                      ? "bg-white font-semibold text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  }`}
                >
                  {lbl}
                  {sort === k ? (dir === "asc" ? "↑" : "↓") : ""}
                </button>
              ))}
            </div>

            {/* Progressive-disclosure trigger for Tool × Goal shortcuts (desktop; mobile uses model-locked bar) */}
            <button
              type="button"
              onClick={() => setUsageOpen((v) => !v)}
              aria-expanded={usageOpen}
              title="按你的开发工具（Claude Code / Codex / Cursor / 生图）与目标一键配好选站条件"
              className={`hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                usageOpen || toolIntent || goalMode
                  ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <Terminal className="hidden h-3 w-3 shrink-0 text-slate-400 lg:block" />
              <span>
                {!usageOpen && preferredClient
                  ? `按用法 · ${CLIENT_LABEL[preferredClient]}`
                  : getToolIntentPreset(toolIntent)?.label ?? getGoalModePreset(goalMode)?.label ?? "按用法"}
              </span>
              {usageOpen ? <ChevronUp className="h-3 w-3 opacity-70" /> : <ChevronDown className="h-3 w-3 opacity-70" />}
            </button>

            {trialSites.length >= 2 && (
              <button
                type="button"
                onClick={() => appStore.openMultiWorkspace(trialSites)}
                title={`优先免试和低起充，同屏打开 ${trialSites.length} 家：${trialSites.map((site) => site.name).join("、")}`}
                className="hidden md:inline-flex shrink-0 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white"
              >
                3窗试水
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setOnlyAntiDowngrade((v) => !v);
                resetPage();
              }}
              aria-pressed={onlyAntiDowngrade}
              title="只看已通过真调防降智测试的满血站点"
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors tnum ${
                onlyAntiDowngrade
                  ? "border-emerald-600 bg-emerald-600 font-semibold text-white shadow-2xs"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span>过防降智</span>
              {(data?.trustSummary?.antiDowngradePassCount ?? 0) > 0 && (
                <span className={`text-[10px] ${onlyAntiDowngrade ? "text-emerald-100" : "text-slate-400"}`}>
                  {data!.trustSummary!.antiDowngradePassCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setOnlyLiveProbed((v) => !v);
                resetPage();
              }}
              aria-pressed={onlyLiveProbed}
              title="只看已完成实压验真或实充深测的站点"
              className={`hidden xl:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors tnum ${
                onlyLiveProbed
                  ? "border-blue-600 bg-blue-600 font-semibold text-white shadow-2xs"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span>已实压验真</span>
              {(data?.trustSummary?.liveProbedCount ?? 0) > 0 && (
                <span className={`text-[10px] ${onlyLiveProbed ? "text-blue-100" : "text-slate-400"}`}>
                  {data!.trustSummary!.liveProbedCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setHideTrapGroups((v) => !v);
                resetPage();
              }}
              aria-pressed={hideTrapGroups}
              title="隐藏 Kiro / AWS-Q / 降智 / 逆向等低价混池分组"
              className={`hidden 2xl:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors ${
                hideTrapGroups
                  ? "border-indigo-600 bg-indigo-600 font-semibold text-white shadow-2xs"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span>剔除混池/逆向</span>
            </button>

            {vault.length > 0 && (
              <button
                type="button"
                onClick={cycleVaultScope}
                aria-pressed={effectiveVaultScope !== "all"}
                title={
                  effectiveVaultScope === "all"
                    ? "点击切换：只看我的主力/备选站点"
                    : effectiveVaultScope === "saved"
                      ? hasEliminatedInVault
                        ? "当前只看我的主力/备选，再点切换为「隐藏已淘汰」"
                        : "当前只看我的主力/备选，再点恢复全部"
                      : "当前已隐藏我淘汰的站点，再点恢复全部"
                }
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors ${
                  effectiveVaultScope === "saved"
                    ? "border-amber-500 bg-amber-500 font-semibold text-white shadow-2xs"
                    : effectiveVaultScope === "hide_eliminated"
                      ? "border-slate-700 bg-slate-800 font-semibold text-white shadow-2xs dark:border-slate-500 dark:bg-slate-200 dark:text-slate-900"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-amber-300 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                <span>
                  {effectiveVaultScope === "saved"
                    ? "我的主力/备选"
                    : effectiveVaultScope === "hide_eliminated"
                      ? "隐藏已淘汰"
                      : "我的站库"}
                </span>
              </button>
            )}

            {tier !== "all" && (
              <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800">
                <span>{tier === "tier1" ? "仅严选" : tier === "tier2" ? "已收录" : "观察池"}</span>
                <button
                  type="button"
                  onClick={() => selectCurationTier("all")}
                  aria-label="清除分层筛选"
                  className="hover:text-rose-600"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <div className="flex w-full sm:w-auto items-center gap-1.5 shrink-0">
            {/* Station Search — spacious standard Input with instant clear button */}
            <div className="relative flex-1 sm:flex-none sm:w-52 lg:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <Input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="搜站名 / 域名..."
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

            {/* Unified Progressive-Disclosure Filter Drawer Toggle */}
            {(() => {
              const drawerBadgeCount =
                activeFilterCount +
                (tier !== "all" ? 1 : 0) +
                (scenePreset !== "all" ? 1 : 0);
              return (
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  aria-expanded={showAdvanced}
                  className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors ${
                    showAdvanced || drawerBadgeCount > 0
                      ? "border-blue-300 bg-blue-50/90 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                      : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  }`}
                  title="展开使用场景、严选分层、一票否决、价格区间与渠道筛选"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>筛选</span>
                  {drawerBadgeCount > 0 && (
                    <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold text-white tnum">
                      {drawerBadgeCount}
                    </span>
                  )}
                  {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              );
            })()}

            {/* View Mode Toggle (desktop only; mobile always uses native mobile card list) */}
            <div
              className="hidden md:inline-flex h-8 shrink-0 items-center rounded-lg bg-slate-100/90 p-0.5 text-[11px] dark:bg-slate-800/90"
              title="切换列表视图与卡片视图"
            >
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="列表视图"
                title="列表视图"
                className={`inline-flex h-7 items-center gap-0.5 whitespace-nowrap rounded-md px-2 font-medium transition-colors ${
                  viewMode === "table"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                aria-label="卡片视图"
                title="卡片视图"
                className={`inline-flex h-7 items-center gap-0.5 whitespace-nowrap rounded-md px-2 font-medium transition-colors ${
                  viewMode === "cards"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Visual Price-Zone Distribution Bar + Calm Scene Switcher (desktop; mobile keeps compact model-locked guide) */}
        {sceneFilterCounts && (
          <div
            aria-label="价格带分布与场景范围"
            className="rp-no-print hidden md:flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-white px-3 sm:px-4 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-400 tnum"
          >
            {data?.priceZoneCounts ? (
              <PriceZoneDistributionBar
                counts={data.priceZoneCounts}
                highlightZone={highlightZone}
                onSelectZone={handleZonePillClick}
              />
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                <Layers className="h-3 w-3 text-blue-500" />
                {getSceneDisplayLabel(scenePreset)}
              </span>
            )}

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {getSceneDisplayLabel(scenePreset)}
                {sceneFilterCounts.visible != null && (
                  <>
                    {" · "}
                    <strong className="font-semibold text-slate-800 dark:text-slate-100">
                      {sceneFilterCounts.visible.toLocaleString("zh-CN")}
                    </strong>
                    家
                  </>
                )}
              </span>
              {scenePreset === "all" ? (
                <button
                  type="button"
                  onClick={() => selectScenePreset("personal")}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <span>切至个人性价比</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => selectScenePreset("all")}
                  title={`展开全部场景（含极低/免费 ${sceneFilterCounts.personalExcludedZones} 家）`}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <span>看全部 {sceneFilterCounts.allPool.toLocaleString("zh-CN")} 家</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              )}
            </div>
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

        {data?.priceShield && (data.priceShield.shieldedCount > 0 || (data.priceShield.lowPriceWatchCount ?? 0) > 0) && (
          <PriceShieldBanner
            compact
            watchOnly
            priceShield={data.priceShield}
            maskedPreviewRows={data.maskedPreviewRows}
            open={watchOpen}
            onOpenChange={setWatchOpen}
          />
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
            {/* Section 0: 严选分层 · 快速筛选 · 低价观察池（默认隐藏，保持表头清爽） */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="shrink-0 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  质量分层
                </span>
                {(() => {
                  const cs = data?.curationSummary;
                  const allCount = cs
                    ? cs.tier1Count + cs.tier2Count + cs.tier3Count
                    : (data?.pagination.total ?? null);
                  return (
                    <div
                      className="inline-flex shrink-0 items-center rounded-lg bg-slate-100/90 p-0.5 tnum dark:bg-slate-800/90"
                      role="tablist"
                      aria-label="三层严选池筛选"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tier === "all"}
                        onClick={() => selectCurationTier("all")}
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                          tier === "all"
                            ? "bg-white font-semibold text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                            : "font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400"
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
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                          tier === "tier1"
                            ? "bg-emerald-600 font-semibold text-white shadow-2xs"
                            : "font-medium text-slate-500 hover:text-emerald-700 dark:text-slate-400"
                        }`}
                      >
                        <CheckCircle2 className={`h-3 w-3 shrink-0 ${tier === "tier1" ? "text-white" : "text-emerald-500"}`} />
                        <span>严选</span>
                        {cs && <span className="text-[10px] opacity-75">{cs.tier1Count}</span>}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tier === "tier2"}
                        onClick={() => selectCurationTier("tier2")}
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                          tier === "tier2"
                            ? "bg-blue-600 font-semibold text-white shadow-2xs"
                            : "font-medium text-slate-500 hover:text-blue-700 dark:text-slate-400"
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
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                          tier === "tier3"
                            ? "bg-amber-600 font-semibold text-white shadow-2xs"
                            : "font-medium text-slate-500 hover:text-amber-700 dark:text-slate-400"
                        }`}
                      >
                        <AlertTriangle className={`h-3 w-3 shrink-0 ${tier === "tier3" ? "text-white" : "text-amber-500"}`} />
                        <span>观察</span>
                        {cs && <span className="text-[10px] opacity-75">{cs.tier3Count}</span>}
                      </button>
                    </div>
                  );
                })()}
                {renderQuickToggles("inline-flex")}
                <LowRiskWatchTrigger
                  priceShield={data?.priceShield}
                  open={watchOpen}
                  onToggle={() => setWatchOpen((v) => !v)}
                />
              </div>
              <button
                type="button"
                onClick={() => setShowAdvanced(false)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <ChevronUp className="h-3 w-3" />
                <span>收起</span>
              </button>
            </div>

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
                  title="仅保留充值汇率已实测或经公告、多方信息交叉确认的站点"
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
                  <span>汇率已核实</span>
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
                    setQuickTask((task) => task === "free" ? null : task);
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
                  aria-pressed={onlyBonus}
                  onClick={() => { setOnlyBonus((v) => !v); resetPage(); }}
                  title="含平台实测注册赠金或站方标称新用户试用额度，不含仅支持每日签到的站点"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    onlyBonus
                      ? "border-amber-500 bg-amber-600 text-white"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-amber-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyBonus ? <Check className="h-2.5 w-2.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-amber-500/70" />}
                  <span>有赠金</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyAntiDowngrade}
                  onClick={() => { setOnlyAntiDowngrade((v) => !v); resetPage(); }}
                  title="只看已通过真调防降智测试的满血站点"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors tnum ${
                    onlyAntiDowngrade
                      ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyAntiDowngrade ? <Check className="h-2.5 w-2.5 shrink-0" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/75" />}
                  <span>过防降智</span>
                  {(data?.trustSummary?.antiDowngradePassCount ?? 0) > 0 && (
                    <span className="text-[10px] opacity-80">({data!.trustSummary!.antiDowngradePassCount})</span>
                  )}
                </button>

                <button
                  type="button"
                  aria-pressed={onlyLiveProbed}
                  onClick={() => { setOnlyLiveProbed((v) => !v); resetPage(); }}
                  title="只看已完成实压验真或实充深测的站点"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors tnum ${
                    onlyLiveProbed
                      ? "border-blue-500 bg-blue-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyLiveProbed ? <Check className="h-2.5 w-2.5 shrink-0" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500/75" />}
                  <span>已实压验真</span>
                  {(data?.trustSummary?.liveProbedCount ?? 0) > 0 && (
                    <span className="text-[10px] opacity-80">({data!.trustSummary!.liveProbedCount})</span>
                  )}
                </button>

                <button
                  type="button"
                  aria-pressed={hideTrapGroups}
                  onClick={() => { setHideTrapGroups((v) => !v); resetPage(); }}
                  title="隐藏 Kiro / AWS-Q / 降智 / 逆向等低价混池分组"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    hideTrapGroups
                      ? "border-indigo-500 bg-indigo-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {hideTrapGroups ? <Check className="h-2.5 w-2.5 shrink-0" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500/70" />}
                  <span>剔除混池/逆向</span>
                </button>

                <button
                  type="button"
                  aria-pressed={onlyCapVerified}
                  onClick={() => updateCapVerified(!onlyCapVerified)}
                  title="平台真号测过，扣费与稳定性均正常"
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors tnum ${
                    onlyCapVerified
                      ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs"
                      : "border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  {onlyCapVerified ? <Check className="h-2.5 w-2.5 shrink-0" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/75" />}
                  <span>已实测靠谱</span>
                  {(data?.probeHighlights?.modelCapVerified ?? 0) > 0 && (
                    <span className="text-[10px] opacity-80">({data!.probeHighlights!.modelCapVerified})</span>
                  )}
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
                  <span>本模型有实测</span>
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
                      setOnlyFree(false);
                      setQuickTask((task) => task === "free" ? null : task);
                      setOnlyBonus(false);
                      setOnlyStable99(false);
                      setOnlyVerified(false);
                      setOnlyVerifiedRate(false);
                      setOnlyHasSupport(false);
                      setOnlyLowTrial(false);
                      setOnlyModelVerified(false);
                      setOnlyAntiDowngrade(false);
                      setOnlyLiveProbed(false);
                      setHideTrapGroups(false);
                      if (onlyCapVerified || urlCapVerified) {
                        updateCapVerified(false);
                      } else {
                        resetPage();
                      }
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

            {/* Section 3: 单价上限、折扣与站内额度购入价 */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  按量单价上限、官网折扣与站内额度折算
                </span>
                <div className="flex items-center gap-2">
                  <select
                    value={budget}
                    onChange={(e) => {
                      setBudget(e.target.value);
                      resetPage();
                    }}
                    aria-label="按官网折扣筛选"
                    className="rounded-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11.5px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="">不限折扣</option>
                    <option value="d30">省 70%+</option>
                    <option value="d50">省 50%+</option>
                  </select>
                  <span className="hidden sm:inline text-[11px] text-slate-400">
                    输入/输出/缓存单价单位：人民币每百万 Token
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 tnum">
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
                    <span>每美元站内额度的人民币成本</span>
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

          {viewMode === "table" || !desktopMarket ? (
            <>
              {/* Desktop 7-Column Table (100% features preserved, table-auto prevents hidden-col 0px theft & right void) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/45 dark:text-slate-400">
                    <th className="w-8 py-2.5 pl-2.5 pr-1 text-center">#</th>
                    <th
                      aria-sort={sort === "score" ? (dir === "asc" ? "ascending" : "descending") : "none"}
                      className="w-[200px] max-w-[216px] py-2.5 px-2 xl:w-[232px] xl:max-w-[248px]"
                    >
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        <Globe className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                        <span>站点</span>
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="score"
                          label="综合分"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title={`按算法综合分排序（${PARTNER_TIER_ZERO_WEIGHT_NOTE}）`}
                        />
                      </div>
                    </th>
                    <th
                      aria-sort={["price", "input", "output", "cache"].includes(sort) ? (dir === "asc" ? "ascending" : "descending") : "none"}
                      className="w-[216px] py-2.5 px-2 xl:w-[236px]"
                    >
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 mr-0.5">
                          <Coins className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                          单价(¥/百万)
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="每百万 Token 公开报价、相对官网折扣、充值汇率与主力优选倍率；展开查看完整输入/输出/缓存与官网对照表"
                          >
                            <HelpCircle className="h-3 w-3" />
                          </span>
                        </span>
                        <SortBtn field="input" label="入" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按输入单价排序（¥/百万）" />
                        <SortBtn field="output" label="出" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按输出单价排序（¥/百万）" />
                        <SortBtn field="cache" label="缓" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按缓存单价排序（¥/百万）" />
                      </div>
                    </th>

                    <th
                      aria-sort={["uptime", "speed"].includes(sort) ? (dir === "asc" ? "ascending" : "descending") : "none"}
                      className="w-[222px] max-w-[238px] py-2.5 px-2 xl:w-[248px] xl:max-w-[264px]"
                    >
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 mr-0.5">
                          <Activity className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                          站点 · 模型稳定性
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="第一行：7日实测/30天可达与实时流速；第二行：首字延迟、实测缓存命中率及 12 轮鹦鹉指纹测试"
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
                          title="按近 30 天网站可达率排序"
                        />
                        <SortBtn
                          field="speed"
                          label="响应"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按响应延迟排序"
                        />
                      </div>
                    </th>
                    <th className="w-[178px] max-w-[192px] py-2.5 px-2 xl:w-[192px] xl:max-w-[206px]">
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        <Gift className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                        <span>赠金 · 起充 · 支付</span>
                        <span
                          className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                          title="注册赠金/试用额度、最低起充金额、支付方式，以及红线与实测结论"
                        >
                          <HelpCircle className="h-3 w-3" />
                        </span>
                      </div>
                    </th>
                    <th
                      aria-sort={["traffic", "models"].includes(sort) ? (dir === "asc" ? "ascending" : "descending") : "none"}
                      className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} w-[150px] max-w-[164px] py-2.5 px-2`}
                    >
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 mr-0.5">
                          <ShieldCheck className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                          资历 · 保障
                          <span
                            className="inline-flex cursor-help items-center text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                            title="域名开站资历、售后渠道、七维能力参考与全球访问热度"
                          >
                            <HelpCircle className="h-3 w-3" />
                          </span>
                        </span>
                        <SortBtn
                          field="traffic"
                          label="热度"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按全球访问热度名次排序"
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
                    <th className="rp-no-print w-[186px] py-2.5 pl-1 pr-2.5 text-right whitespace-nowrap xl:w-[198px]">操作</th>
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
                        <tr key={idx}>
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

                          <td className="py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5">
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

                  {!isLoading && !isError && data && data.rows.length > 0 && visibleRows.length === 0 && (
                    <tr>
                      <td colSpan={tableColSpan} className="py-10 text-center text-sm text-slate-400">
                        <div>当前页暂无符合「我的站库」筛选条件的站点。</div>
                        <div className="mt-2.5 flex justify-center">
                          <button
                            type="button"
                            onClick={() => setVaultScope("all")}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> 显示全部站点
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}

                  {!isError && visibleRows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const truth = readRowTruth(row);
                    const disclosure = stationDisclosure(row, "desktop");
                    const { expanded: isExpanded, focus: expandFocus } = disclosure;

                    const cellPy = isCompact ? "py-3" : "py-4";
                    const isZoneMatch = highlightZone != null && row.quote.priceZone === highlightZone;
                    const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";
                    const vaultBadge = getVaultRowBadge(vault, siteTokenMap, row.domain, row.siteToken);
                    const isEliminatedRow = vaultBadge?.status === "eliminated";
                    const isTrapGroup = isRowTrapGroup(row);

                    const cleanGroup = row.quote.groupName?.trim() || "";
                    const groupRatio = row.quote.groupRatio;
                    const needsGroupSwitch = row.quote.defaultGroupAvailable === false;
                    const groupLabel = cleanGroup || "default";
                    const groupRatioTxt =
                      groupRatio != null && Number.isFinite(groupRatio) && groupRatio !== 1
                        ? `×${Number(groupRatio.toFixed(2))}`
                        : "";
                    const groupChip =
                      needsGroupSwitch || (cleanGroup && cleanGroup.toLowerCase() !== "default") ? (
                        <span
                          className={`inline-flex max-w-[82px] shrink-0 items-center gap-0.5 rounded px-1 py-px font-mono text-[9.5px] font-medium whitespace-nowrap ${
                            needsGroupSwitch
                              ? "border border-amber-200/80 bg-amber-50/85 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/45 dark:text-amber-300"
                              : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                          }`}
                          title={
                            needsGroupSwitch
                              ? `需切换至分组「${groupLabel}」${groupRatioTxt ? ` (${groupRatioTxt})` : ""}`
                              : `报价分组：${groupLabel}${groupRatioTxt ? ` (${groupRatioTxt})` : ""}`
                          }
                        >
                          {needsGroupSwitch && <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />}
                          <span className="truncate">{groupLabel}</span>
                        </span>
                      ) : undefined;
                    const trapChip = isTrapGroup ? (
                      <span
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-amber-300/90 bg-amber-50/90 px-1 py-px text-[9.5px] font-semibold text-amber-800 dark:border-amber-700/80 dark:bg-amber-950/55 dark:text-amber-300"
                        title="该分组名称含混池/逆向/低智商特征，价格虽低但质量风险高"
                      >
                        混池/逆向
                      </span>
                    ) : undefined;
                    const sysChip = row.liveBench?.sys ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10.5px] text-slate-500 dark:text-slate-400">
                        <span className="text-slate-300 dark:text-slate-600">·</span>
                        <PlatformMicroIcon sys={row.liveBench.sys} />
                        <span>{row.liveBench.sys}</span>
                      </span>
                    ) : undefined;
                    const entChip = row.liveBench?.ent ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400">
                        <span className="text-slate-300 dark:text-slate-600">·</span>
                        <Building2 className="h-[10px] w-[10px] shrink-0" />
                        <span>{row.liveBench.ent}</span>
                      </span>
                    ) : undefined;
                    const suffixChips =
                      needsGroupSwitch || isTrapGroup
                        ? [needsGroupSwitch ? groupChip : undefined, trapChip].filter(Boolean)
                        : [sysChip, entChip].filter(Boolean);
                    const domainSuffixNode =
                      suffixChips.length > 0 ? (
                        <span className="inline-flex min-w-0 shrink-0 items-center gap-1">{suffixChips}</span>
                      ) : undefined;

                    const partnerTier = resolvePartnerTier(row);
                    const tierRowCls = partnerTierRowClass(partnerTier);
                    const tierAccentCls = partnerTierAccentCellClass(partnerTier);
                    const rowHighlightCls = isExpanded
                      ? "bg-blue-50/40 dark:bg-blue-950/20"
                      : isZoneMatch
                        ? "bg-blue-50/40 hover:bg-blue-50/70 dark:bg-blue-950/25 dark:hover:bg-blue-950/40"
                        : tierRowCls || "hover:bg-slate-50/80 dark:hover:bg-slate-800/35";
                    const freeForThisModel = isRowFreeQuote(row);

                    return (
                      <Fragment key={siteId}>
                        <tr
                          {...disclosure.record}
                          className={`group/row cursor-pointer transition-colors ${rowHighlightCls} ${
                            isEliminatedRow ? "opacity-55 hover:opacity-90" : ""
                          }`}
                        >
                          {/* Col 1: # Rank */}
                          <td className={`${cellPy} pl-2.5 pr-1 text-center align-middle text-[11.5px] font-medium tnum ${tierAccentCls}`}>
                            {rankNum === 1 ? (
                              <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-gradient-to-b from-amber-200 via-amber-100 to-yellow-50 text-[11px] font-bold text-amber-900 shadow-[0_1px_2px_rgba(217,119,6,0.25)] ring-1 ring-amber-300/90 dark:from-amber-700/80 dark:to-amber-950 dark:text-amber-200 dark:ring-amber-600/80">
                                1
                              </span>
                            ) : rankNum === 2 ? (
                              <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-gradient-to-b from-slate-200 via-slate-100 to-white text-[11px] font-bold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.12)] ring-1 ring-slate-300/90 dark:from-slate-600/80 dark:to-slate-800 dark:text-slate-100 dark:ring-slate-500/80">
                                2
                              </span>
                            ) : rankNum === 3 ? (
                              <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-gradient-to-b from-orange-200/90 via-amber-100/85 to-orange-50 text-[11px] font-bold text-orange-900 shadow-[0_1px_2px_rgba(194,65,12,0.2)] ring-1 ring-orange-300/85 dark:from-orange-800/75 dark:to-orange-950 dark:text-orange-200 dark:ring-orange-700/75">
                                3
                              </span>
                            ) : (
                              <span className="inline-flex h-5 w-5 items-center justify-center font-mono text-[11px] text-slate-400 dark:text-slate-500">
                                {rankNum}
                              </span>
                            )}
                          </td>

                          {/* Col 2: Station — Brand Logo + Name/Score + Domain/Platform */}
                          <td className={`${cellPy} w-[200px] max-w-[216px] xl:w-[232px] xl:max-w-[248px] px-2 align-middle overflow-hidden`}>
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
                              supportsInvoice={Boolean(row.supportsInvoice || row.liveBench?.inv)}
                              compact
                              domainSuffix={domainSuffixNode}
                              inlineAction={disclosure.inlineAction}
                            />
                            {(isFlaggedRow ||
                              Boolean(vaultBadge) ||
                              Boolean(row.verifReports?.some((rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed"))) && (
                              <div className="mt-1 flex flex-wrap items-center gap-1 pl-[38px]">
                                {(() => {
                                  const targetKeys = new Set(
                                    [row.quote.modelSlug, data?.model.slug, data?.model.canonical]
                                      .map((s) => (s || "").trim().toLowerCase())
                                      .filter((s) => Boolean(s) && s !== "unknown"),
                                  );
                                  const badReps = (row.verifReports ?? []).filter(
                                    (rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed",
                                  );
                                  const matchingBadRep = badReps.find((rep) => {
                                    const s = (rep.modelSlug || "").trim().toLowerCase();
                                    return Boolean(s) && s !== "unknown" && targetKeys.has(s);
                                  });
                                  const badRep = matchingBadRep ?? badReps[0];
                                  if (!badRep && isFlaggedRow) {
                                    return (
                                      <span className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0 text-[10px] font-semibold text-rose-700 ring-1 ring-rose-300/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80">
                                        <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                        <span>风控异常</span>
                                      </span>
                                    );
                                  }
                                  if (!badRep) return null;
                                  const isOtherModel = !matchingBadRep && Boolean(badRep.modelSlug && badRep.modelSlug.trim().toLowerCase() !== "unknown");
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(siteId, "verif")}
                                      className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0 text-[10px] font-bold text-rose-700 ring-1 ring-rose-300/85 transition-colors hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80"
                                      title={
                                        isOtherModel
                                          ? `该站其他型号（${badRep.modelSlug}）曾检测到异常或未通过（非本模型单独报告），点击查看验证证据`
                                          : "检测到疑似套壳/降智或实测未通过，点击查看核验详情"
                                      }
                                    >
                                      <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                      <span>
                                        {isOtherModel
                                          ? "他模预警"
                                          : badRep.verdict === "fake"
                                            ? "疑似套壳"
                                            : badRep.verdict === "downgraded"
                                              ? "疑似降智"
                                              : "验真未通过"}
                                      </span>
                                    </button>
                                  );
                                })()}
                                {vaultBadge && (
                                  <span
                                    className={`inline-flex items-center rounded px-1.5 py-0 text-[10px] font-semibold ${vaultBadge.cls}`}
                                    title={`个人站点状态：${vaultBadge.label}`}
                                  >
                                    {vaultBadge.label}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Col 3: Unit Price + Compact 2-Line Metadata */}
                          <td className={`${cellPy} px-2 align-middle overflow-hidden`}>
                            <RowPriceCell
                              row={row}
                              truth={truth}
                              savedInput={savedInput}
                              sortField={sort}
                              tableCompact
                            />
                          </td>

                          {/* Col 4: Stability + Multi-Evidence Support */}
                          <td className={`${cellPy} px-2 align-middle overflow-hidden`}>{disclosure.stability}</td>

                          {/* Col 5: P0 Signup Bonus + Min Top-Up + Payment + Pitfalls / Verified Capabilities (ALWAYS visible md+) */}
                          <td className={`${cellPy} w-[178px] max-w-[192px] xl:w-[192px] xl:max-w-[204px] px-2 align-middle overflow-hidden`}>{disclosure.evidence}</td>

                          {/* Col 6: P1 Profile & Support (xl+ only: domain age + support + 7-dim + traffic rank) */}
                          <td
                            className={`${showHiddenCosts ? "hidden 2xl:table-cell" : "hidden xl:table-cell"} max-w-[162px] ${cellPy} px-2 align-middle overflow-hidden`}
                          >
                            <StationProfileSupportCell row={row} />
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

                          {/* Col 7: Clean Single-Row Actions */}
                          <td className={`rp-no-print ${cellPy} pl-1 pr-2.5 text-right whitespace-nowrap align-middle`}>
                            {(() => {
                              const isSaved = isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken);
                              const activeModelSlug = data?.model.slug || model;
                              return (
                                <div className="inline-flex items-center justify-end gap-1 xl:gap-1.5">
                                  <SmartGateActionButton
                                    passport={row.passport}
                                    domain={displayDomain}
                                    siteToken={row.siteToken}
                                    name={row.name}
                                    compact
                                    className="justify-center"
                                    onOpenPreview={disclosure.preview}
                                    onOpenCompanion={disclosure.preview}
                                    onOpenOutbound={() => void handleRowOutbound(row)}
                                  />
                                  {disclosure.toggle}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      appStore.saveQuickSiteToVault({
                                        domain: siteId,
                                        name: row.name,
                                        siteToken: row.siteToken,
                                        baseUrl: isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
                                        model: activeModelSlug,
                                        group: row.quote.groupName || undefined,
                                      });
                                    }}
                                    aria-label={isSaved ? "已存进密码本" : "存进本地密码本"}
                                    title={isSaved ? "已存进本地加密密码本" : "一键保存该站点进本地加密密码本"}
                                    className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-md border transition-colors ${
                                      isSaved
                                        ? "border-amber-300 bg-amber-50 text-amber-600 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-400"
                                        : "border-slate-200/85 bg-white text-slate-400 hover:border-amber-300 hover:text-amber-600 dark:border-slate-700 dark:bg-slate-900 dark:hover:text-amber-400"
                                    }`}
                                  >
                                    <Star className={`h-3.5 w-3.5 ${isSaved ? "fill-amber-500 text-amber-500" : ""}`} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleRowCompare(row);
                                    }}
                                    aria-label={isCmp ? "移出对比" : "加入对比"}
                                    title={isCmp ? "已加入横向对比，点击移出" : "加入并排对比 PK"}
                                    className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-md border transition-colors ${
                                      isCmp
                                        ? "border-blue-400 bg-blue-50 text-blue-600 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-400"
                                        : "border-slate-200/85 bg-white text-slate-400 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:hover:text-blue-400"
                                    }`}
                                  >
                                    <Scale className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>

                        <tr id={disclosure.controls} hidden={!disclosure.details} className="bg-slate-50/85 dark:bg-slate-900/65">
                          <td colSpan={tableColSpan} className="p-3">{disclosure.details}</td>
                        </tr>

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
                {/* Mobile Model-Locked Quick Picker + Self-Explanatory Criteria & Metric Guide */}
                <div className="rp-no-print mb-3 rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                      本模型怎么挑
                    </span>
                    <div className="flex shrink-0 items-center gap-2.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setMobileGuideOpen((v) => !v)}
                        aria-expanded={mobileGuideOpen}
                        className={`inline-flex items-center gap-0.5 font-medium transition-colors ${
                          mobileGuideOpen
                            ? "text-blue-600 dark:text-blue-400"
                            : "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        <HelpCircle className="h-3 w-3 shrink-0" />
                        <span>看懂指标</span>
                      </button>
                      <Link
                        href="/verify?mode=disposable"
                        className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Key 验真 →
                      </Link>
                      {mobileTop3Picks.length >= 2 && page === 1 && !q.trim() && (
                        <button
                          type="button"
                          onClick={() => setMobilePicksOpen((v) => !v)}
                          aria-expanded={mobilePicksOpen}
                          className="inline-flex items-center gap-0.5 font-medium text-slate-500 dark:text-slate-400"
                        >
                          <span>{mobilePicksOpen ? "收起" : "速选"}</span>
                          {mobilePicksOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* On-demand Plain-Chinese Metric Guide for First-Time Mobile Users */}
                  {mobileGuideOpen && (
                    <div className="divide-y divide-slate-100 border-t border-slate-100 bg-blue-50/35 px-3 py-1 text-[11px] leading-relaxed text-slate-600 dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-blue-950/20 dark:text-slate-300">
                      <div className="py-1.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">怎么看是不是大站：</span>
                        看「大站 Top X万」（全球访问排名越靠前、用的人越多）、「X年老站」（开得久不易跑路）和「推荐分」（综合流量、口碑、稳定与透明）。
                      </div>
                      <div className="py-1.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">单价与汇率：</span>
                        「¥入 / ¥出」是每百万 Token 折算价；标「未核实」指汇率由站方自报，充前先去官网核对实付金额。
                      </div>
                      <div className="py-1.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">「站」与「模」两行：</span>
                        「站 100%」是近 30 天网站本身能不能打开；「模」是这个模型有没有真调测过，标「待测」不代表不能用，先小额试水。
                      </div>
                      <div className="py-1.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">手机怎么用最省心：</span>
                        点卡片看验真报告与起充，看中点「收藏」回电脑配端；手里已有 Key 点上方「Key 验真」3 秒测真假。
                      </div>
                    </div>
                  )}

                  {/* 3 Model-Locked Strategy Buttons — Explicit Criteria Right on the Button (NEVER switches model) */}
                  <div className="grid grid-cols-3 gap-1.5 border-t border-slate-100 px-3 py-2 dark:border-slate-800/80">
                    <button
                      type="button"
                      aria-pressed={goalMode === "stable"}
                      onClick={() => applyGoalMode("stable")}
                      className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-center transition-colors ${
                        goalMode === "stable"
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-slate-200/90 bg-slate-50/70 text-slate-800 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold leading-tight">
                        <ShieldCheck className="h-3 w-3 shrink-0" />
                        <span>口碑大站</span>
                      </span>
                      <span
                        className={`mt-0.5 text-[9.5px] leading-tight tnum ${
                          goalMode === "stable" ? "text-emerald-100" : "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        高流量·老站·≥99%
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={goalMode === "backup"}
                      onClick={() => applyGoalMode("backup")}
                      className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-center transition-colors ${
                        goalMode === "backup"
                          ? "border-blue-600 bg-blue-600 text-white"
                          : "border-slate-200/90 bg-slate-50/70 text-slate-800 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold leading-tight">
                        <Gift className="h-3 w-3 shrink-0" />
                        <span>低门槛先试</span>
                      </span>
                      <span
                        className={`mt-0.5 text-[9.5px] leading-tight tnum ${
                          goalMode === "backup" ? "text-blue-100" : "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        ≤¥10起充·可免试
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={goalMode === "save"}
                      onClick={() => applyGoalMode("save")}
                      className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-center transition-colors ${
                        goalMode === "save"
                          ? "border-amber-600 bg-amber-600 text-white"
                          : "border-slate-200/90 bg-slate-50/70 text-slate-800 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold leading-tight">
                        <TrendingDown className="h-3 w-3 shrink-0" />
                        <span>常规最低价</span>
                      </span>
                      <span
                        className={`mt-0.5 text-[9.5px] leading-tight ${
                          goalMode === "save" ? "text-amber-100" : "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        挡掉坑价·低→高
                      </span>
                    </button>
                  </div>

                  {/* Active Rule Feedback Line when a Strategy is Selected */}
                  {goalMode && (
                    <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/80 px-3 py-1.5 text-[10.5px] text-slate-600 dark:border-slate-800/80 dark:bg-slate-950/50 dark:text-slate-300">
                      <span className="min-w-0 truncate">
                        {goalMode === "stable"
                          ? "已筛：高流量与高口碑优先 · 30天在线≥99% · 默认组 · 剔除预警"
                          : goalMode === "backup"
                            ? "已筛：起充≤¥10 或免试 · 剔除极低价风险"
                            : "已排：同模型折后单价由低到高 · 已挡掉极低价风险"}
                      </span>
                      <button
                        type="button"
                        onClick={() => applyGoalMode(goalMode)}
                        className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        恢复全部
                      </button>
                    </div>
                  )}

                  {/* Top-3 Quick Picks (Page 1, unsearched) */}
                  {mobilePicksOpen && !isLoading && !isError && page === 1 && !q.trim() && mobileTop3Picks.length >= 2 && (
                    <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800/80 dark:border-slate-800/80">
                      {mobileTop3Picks.map((pick) => (
                        <button
                          key={pick.tag}
                          type="button"
                          onClick={() => {
                            setExpandedRow({ domain: pick.siteId, focus: "verif" });
                            window.requestAnimationFrame(() => {
                              document
                                .getElementById(`${listId}-record-${pick.siteId}`)
                                ?.scrollIntoView({ behavior: "smooth", block: "start" });
                            });
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors active:bg-slate-50 dark:active:bg-slate-800/60"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${pick.tagCls}`}
                            >
                              {pick.tag}
                            </span>
                            <span className="truncate text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                              {pick.name}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 text-[11px] text-slate-500 tnum dark:text-slate-400">
                            <span className="whitespace-nowrap">{pick.fact}</span>
                            {pick.caution && (
                              <span className="whitespace-nowrap text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                ·{pick.caution}
                              </span>
                            )}
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* One-Line Mobile Workflow + Self-API Escape Hatch */}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-slate-100 bg-slate-50/60 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-800/80 dark:bg-slate-950/40 dark:text-slate-400">
                    <span>点卡片看验真与起充，点「收藏」回电脑配端</span>
                    <Link
                      href="/api"
                      className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      懒得选？用自营 API →
                    </Link>
                  </div>
                </div>
                {isLoading && (
                  <div className="divide-y divide-slate-100 p-3 dark:divide-slate-800">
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

                {!isLoading && !isError && data && data.rows.length > 0 && visibleRows.length === 0 && (
                  <div className="px-3 py-10 text-center text-sm text-slate-400">
                    <div>当前页暂无符合「我的站库」筛选条件的站点。</div>
                    <div className="mt-2.5 flex justify-center">
                      <button
                        type="button"
                        onClick={() => setVaultScope("all")}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> 显示全部站点
                      </button>
                    </div>
                  </div>
                )}

                {!isError && visibleRows.length > 0 && (
                  <div className="space-y-4">
                    {visibleRows.map((row, idx) => {
                      const rankNum = pageOffset + idx + 1;
                      const siteId = row.siteToken || row.domain;
                      const displayDomain = row.domainMasked || row.domain;
                      const truth = readRowTruth(row);
                      const disclosure = stationDisclosure(row, "mobile");
                      const { expanded: isExpanded, focus: expandFocus } = disclosure;

                      const mirrorCount = row.mirrorCount ?? 1;
                      const isZoneMatch = highlightZone != null && row.quote.priceZone === highlightZone;
                      const showAlias = isNonStandardAlias(row.quote, data?.model);
                      const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";
                      const vaultBadge = getVaultRowBadge(vault, siteTokenMap, row.domain, row.siteToken);
                      const isEliminatedRow = vaultBadge?.status === "eliminated";
                      const isTrapGroup = isRowTrapGroup(row);
                      const cleanGroup = row.quote.groupName?.trim() || "";
                      const groupRatio = row.quote.groupRatio;
                      const partnerTier = resolvePartnerTier(row);

                      const freeForThisModel = isRowFreeQuote(row);
                      const showChannelTags = !isFlaggedRow && Boolean(row.channelTags && row.channelTags.length > 0);
                      const rating = getUnifiedRating(row.score, row.verifLevel, row.grade);

                      const needsGroupSwitch = row.quote.defaultGroupAvailable === false;
                      const mobileTargetKeys = new Set(
                        [row.quote.modelSlug, data?.model.slug, data?.model.canonical]
                          .map((s) => (s || "").trim().toLowerCase())
                          .filter((s) => Boolean(s) && s !== "unknown"),
                      );
                      const mobileBadReps = (row.verifReports ?? []).filter(
                        (rep) => rep.verdict === "fake" || rep.verdict === "downgraded" || rep.verdict === "failed",
                      );
                      const matchingMobileBadRep = mobileBadReps.find((rep) => {
                        const s = (rep.modelSlug || "").trim().toLowerCase();
                        return Boolean(s) && s !== "unknown" && mobileTargetKeys.has(s);
                      });
                      const badRep = matchingMobileBadRep ?? mobileBadReps[0];
                      const isOtherModelBadRep =
                        Boolean(badRep) &&
                        !matchingMobileBadRep &&
                        Boolean(badRep?.modelSlug && badRep.modelSlug.trim().toLowerCase() !== "unknown");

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
                          <article
                            {...disclosure.record}
                            className={`min-w-0 scroll-mt-20 cursor-pointer rounded-2xl border p-4 transition-colors ${cardSurfaceCls} ${
                              isEliminatedRow ? "opacity-55 hover:opacity-90" : ""
                            }`}
                          >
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
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  aria-controls={disclosure.controls}
                                  onClick={disclosure.inlineAction.onToggle}
                                  className="min-w-0 break-words text-left text-[14px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                                >
                                  {row.name || displayDomain}
                                </button>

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
                                {!isFlaggedRow &&
                                  row.trafficRank != null &&
                                  row.trafficRank > 0 &&
                                  row.trafficRank <= 200_000 && (
                                    <span
                                      className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-blue-50 px-1.5 py-[2px] text-[10.5px] font-semibold leading-none text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75 tnum"
                                      title={`全球访问热度 ${fmtRank(row.trafficRank)}（排名越靠前说明用的人越多）`}
                                    >
                                      大站 Top {fmtTrafficRank(row.trafficRank).replace(/名$/, "")}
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
                                    title={
                                      isOtherModelBadRep
                                        ? `该站其他型号（${badRep.modelSlug}）曾检测到异常或未通过（非本模型单独报告），点击查看验证证据`
                                        : "检测到疑似套壳/降智或实测未通过，点击查看核验详情"
                                    }
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1.5 py-[2px] text-[10.5px] font-bold leading-none text-rose-700 ring-1 ring-rose-300/85 dark:bg-rose-950/60 dark:text-rose-300"
                                  >
                                    <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                    <span>
                                      {isOtherModelBadRep
                                        ? "他模预警"
                                        : badRep.verdict === "fake"
                                          ? "疑似套壳"
                                          : badRep.verdict === "downgraded"
                                            ? "疑似降智"
                                            : "验真未过"}
                                    </span>
                                  </button>
                                )}
                                {vaultBadge && (
                                  <span
                                    className={`inline-flex shrink-0 items-center rounded px-1.5 py-[2px] text-[10.5px] font-semibold leading-none ${vaultBadge.cls}`}
                                    title={`个人站点状态：${vaultBadge.label}`}
                                  >
                                    {vaultBadge.label}
                                  </span>
                                )}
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
                                  {cleanGroup || "未记录"}
                                </span>
                                {groupRatio != null && Number.isFinite(groupRatio) && (
                                  <span className="shrink-0 font-mono text-[10.5px] text-slate-400 tnum dark:text-slate-500">
                                    ×{Number(groupRatio.toFixed(2))}
                                  </span>
                                )}
                                {isTrapGroup && (
                                  <span
                                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-amber-300/90 bg-amber-50/90 px-1 py-px text-[10px] font-semibold text-amber-800 dark:border-amber-700/80 dark:bg-amber-950/55 dark:text-amber-300"
                                    title="该分组名称含混池/逆向/低智商特征，价格虽低但质量风险高"
                                  >
                                    混池/逆向
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Price, historical stability and evidence */}
                            <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3 tnum dark:border-slate-800/80">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <RowPriceCell
                                  row={row}
                                  truth={truth}
                                  savedInput={savedInput}
                                  sortField={sort}
                                />
                                {disclosure.stability}

                              </div>

                              {/* Line 2: P0 Trial & Pitfall + P1 Profile & Support */}
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800/80">
                                {disclosure.evidence}
                                <StationProfileSupportCell row={row} />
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

                            {/* Mobile Touch Actions: 详情 | 直达官网 ↗ | 收藏 (no mobile iframe windowing) */}
                            {(() => {
                              const isSaved = isSiteSavedInVault(vault, siteTokenMap, row.domain, row.siteToken);
                              const activeModelSlug = data?.model.slug || model;
                              return (
                                <div className="rp-no-print mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 dark:border-slate-800/80">
                                  {disclosure.toggle}
                                  <button
                                    type="button"
                                    onClick={() => void handleRowOutbound(row)}
                                    className="inline-flex min-h-[36px] w-full box-border items-center justify-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11.5px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                  >
                                    <span>直达官网</span>
                                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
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
                                    <span>{isSaved ? "已收藏" : "收藏"}</span>
                                  </button>
                                </div>
                              );
                            })()}

                          </article>
                          <div id={disclosure.controls} hidden={!disclosure.details} className="min-w-0">{disclosure.details}</div>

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
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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
              ) : visibleRows.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">
                  <div>当前页暂无符合「我的站库」筛选条件的站点。</div>
                  <div className="mt-2.5 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVaultScope("all")}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> 显示全部站点
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {visibleRows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const truth = readRowTruth(row);
                    const disclosure = stationDisclosure(row, "tile");
                    const { expanded: isExpanded, focus: expandFocus } = disclosure;

                    const mirrorCount = row.mirrorCount ?? 1;
                    const rowZone = row.quote.priceZone;
                    const isExtremeLowRisk = rowZone === "extreme-low-risk";
                    const isZoneMatch = highlightZone != null && rowZone === highlightZone;
                    const showAlias = isNonStandardAlias(row.quote, data?.model);
                    const isFlaggedRow = row.isFlagged || row.verifLevel === "L2!";
                    const vaultBadge = getVaultRowBadge(vault, siteTokenMap, row.domain, row.siteToken);
                    const isEliminatedRow = vaultBadge?.status === "eliminated";
                    const isTrapGroup = isRowTrapGroup(row);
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
                          {...disclosure.record}
                          className={`flex min-w-0 cursor-pointer flex-col justify-between rounded-2xl border p-3.5 transition-colors ${cardSurfaceCls} ${
                            isEliminatedRow ? "opacity-55 hover:opacity-90" : ""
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
                                  inlineAction={disclosure.inlineAction}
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
                                  supportsInvoice={Boolean(row.supportsInvoice || row.liveBench?.inv)}
                                  compact
                                />
                              </div>
                            </div>

                            {(cleanGroup || isTrapGroup || vaultBadge) && (
                              <div className="mt-1 flex flex-wrap items-center gap-1 pl-[26px] text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
                                {cleanGroup && (
                                  <span className="truncate">
                                    {cleanGroup} ×{groupRatio != null ? Number(groupRatio.toFixed(2)) : "—"}
                                    {row.quote.defaultGroupAvailable === false && (
                                      <span className="text-slate-400 dark:text-slate-500"> · 需切组</span>
                                    )}
                                  </span>
                                )}
                                {isTrapGroup && (
                                  <span
                                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-amber-300/90 bg-amber-50/90 px-1 py-px text-[9.5px] font-semibold text-amber-800 dark:border-amber-700/80 dark:bg-amber-950/55 dark:text-amber-300"
                                    title="该分组名称含混池/逆向/低智商特征，价格虽低但质量风险高"
                                  >
                                    混池/逆向
                                  </span>
                                )}
                                {vaultBadge && (
                                  <span
                                    className={`inline-flex shrink-0 items-center rounded px-1.5 py-0 text-[10px] font-semibold ${vaultBadge.cls}`}
                                    title={`个人站点状态：${vaultBadge.label}`}
                                  >
                                    {vaultBadge.label}
                                  </span>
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

                            <div className="mt-2.5 flex flex-wrap items-start justify-between gap-2 rounded-lg bg-slate-50/85 px-2.5 py-2 dark:bg-slate-950/60">
                              <RowPriceCell row={row} truth={truth} savedInput={savedInput} sortField={sort} />
                              {disclosure.stability}
                            </div>
                            <div className="mt-2 flex flex-wrap items-start justify-between gap-2">
                              {disclosure.evidence}
                              <StationProfileSupportCell row={row} />
                            </div>

                            {(showAlias || isFlaggedRow) && (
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
                              </div>
                            )}

                            {showHiddenCosts && <HiddenCostCardStrip row={row} />}
                          </div>

                          {/* Card Footer Actions */}
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <div className="flex items-center gap-1">
                              {disclosure.toggle}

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
                                onOpenPreview={disclosure.preview}
                                onOpenCompanion={disclosure.preview}
                                onOpenOutbound={() => void handleRowOutbound(row)}
                              />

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

                        <div id={disclosure.controls} hidden={!disclosure.details} className="col-span-full min-w-0">{disclosure.details}</div>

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
              <span className="tnum" aria-live="polite" aria-atomic="true">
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

      <ParrotEvidenceDrawer target={parrotTarget} onClose={() => setParrotTarget(null)} />
    </div>
  );
}
