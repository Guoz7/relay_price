import { AlertTriangle } from "lucide-react";
import { fmtMoney, fmtTenBudget, PRICE_ZONE_META, type PriceZone } from "@relay/shared";

interface Props {
  mode: "month" | "token";
  monthlyCny: number | null;
  inputCny: number | null;
  outputCny: number | null;
  savingsPct: number | null;
  priceZone?: PriceZone;
  groupName?: string;
  topupPrice?: number | null;
  cacheCny?: number | null;
  kind?: string;
  callCny?: number | null;
  groupCount?: number;
  expanded?: boolean;
  onToggleDetail?: () => void;
  compact?: boolean;
}

function compactTenLabel(monthlyCny: number | null): string {
  const raw = fmtTenBudget(monthlyCny);
  if (!raw) return "";
  return raw.replace("¥10约用", "¥10约").replace("个月", "月");
}

function buildSavingsNote(savingsPct: number | null): string {
  if (savingsPct == null || !Number.isFinite(savingsPct)) return "";
  if (savingsPct > 0) return `相对官网约省 ${Math.min(99, Math.round(savingsPct))}%`;
  if (savingsPct === 0) return "与官网单价接近";
  return `高于官网约 ${Math.abs(Math.round(savingsPct))}%`;
}

export function PriceDisplay({
  mode,
  monthlyCny,
  inputCny,
  outputCny,
  savingsPct,
  priceZone,
  groupName,
  topupPrice,
  cacheCny,
  kind,
  callCny,
  groupCount,
  expanded = false,
  onToggleDetail,
  compact = false,
}: Props) {
  const isPerCall = kind === "call" || (callCny != null && monthlyCny == null && inputCny == null);
  const isFree =
    priceZone === "free" ||
    (isPerCall
      ? callCny === 0
      : mode === "month"
        ? monthlyCny === 0
        : inputCny === 0 && (outputCny == null || outputCny === 0));

  const effectiveZone: PriceZone | undefined = priceZone ?? (isFree ? "free" : undefined);
  const zoneMeta = effectiveZone ? PRICE_ZONE_META[effectiveZone] : null;
  const savingsNote = buildSavingsNote(savingsPct);

  // Calm typography: break bright-red "cheapest-only" conditioning
  const primaryPriceColorCls = isFree
    ? "text-emerald-700 dark:text-emerald-400"
    : effectiveZone === "extreme-low-risk"
      ? "text-amber-700 dark:text-amber-400"
      : "text-slate-900 dark:text-slate-100";

  const renderZoneBadge = (isCompactBadge: boolean) => {
    const baseCls = isCompactBadge
      ? "inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-medium leading-none"
      : "inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium";

    if (effectiveZone === "extreme-low-risk") {
      const tip = [PRICE_ZONE_META["extreme-low-risk"].description, savingsNote].filter(Boolean).join("；");
      return (
        <span
          className={`${baseCls} bg-amber-50 text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80`}
          title={tip}
        >
          <AlertTriangle className={isCompactBadge ? "h-2.5 w-2.5 text-rose-600 dark:text-rose-400" : "h-3 w-3 text-rose-600 dark:text-rose-400"} />
          <span>{isCompactBadge ? "极低风险" : "极低价·需核实"}</span>
        </span>
      );
    }

    if (effectiveZone === "free") {
      return (
        <span
          className={`${baseCls} bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900/70`}
          title={PRICE_ZONE_META.free.description}
        >
          {isCompactBadge ? "免费试水" : "免费试水"}
        </span>
      );
    }

    if (effectiveZone === "low-watch") {
      const tip = [PRICE_ZONE_META["low-watch"].description, savingsNote].filter(Boolean).join("；");
      return (
        <span
          className={`${baseCls} bg-amber-50/85 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70`}
          title={tip}
        >
          {isCompactBadge ? "低价观察" : "低价·看稳健"}
        </span>
      );
    }

    if (effectiveZone === "premium") {
      const tip = [PRICE_ZONE_META.premium.description, savingsNote].filter(Boolean).join("；");
      return (
        <span
          className={`${baseCls} bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/75 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/70`}
          title={tip}
        >
          {isCompactBadge ? "溢价服务" : "溢价·看服务"}
        </span>
      );
    }

    if (isPerCall) {
      return (
        <span
          className={`${baseCls} bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300`}
          title={zoneMeta?.description}
        >
          {isCompactBadge ? "按次" : "按次计费"}
        </span>
      );
    }

    if (savingsPct != null) {
      if (savingsPct > 0) {
        const cappedPct = Math.min(99, Math.round(savingsPct));
        return (
          <span
            className={`${baseCls} bg-emerald-50/80 text-emerald-700 ring-1 ring-emerald-200/60 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60`}
            title={zoneMeta ? `${zoneMeta.description}；相对官网约省 ${cappedPct}%` : `相对官网约省 ${cappedPct}%`}
          >
            {isCompactBadge ? `省${cappedPct}%` : `省 ${cappedPct}%`}
          </span>
        );
      }
      if (savingsPct === 0) {
        return (
          <span
            className={`${baseCls} bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300`}
            title={zoneMeta?.description}
          >
            {isCompactBadge ? "近官网" : "与官网接近"}
          </span>
        );
      }
      return (
        <span
          className={`${baseCls} bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700`}
          title={zoneMeta ? `${zoneMeta.description}；高于官网约 ${Math.abs(Math.round(savingsPct))}%` : undefined}
        >
          {isCompactBadge ? `高${Math.abs(Math.round(savingsPct))}%` : `高 ${Math.abs(Math.round(savingsPct))}%`}
        </span>
      );
    }

    return null;
  };

  const cleanGroup = groupName?.trim() || "";
  const showGroupBadge = cleanGroup !== "" && cleanGroup.toLowerCase() !== "default";
  const hasTopup = topupPrice != null && Number.isFinite(topupPrice) && topupPrice > 0;
  const hasCache = cacheCny != null && Number.isFinite(cacheCny);
  const hasMicroBadges = hasTopup || hasCache || showGroupBadge;

  const unitTip = isPerCall
    ? `按次计费：每次调用 ${fmtMoney(callCny)}`
    : inputCny != null
      ? `按量单价：输入 ${fmtMoney(inputCny)} / 输出 ${fmtMoney(outputCny)}（每 100 万 Token ≈ 60 万汉字）${
          hasCache ? `；缓存读取 ${fmtMoney(cacheCny)}` : ""
        }`
      : "每 100 万 Token ≈ 60 万汉字";

  const fullTipParts = [
    mode === "month" && !isPerCall ? "按每天约 50 轮日常对话估算" : "",
    unitTip,
    zoneMeta ? `价格带：${zoneMeta.label}（${zoneMeta.description}）` : "",
    effectiveZone === "low-watch" && savingsNote ? savingsNote : "",
    showGroupBadge ? `当前分组：${cleanGroup}` : "",
  ].filter(Boolean);

  if (compact) {
    const compactPill = renderZoneBadge(true);

    const compactDetailBtn = onToggleDetail ? (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleDetail();
        }}
        aria-expanded={expanded}
        title={
          groupCount && groupCount > 1
            ? `展开单价拆解、全部 ${groupCount} 个分组报价与个人用量计算器`
            : "展开单价拆解、官网对照与个人用量计算器"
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

    const topupTag = hasTopup ? (
      <span
        className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1 py-[1px] text-[10px] font-medium leading-tight ${
          topupPrice! <= 2.5
            ? "bg-emerald-50/90 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
        }`}
        title={`充值折算：每充 ¥${Number(topupPrice!.toFixed(2))} 可获 $1 站内额度，已折算进展示价格`}
      >
        ¥{Number(topupPrice!.toFixed(2))}=$1
      </span>
    ) : null;

    const callsForTen = isPerCall && callCny != null && callCny > 0 ? Math.floor(10 / callCny) : null;
    const subPrimaryText = isPerCall
      ? isFree
        ? "0元按次"
        : callsForTen != null && callsForTen > 0
          ? `¥10约${callsForTen.toLocaleString()}次`
          : "按次扣费"
      : isFree
        ? "0元体验"
        : compactTenLabel(monthlyCny) || (mode === "token" ? "每百万Token" : "按量扣费");

    const mainNode = isPerCall ? (
      <span className={`text-[14px] font-semibold leading-[18px] ${primaryPriceColorCls}`}>
        {fmtMoney(callCny)}
        <span className="text-[11px] font-normal text-slate-400">/次</span>
      </span>
    ) : mode === "token" ? (
      <span className={`text-[13.5px] font-semibold leading-[18px] ${primaryPriceColorCls}`}>
        {fmtMoney(inputCny)}
        <span className="text-[11px] font-normal text-slate-400">/{fmtMoney(outputCny)}</span>
      </span>
    ) : isFree ? (
      <span className={`text-[14px] font-semibold leading-[18px] ${primaryPriceColorCls}`}>
        ¥0<span className="text-[11px] font-normal text-emerald-600/70 dark:text-emerald-400/70">/月</span>
      </span>
    ) : (
      <span className={`text-[14px] font-semibold leading-[18px] ${primaryPriceColorCls}`}>
        {fmtMoney(monthlyCny)}
        <span className="text-[11px] font-normal text-slate-400">/月</span>
      </span>
    );

    return (
      <div className="tnum" title={fullTipParts.join("；")}>
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          {mainNode}
          {compactPill}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-[11px] leading-[16px] text-slate-500 dark:text-slate-400">
          <span className="font-medium text-slate-600 dark:text-slate-300">{subPrimaryText}</span>
          {topupTag}
          {compactDetailBtn}
        </div>
      </div>
    );
  }

  const savPill = renderZoneBadge(false);

  const microBadgesRow = hasMicroBadges ? (
    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] leading-tight">
      {hasTopup && (
        <span
          className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 font-medium ${
            topupPrice! <= 2.5
              ? "bg-emerald-50/90 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          }`}
          title={`充值折算：每充 ¥${Number(topupPrice!.toFixed(2))} 可获 $1 站内额度，已折算进展示价格`}
        >
          ¥{Number(topupPrice!.toFixed(2))}=$1
        </span>
      )}
      {hasCache && (
        <span
          className="inline-flex items-center whitespace-nowrap rounded bg-blue-50/90 px-1.5 py-0.5 font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
          title={`支持长对话缓存折扣：缓存读取 ${fmtMoney(cacheCny)} / 百万 Token`}
        >
          缓存折扣
        </span>
      )}
      {showGroupBadge && (
        <span
          className="inline-flex max-w-[120px] items-center truncate rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          title={`当前报价分组：${cleanGroup}${groupCount && groupCount > 1 ? `（该站共 ${groupCount} 个分组）` : ""}`}
        >
          {cleanGroup}
        </span>
      )}
    </div>
  ) : null;

  const detailToggleBtn = onToggleDetail ? (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleDetail();
        }}
        aria-expanded={expanded}
        title={
          groupCount && groupCount > 1
            ? `展开单价拆解、全部 ${groupCount} 个分组报价与个人用量计算器`
            : "展开单价拆解、官网对照与个人用量计算器"
        }
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
          expanded
            ? "bg-blue-600 text-white shadow-2xs hover:bg-blue-700"
            : "bg-slate-100/90 text-slate-600 hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
        }`}
      >
        {expanded ? "收起明细 ▴" : "价格明细 ▾"}
      </button>
    </div>
  ) : null;

  const calmLowWatchSub =
    effectiveZone === "low-watch" && savingsPct != null && savingsPct > 0
      ? ` · 约省 ${Math.min(99, Math.round(savingsPct))}%`
      : "";

  if (isPerCall) {
    const callsForTen = callCny != null && callCny > 0 ? Math.floor(10 / callCny) : null;
    return (
      <div className="tnum" title={fullTipParts.join("；")}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className={`text-[16.5px] font-semibold ${primaryPriceColorCls}`}>
            {fmtMoney(callCny)}
            <span className="text-[12.5px] font-normal text-slate-500 dark:text-slate-400">/次</span>
          </span>
          {savPill}
        </div>
        <div className="mt-1 text-[12.5px] text-slate-600 dark:text-slate-300">
          {isFree
            ? "0 元按次免费调用"
            : callsForTen != null && callsForTen > 0
              ? `¥10 约用 ${callsForTen.toLocaleString()} 次`
              : "按调用次数扣费"}
        </div>
        {microBadgesRow}
        {detailToggleBtn}
      </div>
    );
  }

  if (mode === "token") {
    return (
      <div className="tnum" title={fullTipParts.join("；")}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className={`text-[16px] font-semibold ${primaryPriceColorCls}`}>
            {fmtMoney(inputCny)}
            <span className="text-[13px] font-normal text-slate-400"> / {fmtMoney(outputCny)}</span>
          </span>
          {savPill}
        </div>
        <div className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
          按量输入 / 输出（每百万 Token）{calmLowWatchSub}
        </div>
        {microBadgesRow}
        {detailToggleBtn}
      </div>
    );
  }

  if (isFree) {
    return (
      <div className="tnum" title={fullTipParts.join("；")}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className={`text-[16.5px] font-semibold ${primaryPriceColorCls}`}>月估 ¥0</span>
          {savPill}
        </div>
        <div className="mt-1 text-[12.5px] font-medium text-emerald-700/90 dark:text-emerald-300/90">
          0 元免费试水（建议非生产使用）
        </div>
        {microBadgesRow}
        {detailToggleBtn}
      </div>
    );
  }

  const rawTen = fmtTenBudget(monthlyCny);
  const tenLbl = rawTen ? rawTen.replace("¥10约用", "¥10 约用 ") : "";

  return (
    <div className="tnum" title={fullTipParts.join("；")}>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className={`text-[16.5px] font-semibold ${primaryPriceColorCls}`}>
          <span className="mr-0.5 text-[12.5px] font-normal text-slate-500 dark:text-slate-400">月估</span>
          {fmtMoney(monthlyCny)}
        </span>
        {savPill}
      </div>
      <div className="mt-1 text-[12.5px]">
        {tenLbl ? (
          <span className="font-medium text-slate-700 dark:text-slate-200">
            {tenLbl}
            {calmLowWatchSub && <span className="font-normal text-slate-500 dark:text-slate-400">{calmLowWatchSub}</span>}
          </span>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">
            按实际用量扣费{calmLowWatchSub}
          </span>
        )}
      </div>
      {microBadgesRow}
      {detailToggleBtn}
    </div>
  );
}
