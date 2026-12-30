import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { AnalyticsFrontierPoint } from "@relay/shared";
import { fmtCompactPrice } from "../../charts/chartTheme";

type BenchSortCol = "saveP50" | "saveP25" | "p50" | "p25" | "offIn" | "n" | "aa" | "coding";

interface FrontierBenchTableProps {
  items: ReadonlyArray<AnalyticsFrontierPoint>;
}

export function FrontierBenchTable({ items }: FrontierBenchTableProps) {
  const [sortCol, setSortCol] = useState<BenchSortCol>("saveP50");
  const [sortAsc, setSortAsc] = useState<boolean>(false);

  const sorted = useMemo(() => {
    return [...items].sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      if (av == null && bv == null) return a.label.localeCompare(b.label);
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortAsc ? av - bv : bv - av;
    });
  }, [items, sortCol, sortAsc]);

  const toggleSort = (col: BenchSortCol) => {
    if (sortCol === col) {
      setSortAsc((p) => !p);
    } else {
      setSortCol(col);
      setSortAsc(col === "p50" || col === "p25");
    }
  };

  return (
    <section className="space-y-2.5">
      <div>
        <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
          CLEAN PRICING BENCHMARK · {items.length} FLAGSHIP MODELS
        </div>
        <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
          全网 {items.length} 款主力模型干净定价基准表（剔除 kiro / 逆向 / 福利）
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          用于自营定价对标与批量采购底价复核，点击列头可实时排序
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12px] tnum">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="py-2 pr-2 font-semibold">模型名称</th>
              <th className="py-2 pr-2 font-semibold">家族</th>
              {(
                [
                  ["offIn", "官方 ¥/M"],
                  ["p25", "前25% P25"],
                  ["p50", "中位 P50"],
                  ["saveP50", "中位省幅"],
                  ["saveP25", "P25 省幅"],
                  ["n", "干净站数"],
                  ["aa", "AA 智力"],
                  ["coding", "AA 编程"],
                ] as const
              ).map(([col, label]) => (
                <th key={col} className="py-2 px-1.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => toggleSort(col)}
                    className="inline-flex items-center gap-0.5 hover:text-slate-900 dark:hover:text-white"
                  >
                    {label}
                    {sortCol === col &&
                      (sortAsc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.slug}
                className="border-b border-slate-100 hover:bg-slate-50/70 dark:border-slate-800/80 dark:hover:bg-slate-800/40"
              >
                <td className="py-2 pr-2 font-semibold text-slate-900 dark:text-slate-100">
                  {r.label}
                  <span className="ml-1.5 text-[10.5px] font-normal text-slate-400">{r.cur}</span>
                </td>
                <td className="py-2 pr-2 text-slate-500 dark:text-slate-400">{r.fam}</td>
                <td className="py-2 px-1.5 text-right text-slate-600 dark:text-slate-300">
                  ¥{fmtCompactPrice(r.offIn)}
                </td>
                <td className="py-2 px-1.5 text-right font-semibold text-teal-700 dark:text-teal-300">
                  ¥{fmtCompactPrice(r.p25)}
                </td>
                <td className="py-2 px-1.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                  ¥{fmtCompactPrice(r.p50)}
                </td>
                <td className="py-2 px-1.5 text-right">
                  <span className="rounded bg-teal-50 px-1.5 py-0.5 font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                    -{r.saveP50}%
                  </span>
                </td>
                <td className="py-2 px-1.5 text-right text-slate-600 dark:text-slate-300">
                  -{r.saveP25}%
                </td>
                <td className="py-2 px-1.5 text-right text-slate-700 dark:text-slate-200">
                  {r.n.toLocaleString()}
                </td>
                <td className="py-2 px-1.5 text-right text-slate-600 dark:text-slate-300">
                  {r.aa != null ? r.aa : "—"}
                </td>
                <td className="py-2 pl-1.5 text-right text-slate-600 dark:text-slate-300">
                  {r.coding != null ? r.coding : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
