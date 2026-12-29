import { Fragment, isValidElement, type ReactNode } from "react";
import { AlertTriangle, BadgeCheck } from "lucide-react";
import {
  fmtMoney,
  PRICE_ZONE_META,
  type EvidenceGrade,
  type PriceZone,
  type RateFlag,
  type SevenGatePassport,
} from "@relay/shared";
import type { RowTruth } from "../lib/api";
import { OfficialPriceScaleBar } from "./MarketDataVisuals";

/**
 * True when the station's topup rate is unverified (L-D) or conflicting, so a CNY unit price would be a guess.
 * Previously confirmed rates (`VERIFIED` / `MULTI_SOURCE` downgraded to L-D by age) are not guarded.
 */
export function isRateGuarded(passport?: Pick<SevenGatePassport, "rateGrade" | "rateFlag"> | null): boolean {
  if (!passport) return false;
  const confirmed = passport.rateFlag === "VERIFIED" || passport.rateFlag === "MULTI_SOURCE";
  return (
    (passport.rateGrade === "L-D" && !confirmed) ||
    passport.rateFlag === "USD_FX_CONFLICT" ||
    passport.rateFlag === "SUSPECTED_DEFAULT_73" ||
    passport.rateFlag === "NULL_RATE"
  );
}

const CST_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function parseUtcTimestampMs(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized = `${normalized}T00:00:00Z`;
  } else {
    if (!normalized.includes("T")) {
      normalized = normalized.replace(" ", "T");
    }
    if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(normalized)) {
      normalized += "Z";
    }
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Formats an ISO / SQLite UTC timestamp into a compact CST (UTC+8) label + full CST timestamp.
 */
export function formatRateUpdatedShort(
  iso?: string | null,
): { short: string; full: string } | null {
  const ms = parseUtcTimestampMs(iso);
  if (ms == null) return null;

  const cst = new Date(ms + CST_OFFSET_MS);
  const yyyy = cst.getUTCFullYear();
  const mm = pad2(cst.getUTCMonth() + 1);
  const dd = pad2(cst.getUTCDate());
  const hh = pad2(cst.getUTCHours());
  const mi = pad2(cst.getUTCMinutes());
  const full = `${yyyy}-${mm}-${dd} ${hh}:${mi}`;

  const nowMs = Date.now();
  const ageMs = nowMs - ms;
  const cstDay = Math.floor((ms + CST_OFFSET_MS) / DAY_MS);
  const nowCstDay = Math.floor((nowMs + CST_OFFSET_MS) / DAY_MS);
  const dayDiff = nowCstDay - cstDay;

  let short: string;
  if (ageMs < -5 * 60_000) {
    short = `${mm}-${dd}`;
  } else if (ageMs < 3_600_000) {
    short = "刚刚";
  } else if (ageMs < DAY_MS && dayDiff === 0) {
    short = "今天";
  } else if (dayDiff === 1) {
    short = "昨天";
  } else if (dayDiff >= 2 && dayDiff <= 7) {
    short = `${dayDiff}天前`;
  } else {
    short = `${mm}-${dd}`;
  }

  return { short, full };
}

