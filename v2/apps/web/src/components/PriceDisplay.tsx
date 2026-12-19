import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import {
  fmtMoney,
  fmtTenBudget,
  PRICE_ZONE_META,
  type EvidenceGrade,
  type PriceZone,
  type SevenGatePassport,
} from "@relay/shared";
import type { RowTruth } from "../lib/api";

/**
 * True when the station's topup rate is unverified (L-D) or conflicting, so a CNY unit price would be a guess.
 * Confirmed-but-expired rates (`VERIFIED` / `MULTI_SOURCE` downgraded to L-D by age) are not guarded.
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

interface Props {
  monthlyCny: number | null;
  inputCny: number | null;
  outputCny: number | null;
  priceZone?: PriceZone;
  cacheCny?: number | null;
  kind?: string;
  callCny?: number | null;
  groupCount?: number;
  expanded?: boolean;
  onToggleDetail?: () => void;
  /** Rate verification grade of the station; drives the `~` / `≈` estimate prefix. */
  rateGrade?: EvidenceGrade;
  /** L-D / conflicting rate: render the original-site price and an honest CNY interval instead of a guessed number. */
  rateGuarded?: boolean;
  /** Short reason shown under the original price when no interval is available. */
  guardReason?: string;
  /** Model-level truth (official discount fold, raw USD price, CNY interval). */
  truth?: Pick<RowTruth, "officialDiscountFold" | "rawUsdIn" | "rawUsdOut" | "cnyInRange" | "cnyOutRange">;
  /** Active market sort column so the main bold number matches what the user sorted by. */
  sortField?: string;
  /** Desktop split columns ("input" / "output") or unified ("full") for mobile/grid cards. */
  variant?: "full" | "input" | "output";
}

