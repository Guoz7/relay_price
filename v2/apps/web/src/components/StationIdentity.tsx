import { Link } from "wouter";
import { stationMonogram } from "@relay/shared";

const GRADE_STYLE: Record<string, string> = {
  S: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300",
  A: "bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300",
  B: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  C: "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300",
  D: "bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300",
};

const AVATAR_STYLE: Record<string, string> = {
  S: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  A: "bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  B: "bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900",
  C: "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  D: "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
};

interface Props {
  domain: string;
  name: string;
  grade: string;
  score: number;
  verifLevel?: string;
  groupCount?: number;
  hasCaveatGroups?: boolean;
  compact?: boolean;
}

export function StationIdentity({
  domain,
  name,
  grade,
  score,
  verifLevel = "L0",
  groupCount,
  hasCaveatGroups,
  compact = false,
}: Props) {
  const g = (grade || "B").toUpperCase();
  const isVerified = verifLevel === "L2+" || verifLevel === "L4+";
  const isWarn = verifLevel === "L2!";

  return (
    <div className="flex items-center gap-3 min-w-0">
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg font-bold ring-1 select-none ${
          compact ? "h-8 w-8 text-xs" : "h-9 w-9 text-sm"
        } ${AVATAR_STYLE[g] || AVATAR_STYLE.B}`}
      >
        {stationMonogram(name, domain)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Link
            href={`/site/${encodeURIComponent(domain)}`}
            className="truncate text-[15.5px] font-bold tracking-tight text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
          >
            {name || domain}
          </Link>
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold tnum ${GRADE_STYLE[g] || GRADE_STYLE.B}`}
            title="综合稳健评分（未人工实测最高 B 级 74 分）"
          >
            {g} {score.toFixed(1)}
          </span>
          {isVerified && (
            <span
              className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800"
              title="已通过真实对话与真伪实测"
            >
              已实测
            </span>
          )}
          {isWarn && (
            <span
              className="inline-flex items-center rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800"
              title="实测发现异常或疑似降智，请先核查"
            >
              预警
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-slate-500 dark:text-slate-400 truncate">
          <span className="font-mono truncate">{domain}</span>
          {groupCount != null && groupCount > 0 && <span>· {groupCount}组</span>}
          {hasCaveatGroups && (
            <span
              className="rounded bg-amber-50 px-1 text-[10.5px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
              title="该站含低价特惠或逆向分组，下单前请核对分组名"
            >
              含低价组
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
