import { fmtSecZh } from "@relay/shared";

interface Props {
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip: string;
  verifLevel?: string;
  verifTps?: number | null;
  verifTtftMs?: number | null;
  onClick?: () => void;
  compact?: boolean;
}

const SEG_COLOR: Record<string, string> = {
  o: "bg-emerald-500",
  l: "bg-emerald-400",
  s: "bg-amber-500",
  x: "bg-rose-500",
  e: "bg-rose-400",
};

const HB_LEGEND = "近 12 次巡检心跳图例：绿柱=接口正常、橙黄柱=响应偏慢、红柱=超时或异常、灰柱=暂无记录";

export function StabilityMeter({
  uptime30d,
  medianMs,
  hbStrip,
  verifLevel = "L0",
  verifTps,
  verifTtftMs,
  onClick,
  compact = false,
}: Props) {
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

  const latencyMs = isProbed && verifTtftMs != null && verifTtftMs > 0 ? verifTtftMs : medianMs;
  const secTxt = fmtSecZh(latencyMs);
  const isSlow = latencyMs != null && latencyMs > 3000;

  const subTxt =
    isSlow && secTxt
      ? `偏慢 ${secTxt}`
      : secTxt
        ? `${secTxt}出字`
        : isProbed && verifTps
          ? `实测 ${verifTps} 字/秒`
          : isProbed
            ? "已实测"
            : uptime30d != null
              ? "巡检正常"
              : "监测中";

  const subCls = isSlow
    ? "text-amber-600 font-medium dark:text-amber-400"
    : "text-slate-500 dark:text-slate-400 group-hover:text-blue-600";

  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");

  const tipParts = [
    isProbed ? "已通过真实对话实测" : "近 30 天公开接口自动巡检在线率与首字响应时间",
    verifTps ? `实测生成速度约 ${verifTps} 字/秒` : "",
    isSlow ? "首字响应超过 3 秒，对话等待感较明显" : "",
    HB_LEGEND,
  ].filter(Boolean);

  if (compact) {
    const compactLatency =
      latencyMs != null && Number.isFinite(latencyMs) && latencyMs > 0
        ? latencyMs < 50
          ? "<0.1s"
          : `${(latencyMs / 1000).toFixed(1)}s`
        : isProbed && verifTps
          ? `${verifTps}t/s`
          : isProbed
            ? "实测"
            : "—";
    const strip10 = (hbStrip || "..........").slice(-10).padStart(10, ".");

    return (
      <div
        onClick={onClick}
        className={`inline-flex items-center gap-2 whitespace-nowrap tnum ${onClick ? "cursor-pointer group" : ""}`}
        title={tipParts.join("；")}
      >
        <span className={`text-[13px] font-semibold leading-tight ${pctCls}`}>{pctTxt}</span>
        <span
          className={`text-[11.5px] leading-tight ${
            isSlow
              ? "font-medium text-amber-600 dark:text-amber-400"
              : "text-slate-500 dark:text-slate-400 group-hover:text-blue-600"
          }`}
        >
          {compactLatency}
        </span>
        <div className="inline-flex items-center gap-[2px]" title={HB_LEGEND} aria-label={HB_LEGEND}>
          {strip10.split("").map((ch, idx) => (
            <span
              key={idx}
              className={`h-2.5 w-[3.5px] rounded-full ${SEG_COLOR[ch] || "bg-slate-200 dark:bg-slate-700"}`}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={onClick}
      className={`inline-flex flex-col gap-1.5 tnum ${onClick ? "cursor-pointer group" : ""}`}
      title={tipParts.join("；")}
    >
      <div className="flex items-baseline gap-2">
        <span className={`text-[14.5px] font-semibold ${pctCls}`}>{pctTxt}</span>
        <span className={`text-[12.5px] ${subCls}`}>{subTxt}</span>
      </div>
      <div className="flex items-center gap-[3.5px]" title={HB_LEGEND} aria-label={HB_LEGEND}>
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