const GRADE_LABEL: Partial<Record<EvidenceGrade, string>> = {
  "L-A": "实扣已核",
  "L-B": "已核汇率",
  "L-C": "自报汇率",
};
const GRADE_TIP: Partial<Record<EvidenceGrade, string>> = {
  "L-A": "已核实实付汇率",
  "L-B": "公告/多源交叉确认汇率",
  "L-C": "站点自报汇率，未实扣核实",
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
  kind,
  callCny,
  groupCount,
  expanded = false,
  onToggleDetail,
  rateGrade,
  rateGuarded = false,
  guardReason,
  truth,
  sortField,
  variant = "full",
}: Props) {
  const isPerCall = kind === "call" || (callCny != null && monthlyCny == null && inputCny == null);
  const isFree =
    priceZone === "free" ||
    (isPerCall ? callCny === 0 : inputCny === 0 && (outputCny == null || outputCny === 0));
  const zoneMeta = priceZone ? PRICE_ZONE_META[priceZone] : null;
  const isExtremeLow = priceZone === "extreme-low-risk";
  const gradeLabel = rateGrade ? GRADE_LABEL[rateGrade] : undefined;
  const gradeTip = rateGrade ? GRADE_TIP[rateGrade] : undefined;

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
          ? `展开单价拆解、全部 ${groupCount} 个分组报价与按官网 API 基准的用量计算器`
          : "展开单价拆解、官网对照与按官网 API 基准的用量计算器"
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
        <span className="font-semibold text-slate-500 dark:text-slate-400">
          {isFiniteNum(rawOut) ? `原站 ${fmtUsd(rawOut)}/M` : "见明细"}
        </span>
      );
      sub = <span>{outRange ? `${outRange} 待核` : "汇率未核实"}</span>;
    } else {
      main = (
        <span className="font-semibold text-slate-500 dark:text-slate-400">
          {isFiniteNum(rawIn) ? `原站 ${fmtUsd(rawIn)}/M` : isPerCall ? "按次 · 汇率未核实" : "汇率未核实"}
        </span>
      );
      sub = inRange ? (
        <span>{inRange} 汇率未核</span>
      ) : (
        <span>{guardReason || "充值汇率未核实，不折算人民币"}</span>
      );
    }
    tip = [
      "充值汇率未核实，页面不给出单一人民币价，避免误导",
      isFiniteNum(rawIn) ? `原站标价：输入 ${fmtUsd(rawIn)}/M${isFiniteNum(rawOut) ? ` · 输出 ${fmtUsd(rawOut)}/M` : ""}` : "",
      inRange ? `折合人民币区间：输入 ${inRange}${outRange ? ` · 输出 ${outRange}` : ""}` : "",
    ]
      .filter(Boolean)
      .join("；");
  } else if (isFree) {
    if (variant === "output") {
      main = <span className="font-semibold text-emerald-700 dark:text-emerald-400">¥0</span>;
      sub = <span>建议非生产使用</span>;
    } else {
      main = <span className="font-semibold text-emerald-700 dark:text-emerald-400">免费</span>;
      sub = <span>{isPerCall ? "0 元按次调用" : "0 元体验通道"}</span>;
    }
  } else if (isPerCall) {
    const callsForTen = callCny != null && callCny > 0 ? Math.floor(10 / callCny) : null;
    if (variant === "output") {
      main = <span className="text-[13px] font-medium text-slate-600 dark:text-slate-300">按次计费</span>;
      sub = <span>{gradeLabel || "固定单次扣费"}</span>;
    } else {
      main = (
        <span className="text-[15px] font-bold">
          {callCny != null ? fmtMoney(callCny) : "—"}
          <span className="ml-0.5 text-[11px] font-normal text-slate-400">/次</span>
        </span>
      );
      sub = (
        <span>
          {callsForTen != null && callsForTen > 0 ? `¥10约${callsForTen.toLocaleString()}次` : "按次扣费"}
          {gradeLabel ? ` · ${gradeLabel}` : ""}
        </span>
      );
    }
    tip = [gradeTip, tip].filter(Boolean).join("；");
  } else {
    const fold = truth?.officialDiscountFold;
    const showFold = isFiniteNum(fold) && fold > 0 && fold < 10;
    const foldTone = !showFold
      ? null
      : fold <= 3.0
        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
        : fold <= 6.5
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900"
          : "bg-slate-100 text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700";
    const foldBadge = showFold && foldTone ? (
      <span
        className={`inline-flex shrink-0 items-center rounded px-1.5 py-[1px] text-[10.5px] font-semibold leading-tight ${foldTone}`}
        title={`按同等用量估算，约为官网 API 价格的 ${Math.round(fold * 10)}%`}
      >
        官网{fmtFold(fold)}折
      </span>
    ) : isFiniteNum(fold) && fold >= 10 ? (
      <span className="inline-flex shrink-0 items-center rounded bg-slate-100 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        ≥官网价
      </span>
    ) : null;

    const cacheTxt = isFiniteNum(cacheCny) ? `缓 ${fmtCompactCny(cacheCny)}` : "缓未公开";
    const inVal = fmtCompactCny(inputCny);
    const outVal = fmtCompactCny(outputCny);

    if (variant === "input") {
      if (sortField === "price" && isFiniteNum(monthlyCny)) {
        main = (
          <span className="text-[15.5px] font-bold tracking-tight">
            {fmtMoney(monthlyCny)}
            <span className="ml-0.5 text-[11px] font-normal text-slate-400">/月</span>
          </span>
        );
        sub = (
          <span className="inline-flex items-center gap-1.5 truncate">
            {foldBadge}
            <span className="truncate">入 {inVal}/M</span>
          </span>
        );
      } else {
        main = (
          <span className="inline-flex items-baseline gap-0.5 text-[15.5px] font-bold tracking-tight text-slate-900 dark:text-white">
            <span>{inVal}</span>
            <span className="text-[10.5px] font-normal text-slate-400">/M</span>
          </span>
        );
        sub = (
          <span className="inline-flex items-center gap-1.5 truncate">
            {foldBadge}
            {isFiniteNum(monthlyCny) && (
              <span className="truncate">月约{fmtMoney(monthlyCny)}</span>
            )}
          </span>
        );
      }
    } else if (variant === "output") {
      if (sortField === "cache" && isFiniteNum(cacheCny)) {
        main = (
          <span className="inline-flex items-baseline gap-0.5 text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
            <span>{fmtCompactCny(cacheCny)}</span>
            <span className="text-[10.5px] font-normal text-slate-400">缓存</span>
          </span>
        );
        sub = <span className="truncate">输出 {outVal}/M</span>;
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
    } else if (sortField === "price" && isFiniteNum(monthlyCny)) {
      main = (
        <span className="text-[14.5px] font-bold tracking-tight">
          {fmtMoney(monthlyCny)}
          <span className="ml-0.5 text-[11px] font-normal text-slate-400">/月</span>
        </span>
      );
      sub = (
        <span className="inline-flex items-center gap-1 truncate">
          {foldBadge}
          <span className="truncate">
            入 {inVal} · 出 {outVal}
          </span>
        </span>
      );
    } else if (sortField === "cache" && isFiniteNum(cacheCny)) {
      main = (
        <span className="text-[14.5px] font-bold tracking-tight">
          {fmtCompactCny(cacheCny)}
          <span className="ml-0.5 text-[11px] font-normal text-slate-400">缓存</span>
        </span>
      );
      sub = (
        <span className="inline-flex items-center gap-1 truncate">
          {foldBadge}
          <span className="truncate">
            入 {inVal} · 出 {outVal}
          </span>
        </span>
      );
    } else {
      main = (
        <span className="inline-flex items-baseline gap-0.5 text-[14px] font-bold tracking-tight">
          <span className={sortField === "output" ? "font-semibold text-slate-700 dark:text-slate-300" : undefined}>{inVal}</span>
          <span className="text-[10.5px] font-normal text-slate-400">入</span>
          <span className="mx-0.5 text-[11px] font-normal text-slate-300 dark:text-slate-600">/</span>
          <span className={sortField === "output" ? "text-[14.5px] font-bold text-slate-950 dark:text-white" : "font-semibold text-slate-800 dark:text-slate-200"}>
            {outVal}
          </span>
          <span className="text-[10.5px] font-normal text-slate-400">出</span>
        </span>
      );
      sub = (
        <span className="inline-flex items-center gap-1 truncate">
          {foldBadge}
          <span className="truncate">{cacheTxt}</span>
          {monthlyCny != null && compactTen(monthlyCny) && !foldBadge && (
            <span className="truncate">· {compactTen(monthlyCny)}</span>
          )}
        </span>
      );
    }
    tip = [
      gradeTip,
      showFold ? `相对当前模型官网 API 同口径价格约 ${fmtFold(fold)} 折（官网 API 为 10 折）` : "",
      `按量单价（每百万 Token）：输入 ${fmtMoney(inputCny)} / 输出 ${fmtMoney(outputCny)}`,
      isFiniteNum(cacheCny) ? `缓存读取 ${fmtMoney(cacheCny)}` : "该站未公开缓存价，不做猜测",
      tip,
    ]
      .filter(Boolean)
      .join("；");
  }

  return (
    <div className="min-w-0 tnum" title={tip || undefined}>
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className={`truncate ${mainCls}`}>{main}</span>
        {variant !== "output" && riskPill}
        {variant !== "input" && detailBtn}
      </div>
      <div className={`truncate ${subCls}`}>{sub}</div>
    </div>
  );
}

function compactTen(monthlyCny: number): string {
  const raw = fmtTenBudget(monthlyCny);
  return raw ? raw.replace("¥10约用", "¥10约").replace("个月", "月") : "";
}
