import { fmtMoney, fmtTenBudget } from "@relay/shared";

interface Props {
  mode: "month" | "token";
  monthlyCny: number | null;
  inputCny: number | null;
  outputCny: number | null;
  savingsPct: number | null;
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

export function PriceDisplay({
  mode,
  monthlyCny,
  inputCny,
  outputCny,
  savingsPct,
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
  const isFree = isPerCall
    ? callCny === 0
    : mode === "month"
      ? monthlyCny === 0
      : inputCny === 0 && (outputCny == null || outputCny === 0);

  let savPill = null;
  if (isFree) {
    savPill = (
      <span className="inline-flex items-center whitespace-nowrap rounded-md bg-emerald-50 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
        免费
      </span>
    );
  } else if (isPerCall) {
    savPill = (
      <span className="inline-flex items-center whitespace-nowrap rounded-md bg-indigo-50 px-2 py-0.5 text-[11.5px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
        按次计费
      </span>
    );
  } else if (savingsPct != null) {
    if (savingsPct > 0) {
      const cappedPct = Math.min(99, Math.round(savingsPct));
      savPill = (
        <span className="inline-flex items-center whitespace-nowrap rounded-md bg-emerald-50 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
          省 {cappedPct}%
        </span>
      );
    } else if (savingsPct === 0) {
      savPill = (
        <span className="inline-flex items-center whitespace-nowrap rounded-md bg-slate-100 px-2 py-0.5 text-[11.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          与官网接近
        </span>
      );
    } else {
      savPill = (
        <span className="inline-flex items-center whitespace-nowrap rounded-md bg-rose-50 px-2 py-0.5 text-[11.5px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
          高 {Math.abs(Math.round(savingsPct))}%
        </span>
      );
    }
  }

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

  if (compact) {
    let compactPill = null;
    if (isFree) {
      compactPill = (
        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-emerald-50 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
          免费
        </span>
      );
    } else if (isPerCall) {
      compactPill = (
        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-indigo-50 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
          按次
        </span>
      );
    } else if (savingsPct != null) {
      if (savingsPct > 0) {
        compactPill = (
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-emerald-50 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
            省{Math.min(99, Math.round(savingsPct))}%
          </span>
        );
      } else if (savingsPct === 0) {
        compactPill = (
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-slate-100 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            近官网
          </span>
        );
      } else {
        compactPill = (
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-rose-50 px-1.5 py-[2px] text-[10.5px] font-medium leading-none text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
            高{Math.abs(Math.round(savingsPct))}%
          </span>
        );
      }
    }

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
        ? "0元免费用"
        : compactTenLabel(monthlyCny) || (mode === "token" ? "每百万Token" : "按量扣费");

    const mainNode = isPerCall ? (
      <span className={`text-[14px] font-semibold leading-[18px] ${isFree ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
        {fmtMoney(callCny)}
        <span className="text-[11px] font-normal text-slate-400">/次</span>
      </span>
    ) : mode === "token" ? (
      <span className="text-[13.5px] font-semibold leading-[18px] text-rose-600 dark:text-rose-400">
        {fmtMoney(inputCny)}
        <span className="text-[11px] font-normal text-slate-400">/{fmtMoney(outputCny)}</span>
      </span>
    ) : isFree ? (
      <span className="text-[14px] font-semibold leading-[18px] text-emerald-600 dark:text-emerald-400">
        ¥0<span className="text-[11px] font-normal text-emerald-600/70 dark:text-emerald-400/70">/月</span>
      </span>
    ) : (
      <span className="text-[14px] font-semibold leading-[18px] text-rose-600 dark:text-rose-400">
        {fmtMoney(monthlyCny)}
        <span className="text-[11px] font-normal text-slate-400">/月</span>
      </span>
    );

    const tip = `${mode === "month" && !isPerCall ? "按每天约 50 轮日常对话估算；" : ""}${unitTip}${
      showGroupBadge ? `；当前分组：${cleanGroup}` : ""
    }`;

    return (
      <div className="tnum" title={tip}>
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

  if (isPerCall) {
    const callsForTen = callCny != null && callCny > 0 ? Math.floor(10 / callCny) : null;
    return (
      <div className="tnum" title={unitTip}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span
            className={`text-[16.5px] font-semibold ${
              isFree ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}
          >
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
      <div className="tnum" title={unitTip}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="text-[16px] font-semibold text-rose-600 dark:text-rose-400">
            {fmtMoney(inputCny)}
            <span className="text-[13px] font-normal text-slate-400"> / {fmtMoney(outputCny)}</span>
          </span>
          {savPill}
        </div>
        <div className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
          按量输入 / 输出（每百万 Token）
        </div>
        {microBadgesRow}
        {detailToggleBtn}
      </div>
    );
  }

  if (isFree) {
    return (
      <div className="tnum" title={unitTip}>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="text-[16.5px] font-semibold text-emerald-600 dark:text-emerald-400">月估 ¥0</span>
          {savPill}
        </div>
        <div className="mt-1 text-[12.5px] font-medium text-emerald-700/90 dark:text-emerald-300/90">
          0 元免费使用
        </div>
        {microBadgesRow}
        {detailToggleBtn}
      </div>
    );
  }

  const rawTen = fmtTenBudget(monthlyCny);
  const tenLbl = rawTen ? rawTen.replace("¥10约用", "¥10 约用 ") : "";

  return (
    <div className="tnum" title={`按每天约 50 轮日常对话估算；${unitTip}`}>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-[16.5px] font-semibold text-rose-600 dark:text-rose-400">
          <span className="mr-0.5 text-[12.5px] font-normal text-slate-500 dark:text-slate-400">月估</span>
          {fmtMoney(monthlyCny)}
        </span>
        {savPill}
      </div>
      <div className="mt-1 text-[12.5px]">
        {tenLbl ? (
          <span className="font-medium text-slate-700 dark:text-slate-200">{tenLbl}</span>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">按实际用量扣费</span>
        )}
      </div>
      {microBadgesRow}
      {detailToggleBtn}
    </div>
  );
}
