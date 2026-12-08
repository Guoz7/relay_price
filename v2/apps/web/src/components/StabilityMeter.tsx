import { fmtSecZh } from "@relay/shared";

interface Props {
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip: string;
  verifLevel?: string;
  verifTps?: number | null;
  verifTtftMs?: number | null;
  onClick?: () => void;
}

const SEG_COLOR: Record<string, string> = {
  o: "bg-emerald-500",
  s: "bg-amber-500",
  x: "bg-rose-500",
  l: "bg-blue-400/80",
  e: "bg-rose-400",
};

export function StabilityMeter({ uptime30d, medianMs, hbStrip, verifLevel = "L0", verifTps, verifTtftMs, onClick }: Props) {
  const isProbed = verifLevel === "L2+" || verifLevel === "L4+";
  const pctTxt = uptime30d != null ? `${Math.round(uptime30d)}%` : "—";
  const pctCls =
    uptime30d == null
      ? "text-slate-400"
      : uptime30d >= 95
        ? "text-emerald-700 dark:text-emerald-400"
        : uptime30d >= 80
          ? "text-amber-600 dark:text-amber-400"
          : "text-rose-600 dark:text-rose-400";

  const secTxt = fmtSecZh(isProbed && verifTtftMs ? verifTtftMs : medianMs);
  const subTxt = isProbed
    ? verifTps
      ? `实测 ${verifTps} 字/秒`
      : secTxt
        ? `首字 ${secTxt}`
        : "已实测"
    : secTxt
      ? `响应 ${secTxt}`
      : uptime30d != null
        ? "自动巡检"
        : "累积中";

  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");

  return (
    <div
      onClick={onClick}
      className={`inline-flex flex-col gap-1.5 tnum ${onClick ? "cursor-pointer group" : ""}`}
      title={isProbed ? "已实测真实对话稳定性与响应速度" : "近 30 天公开接口自动巡检在线率与响应时间"}
    >
      <div className="flex items-baseline gap-2">
        <span className={`text-[14.5px] font-semibold ${pctCls}`}>{pctTxt}</span>
        <span className="text-[12.5px] text-slate-500 dark:text-slate-400 group-hover:text-blue-600">{subTxt}</span>
      </div>
      <div className="flex items-center gap-[3.5px]" aria-hidden="true">
        {strip.split("").map((ch, idx) => (
          <span
            key={idx}
            className={`h-3.5 w-[5px] rounded-full ${SEG_COLOR[ch] || "bg-slate-200 dark:bg-slate-700"}`}
          />
        ))}
      </div>
    </div>
  );
}