interface Props {
  monthlyCny: number | null;
  inputCny: number | null;
  outputCny: number | null;
  priceZone?: PriceZone;
  cacheCny?: number | null;
  topupPrice?: number | null;
  kind?: string;
  callCny?: number | null;
  groupCount?: number;
  expanded?: boolean;
  onToggleDetail?: () => void;
  /** Rate verification grade of the station. */
  rateGrade?: EvidenceGrade;
  /** Underlying rate verification flag (e.g. VERIFIED, MULTI_SOURCE). */
  rateFlag?: RateFlag | null;
  /** Exact ISO / SQLite UTC timestamp of last rate check or price fetch. */
  rateUpdatedAt?: string | null;
  /** @deprecated Kept for caller compatibility; verification state + update time are shown instead. */
  rateExpired?: boolean;
  /** L-D / conflicting rate: render the original-site price and an honest CNY interval instead of a guessed number. */
  rateGuarded?: boolean;
  /** Short explanation in the guarded price tooltip. */
  guardReason?: string;
  /** Model-level truth (official discount fold, raw USD price, CNY interval). */
  truth?: Pick<RowTruth, "officialDiscountFold" | "rawUsdIn" | "rawUsdOut" | "cnyInRange" | "cnyOutRange" | "rateExpired">;
  /** Active market sort column so the main bold number matches what the user sorted by. */
  sortField?: string;
  /** Desktop split columns ("input" / "output") or unified ("full") for mobile/grid cards. */
  variant?: "full" | "input" | "output";
  /** Optional billing/cache verification badge or saving readout (inline when Line 2 has room, else dedicated micro-row). */
  trailingTag?: ReactNode;
  /** Lock to crisp uniform 2-line rhythm for desktop comparison tables (no 3rd micro-row, clean flat metadata). */
  tableCompact?: boolean;
  /** Inline metadata appended cleanly to Line 2 in tableCompact mode (e.g. preferred group ratio). */
  inlineMeta?: ReactNode;
}

const GRADE_LABEL: Partial<Record<EvidenceGrade, string>> = {
  "L-A": "已核实汇率",
  "L-B": "已核实汇率",
  "L-C": "汇率未核实",
};
const GRADE_TIP: Partial<Record<EvidenceGrade, string>> = {
  "L-A": "已通过实付账单核实汇率",
  "L-B": "已通过多源/后台交叉核实汇率",
  "L-C": "站点公开接口自报汇率（未实付核实）",
};

function isFiniteNum(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function fmtFold(fold: number): string {
  return fold < 1 ? String(Number(fold.toFixed(2))) : fold.toFixed(1);
}

function fmtCompactCny(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "¥0";
  const abs = Math.abs(n);
  const digits = abs >= 10 ? 1 : abs >= 0.1 ? 2 : abs >= 0.01 ? 3 : 4;
  return `¥${Number(n.toFixed(digits))}`;
}

function fmtUsd(v: number): string {
  return `$${Number(v.toFixed(v < 1 ? 3 : 2))}`;
}

function fmtRange(range: [number, number] | null | undefined): string {
  if (!range || !isFiniteNum(range[0]) || !isFiniteNum(range[1])) return "";
  const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]];
  return `${fmtMoney(lo)}–${fmtMoney(hi)}`;
}

