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
  const savPill =
    savingsPct != null ? (
      savingsPct >= 0 ? (
        <span className="inline-flex items-center rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900">
          省{savingsPct}%
        </span>
      ) : (
        <span className="inline-flex items-center rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900">
          高{-savingsPct}%
        </span>
      )
    ) : null;

  if (mode === "token") {
    return (
      <div className="tnum">
        <div className="flex items-baseline gap-1.5 flex-wrap">
          <span className="text-[17px] font-extrabold tracking-tight text-rose-700 dark:text-rose-400">
            {fmtMoney(inputCny)}
            <span className="text-xs font-medium text-slate-400"> / {fmtMoney(outputCny)}</span>
          </span>
          {savPill}
        </div>
        <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
          百万字输入 / 输出{groupName && groupName !== "default" ? ` · ${groupName}` : ""}
        </div>
      </div>
    );
  }

  const tenLbl = fmtTenBudget(monthlyCny);
  return (
    <div className="tnum">
      <div className="flex items-baseline gap-1.5 flex-wrap">
        <span className="text-[18px] font-extrabold tracking-tight text-rose-700 dark:text-rose-400">
          {fmtMoney(monthlyCny)}
          <span className="text-xs font-semibold text-slate-400 ml-0.5">/月</span>
        </span>
        {savPill}
      </div>
      <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
        输入 {fmtMoney(inputCny)}/百万{tenLbl ? ` · ${tenLbl}` : ""}
      </div>
    </div>
  );
}
