import { fmtMoney, fmtTenBudget } from "@relay/shared";

interface Props {
  mode: "month" | "token";
  monthlyCny: number | null;
  inputCny: number | null;
  outputCny: number | null;
  savingsPct: number | null;
  groupName?: string;
}

export function PriceDisplay({ mode, monthlyCny, inputCny, outputCny, savingsPct, groupName }: Props) {
  const isFree =
    mode === "month"
      ? monthlyCny === 0
      : inputCny === 0 && (outputCny == null || outputCny === 0);

  let savPill = null;
  if (isFree) {
    savPill = (
      <span className="inline-flex items-center whitespace-nowrap rounded-md bg-emerald-50 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
        免费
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

  const groupSuffix = groupName && groupName !== "default" ? ` · ${groupName}` : "";
  const unitTip =
    inputCny != null
      ? `按量单价：输入 ${fmtMoney(inputCny)} / 输出 ${fmtMoney(outputCny)}（每 100 万 Token ≈ 60 万汉字）`
      : "每 100 万 Token ≈ 60 万汉字";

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
          按量输入 / 输出{groupSuffix}
        </div>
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
          0 元免费使用{groupSuffix}
        </div>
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
        {groupSuffix && <span className="text-slate-400">{groupSuffix}</span>}
      </div>
    </div>
  );
}