export function PriceDisplay({
  monthlyCny,
  inputCny,
  outputCny,
  priceZone,
  cacheCny,
  topupPrice,
  kind,
  callCny,
  groupCount,
  expanded = false,
  onToggleDetail,
  rateGrade,
  rateFlag,
  rateUpdatedAt,
  rateGuarded = false,
  guardReason,
  truth,
  sortField,
  variant = "full",
  trailingTag,
  tableCompact = false,
  inlineMeta,
}: Props) {
  const isPerCall = kind === "call" || (callCny != null && monthlyCny == null && inputCny == null);
  const isFree =
    priceZone === "free" ||
    (isPerCall ? callCny === 0 : inputCny === 0 && (outputCny == null || outputCny === 0));
  const zoneMeta = priceZone ? PRICE_ZONE_META[priceZone] : null;
  const isExtremeLow = !rateGuarded && priceZone === "extreme-low-risk";
  const isRateVerified =
    !rateGuarded &&
    !isFree &&
    (rateGrade === "L-A" ||
      rateGrade === "L-B" ||
      rateFlag === "VERIFIED" ||
      rateFlag === "MULTI_SOURCE");
  const isSelfReported = !rateGuarded && !isFree && !isRateVerified && rateGrade === "L-C";
  const updatedInfo = formatRateUpdatedShort(rateUpdatedAt);
  const updatedShort = updatedInfo?.short ?? null;
  const updatedFull = updatedInfo?.full ?? null;
  const gradeLabel = isRateVerified
    ? "已核实汇率"
    : isSelfReported
      ? "汇率未核实"
      : rateGrade
        ? GRADE_LABEL[rateGrade]
        : undefined;
  const rateVerifyTip = isRateVerified
    ? `${
        rateGrade === "L-A" || rateFlag === "VERIFIED"
          ? "已通过实付账单核实汇率"
          : "已通过多源/后台交叉核实汇率"
      }${updatedFull ? ` · 上次更新 ${updatedFull}` : ""}`
    : isSelfReported
      ? `站点公开接口自报汇率（未实付核实）${updatedFull ? ` · 上次更新 ${updatedFull}` : ""}`
      : updatedFull
        ? `上次更新 ${updatedFull}`
        : rateGrade
          ? GRADE_TIP[rateGrade]
          : undefined;

  const rateSourceHint = tableCompact ? (
    isRateVerified ? (
      <span
        className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
        title={rateVerifyTip}
      >
        <BadgeCheck className="h-[11px] w-[11px] shrink-0 text-emerald-600 dark:text-emerald-400" />
        已核
      </span>
    ) : isSelfReported ? (
      <span
        className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500"
        title={rateVerifyTip}
      >
        未核
      </span>
    ) : !rateGuarded && !isFree && updatedShort ? (
      <span
        className="min-w-0 truncate text-[11px] text-slate-400 tabular-nums dark:text-slate-500"
        title={`上次更新 ${updatedFull}`}
      >
        {updatedShort}
      </span>
    ) : null
  ) : (
    isRateVerified ? (
      <span
        className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded bg-emerald-50/90 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70"
        title={rateVerifyTip}
      >
        <span className="shrink-0">已核实</span>
        {updatedShort && (
          <span className="min-w-0 truncate font-normal text-emerald-700/75 tabular-nums dark:text-emerald-300/75">
            · {updatedShort}
          </span>
        )}
      </span>
    ) : isSelfReported ? (
      <span
        className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded bg-slate-100 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700/80"
        title={rateVerifyTip}
      >
        <span className="shrink-0">未核实</span>
        {updatedShort && (
          <span className="min-w-0 truncate font-normal text-slate-500 tabular-nums dark:text-slate-400">
            · {updatedShort}
          </span>
        )}
      </span>
    ) : !rateGuarded && !isFree && updatedShort ? (
      <span
        className="inline-flex min-w-0 max-w-full truncate items-center text-[9.5px] font-normal leading-tight text-slate-400 tabular-nums dark:text-slate-500"
        title={`上次更新 ${updatedFull}`}
      >
        更新 {updatedShort}
      </span>
    ) : null
  );

  const isMultiTrailing =
    Boolean(trailingTag) &&
    (Array.isArray(trailingTag) ||
      (isValidElement(trailingTag) && trailingTag.type === Fragment));
  const inlineTrailing =
    Boolean(trailingTag) &&
    !isMultiTrailing &&
    !rateSourceHint &&
    !rateGuarded &&
    variant !== "output";

  const compactScaleWrapCls =
    "inline-flex shrink-0 items-center [&>div]:gap-1 [&>div>div:first-child]:w-8 [&>div>span]:px-1";

  const detailBtn = onToggleDetail ? (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggleDetail();
      }}
      aria-expanded={expanded}
      title={
        groupCount && groupCount > 1
          ? `展开单价拆解、全部 ${groupCount} 个分组报价与官网对照`
          : "展开单价拆解与官网对照"
      }
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[1px] text-[10.5px] font-medium leading-tight transition-colors ${
        expanded
          ? "bg-blue-600 text-white hover:bg-blue-700"
          : "bg-slate-100/90 text-slate-600 hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
      }`}
    >
      {expanded ? "收起▴" : "明细▾"}
    </button>
  ) : null;

  const riskPill = isExtremeLow ? (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10.5px] font-medium text-rose-600 dark:text-rose-400"
      title={zoneMeta?.description}
    >
      <AlertTriangle className="h-2.5 w-2.5" />
      极低价
    </span>
  ) : null;

  const mainCls = "text-[13px] font-semibold leading-[18px] text-slate-900 dark:text-slate-100";
  const subCls = "mt-1 whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400";

  let main: ReactNode;
  let sub: ReactNode;
  let tip = zoneMeta ? `价格带：${zoneMeta.label}（${zoneMeta.description}）` : "";

  if (rateGuarded) {
    const rawIn = truth?.rawUsdIn;
    const rawOut = truth?.rawUsdOut;
    const inRange = fmtRange(truth?.cnyInRange);
    const outRange = fmtRange(truth?.cnyOutRange);
    if (variant === "output") {
      main = (
        <span className="font-semibold text-slate-600 dark:text-slate-300">
          {isFiniteNum(rawOut) ? `${fmtUsd(rawOut)}/M` : "见明细"}
        </span>
      );
      sub = <span>{outRange ? `${outRange} 待核` : "汇率未核实"}</span>;
    } else {
      main = (
        <span className="font-semibold text-slate-700 dark:text-slate-200">
          {inRange ? inRange : isFiniteNum(rawIn) ? `原站 ${fmtUsd(rawIn)}/M` : isPerCall ? "按次 · 待核" : "汇率待核"}
        </span>
      );
      sub = tableCompact ? (
        <>
          <span className="shrink-0 rounded bg-amber-50 px-1 py-px text-[10px] font-semibold leading-tight text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
            汇率待核
          </span>
          {isFiniteNum(rawIn) && inRange && (
            <>
              <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
              <span className="min-w-0 truncate font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                原站 {fmtUsd(rawIn)}
              </span>
            </>
          )}
          {inlineMeta && (
            <>
              <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
              {inlineMeta}
            </>
          )}
        </>
      ) : (
        <>
          <span className={compactScaleWrapCls}>
            <OfficialPriceScaleBar fold={null} rateGuarded compact />
          </span>
          {isFiniteNum(rawIn) && inRange && (
            <span className="min-w-0 truncate font-mono text-[10px] text-slate-400">
              {fmtUsd(rawIn)}
            </span>
          )}
        </>
      );
    }
    tip = [
      guardReason ? `待核原因：${guardReason}` : "",
      `汇率未核实${updatedShort ? ` · ${updatedShort}` : ""}${updatedFull ? `（上次更新 ${updatedFull}）` : ""}，页面不给出单一人民币价，避免误导`,
      isFiniteNum(rawIn) ? `原站标价：输入 ${fmtUsd(rawIn)}/M${isFiniteNum(rawOut) ? ` · 输出 ${fmtUsd(rawOut)}/M` : ""}` : "",
      inRange ? `折合人民币区间：输入 ${inRange}${outRange ? ` · 输出 ${outRange}` : ""}` : "",
    ]
      .filter(Boolean)
      .join("；");
  } else if (isFree) {
    if (variant === "output") {
      main = <span className="font-semibold text-emerald-700 dark:text-emerald-400">¥0</span>;
      sub = <span className="truncate">非生产体验</span>;
    } else {
      main = <span className="text-[14.5px] font-bold text-emerald-700 dark:text-emerald-400">¥0 免费</span>;
      sub = tableCompact ? (
        <>
          <span className="shrink-0 rounded bg-emerald-50 px-1 py-px text-[10px] font-semibold leading-tight text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
            0元体验
          </span>
          {inlineMeta && (
            <>
              <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
              {inlineMeta}
            </>
          )}
        </>
      ) : (
        <span className={compactScaleWrapCls}>
          <OfficialPriceScaleBar fold={0} isFree compact />
        </span>
      );
    }
  } else if (isPerCall) {
    const callsForTen = callCny != null && callCny > 0 ? Math.floor(10 / callCny) : null;
    if (variant === "output") {
      main = <span className="text-[13px] font-medium text-slate-600 dark:text-slate-300">按次计费</span>;
      sub = <span className="truncate">{gradeLabel || "固定单次扣费"}</span>;
    } else {
      main = (
        <span className="text-[15px] font-bold">
          {callCny != null ? fmtMoney(callCny) : "—"}
          <span className="ml-0.5 text-[11px] font-normal text-slate-400">/次</span>
        </span>
      );
      sub = (
        <>
          <span className="min-w-0 truncate">
            {callsForTen != null && callsForTen > 0 ? `¥10≈${callsForTen.toLocaleString()}次` : "按次扣费"}
          </span>
          {rateSourceHint}
        </>
      );
    }
    tip = [rateVerifyTip, tip].filter(Boolean).join("；");
  } else {
    const fold = truth?.officialDiscountFold;
    const hasFoldBar = isFiniteNum(fold) && fold > 0;
    const showFold = hasFoldBar && fold < 10;
    const cacheTxt = isFiniteNum(cacheCny) ? `缓${fmtCompactCny(cacheCny)}` : null;
    const topupTag =
      isFiniteNum(topupPrice) && topupPrice > 0
        ? `¥${Number(topupPrice.toFixed(topupPrice < 1 ? 2 : 1))}=$1`
        : null;
    const inVal = fmtCompactCny(inputCny);
    const outVal = fmtCompactCny(outputCny);

    if (variant === "input") {
      main = (
        <span className="inline-flex items-baseline gap-0.5 text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
          <span>{inVal}</span>
          <span className="text-[10.5px] font-normal text-slate-400">/M</span>
        </span>
      );
      sub = (
        <>
          {hasFoldBar && (
            <span className={compactScaleWrapCls}>
              <OfficialPriceScaleBar fold={fold} isExtremeLow={isExtremeLow} compact />
            </span>
          )}
          {rateSourceHint}
        </>
      );
    } else if (variant === "output") {
      if (sortField === "cache" && isFiniteNum(cacheCny)) {
        main = (
          <span className="inline-flex items-baseline gap-0.5 text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
            <span>{fmtCompactCny(cacheCny)}</span>
            <span className="text-[10.5px] font-normal text-slate-400">缓/M</span>
          </span>
        );
        sub = <span className="truncate">出 {outVal}/M</span>;
      } else {
        main = (
          <span className="inline-flex items-baseline gap-0.5 text-[14.5px] font-semibold tracking-tight text-slate-800 dark:text-slate-100">
            <span>{outVal}</span>
            <span className="text-[10.5px] font-normal text-slate-400">/M</span>
          </span>
        );
        sub = (
          <span className="truncate">
            {isFiniteNum(cacheCny) ? `缓存 ${fmtCompactCny(cacheCny)}` : "缓存未公开"}
          </span>
        );
      }
    } else if (sortField === "cache" && isFiniteNum(cacheCny)) {
      main = (
        <span className="text-[14.5px] font-bold tracking-tight">
          {fmtCompactCny(cacheCny)}
          <span className="ml-0.5 text-[10.5px] font-normal text-slate-400">缓/M</span>
        </span>
      );
      sub = (
        <>
          {hasFoldBar && (
            <span className={compactScaleWrapCls}>
              <OfficialPriceScaleBar fold={fold} isExtremeLow={isExtremeLow} compact />
            </span>
          )}
          {rateSourceHint}
        </>
      );
    } else {
      main = (
        <span className="inline-flex items-baseline gap-0.5 tracking-tight">
          <span
            className={
              sortField === "output"
                ? "text-[14.5px] font-semibold text-slate-700 dark:text-slate-300"
                : tableCompact
                  ? "text-[16px] font-bold text-slate-950 dark:text-white"
                  : "text-[14.5px] font-bold"
            }
          >
            {inVal}
          </span>
          <span className="text-[10.5px] font-normal text-slate-400">入</span>
          <span className="mx-0.5 text-[11px] font-normal text-slate-300 dark:text-slate-600">/</span>
          <span
            className={
              sortField === "output"
                ? "text-[16px] font-bold text-slate-950 dark:text-white"
                : tableCompact
                  ? "text-[14px] font-semibold text-slate-700 dark:text-slate-200"
                  : "text-[14.5px] font-semibold text-slate-800 dark:text-slate-200"
            }
          >
            {outVal}
          </span>
          <span className="text-[10.5px] font-normal text-slate-400">出</span>
          {cacheTxt && (
            <span
              className="ml-2 text-[11px] font-medium text-cyan-600/90 dark:text-cyan-400/90"
              title={`缓存读取单价：${fmtMoney(cacheCny!)} / 百万 Token`}
            >
              {cacheTxt}
            </span>
          )}
        </span>
      );
      sub = tableCompact ? (
        <>
          {hasFoldBar && (
            <span
              className={`shrink-0 rounded px-1.5 py-[1px] text-[10.5px] font-semibold leading-tight ${
                isExtremeLow
                  ? "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                  : fold <= 3.5
                    ? "bg-emerald-50/90 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "bg-slate-100/90 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
              title={`相对当前模型官网 API 同口径价格约 ${fmtFold(fold)} 折`}
            >
              {fold >= 10 ? "≥官网" : `${fmtFold(fold)}折`}
            </span>
          )}
          {topupTag && (
            <span
              className="hidden sm:inline shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400"
              title={`站内充值汇率：${topupTag}（每 $1 额度实付人民币）`}
            >
              {topupTag}
            </span>
          )}
          {rateSourceHint && (
            <>
              {(hasFoldBar || topupTag) && <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>}
              {rateSourceHint}
            </>
          )}
          {inlineMeta && (
            <>
              <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
              {inlineMeta}
            </>
          )}
        </>
      ) : (
        <>
          {hasFoldBar && (
            <span className={compactScaleWrapCls}>
              <OfficialPriceScaleBar fold={fold} isExtremeLow={isExtremeLow} compact />
            </span>
          )}
          {topupTag && (
            <span
              className="hidden sm:inline shrink-0 rounded bg-slate-100/90 px-1 py-px text-[9.5px] font-medium text-slate-600 dark:bg-slate-800/80 dark:text-slate-300"
              title={`站内充值汇率：${topupTag}（每 $1 额度实付人民币）`}
            >
              {topupTag}
            </span>
          )}
          {rateSourceHint}
        </>
      );
    }
    tip = [
      rateVerifyTip,
      showFold ? `相对当前模型官网 API 同口径价格约 ${fmtFold(fold)} 折（官网 API 为 10 折）` : "",
      `按量单价（每百万 Token）：输入 ${fmtMoney(inputCny)} / 输出 ${fmtMoney(outputCny)}`,
      isFiniteNum(cacheCny) ? `缓存读取 ${fmtMoney(cacheCny)}` : "该站未公开缓存价，不做猜测",
      tip,
    ]
      .filter(Boolean)
      .join("；");
  }

  return (
    <div className={tableCompact ? "min-w-0 space-y-1.5 tnum" : "min-w-0 tnum"} title={tip || undefined}>
      <div className={tableCompact ? "flex h-[22px] items-center gap-1.5 whitespace-nowrap" : "flex items-center gap-1.5 whitespace-nowrap"}>
        <span className={`truncate ${mainCls}`}>{main}</span>
        {variant !== "output" && riskPill}
        {variant !== "input" && detailBtn}
      </div>
      <div
        className={
          tableCompact
            ? "flex h-[18px] min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] leading-[18px] text-slate-400 dark:text-slate-500"
            : `flex min-w-0 items-center gap-1 overflow-hidden ${subCls}`
        }
      >
        {sub}
        {!tableCompact && inlineTrailing && trailingTag}
      </div>
      {!tableCompact && trailingTag && !inlineTrailing && (
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px] leading-[13px]">
          {trailingTag}
        </div>
      )}
    </div>
  );
}
