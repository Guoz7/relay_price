import type { RowTruth } from "../lib/api";

interface Props {
  uptime30d: number | null;
  /** Median latency of the *price-scrape* request (a station-level HTTP call), not model output speed. */
  medianMs: number | null;
  hbStrip: string;
  verifLevel?: string;
  verifTps?: number | null;
  verifTtftMs?: number | null;
  onClick?: () => void;
  compact?: boolean;
  /**
   * `station` (default, legacy): a site-level reliability meter.
   * `model`: model-scoped availability for a market row — main line is the model's own probed TTFT/TPS or an
   * explicit "本模型未实测"; the second line is the website reachability from price scraping.
   */
  scope?: "station" | "model";
  /** Model-level probe facts and honest sample counts (all optional; absent means "not measured"). */
  truth?: Pick<
    RowTruth,
    | "hasModelProbedTtft"
    | "modelProbedTtftMs"
    | "modelProbedTps"
    | "modelProbeSource"
    | "uptimeSamples"
    | "externalStationLatencyMs"
    | "externalProbeSource"
    | "siteReachableRecent"
  >;
}

const SEG_COLOR: Record<string, string> = {
  o: "bg-emerald-500",
  l: "bg-emerald-400",
  s: "bg-amber-500",
  x: "bg-rose-500",
  e: "bg-rose-400",
};

const HB_LEGEND = "近 12 次抓价巡检心跳图例：绿柱=接口正常、橙黄柱=响应偏慢、红柱=超时或异常、灰柱=暂无记录";
const SCRAPE_LATENCY_NOTE = "抓价接口响应耗时（站级 HTTP 请求，非模型出字速度）";
const SLOW_TTFT_MS = 3000;

function fmtSec(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  return ms < 50 ? "<0.1s" : `${(ms / 1000).toFixed(1)}s`;
}

function uptimeTone(uptime30d: number | null): string {
  if (uptime30d == null) return "text-slate-400";
  if (uptime30d >= 95) return "text-emerald-700 dark:text-emerald-400";
  if (uptime30d >= 80) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

export function StabilityMeter({
  uptime30d,
  medianMs,
  hbStrip,
  verifLevel = "L0",
  verifTps,
  verifTtftMs,
  onClick,
  compact = false,
  scope = "station",
  truth,
}: Props) {
  const clickCls = onClick ? "cursor-pointer group" : "";
  const reachPct = uptime30d != null ? Math.round(uptime30d) : null;

  if (scope === "model") {
    const ttftMs = truth?.hasModelProbedTtft && (truth.modelProbedTtftMs ?? 0) > 0 ? truth.modelProbedTtftMs! : null;
    const tps = ttftMs != null && (truth?.modelProbedTps ?? 0) > 0 ? Math.round(truth!.modelProbedTps!) : null;
    const slow = ttftMs != null && ttftMs > SLOW_TTFT_MS;
    const samples = truth?.uptimeSamples;
    const lowSample = samples != null && samples < 10;
    const externalSec = fmtSec(truth?.externalStationLatencyMs);
    const unreachable = truth?.siteReachableRecent === false;

    const tip = [
      ttftMs != null
        ? `本模型真实请求实测${truth?.modelProbeSource ? `（来源：${truth.modelProbeSource}）` : ""}：首字 ${Math.round(ttftMs)}ms${
            tps ? `，生成约 ${tps} tok/s` : ""
          }`
        : "该站点未对当前模型做过真实请求实测，下方可达率只代表网站接口能访问",
      reachPct != null
        ? `网站可达 ${reachPct}%：近 30 天抓价请求成功率${samples != null ? `（${samples} 次采样）` : ""}`
        : "暂无抓价成功率数据",
      medianMs != null && fmtSec(medianMs) ? `${SCRAPE_LATENCY_NOTE}：${fmtSec(medianMs)}` : "",
      externalSec
        ? `外部站级探测延迟 ${externalSec}${truth?.externalProbeSource ? `（来源：${truth.externalProbeSource}）` : ""}，仅表示网站响应，不是模型速度`
        : "",
    ].filter(Boolean);

    return (
      <div onClick={onClick} className={`min-w-0 tnum ${clickCls}`} title={tip.join("；")}>
        <div className="truncate whitespace-nowrap text-[13px] leading-[18px]">
          {ttftMs != null ? (
            <>
              <span
                className={`font-semibold ${
                  slow ? "text-amber-600 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"
                }`}
              >
                出字 {fmtSec(ttftMs)}
              </span>
              {tps != null && <span className="text-slate-500 dark:text-slate-400"> · {tps} t/s</span>}
            </>
          ) : (
            <span className="font-medium text-slate-500 dark:text-slate-400">本模型未实测</span>
          )}
        </div>
        <div className="mt-0.5 truncate whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
          {reachPct != null ? (
            <span className={reachPct < 80 ? "text-rose-600 dark:text-rose-400" : undefined}>
              可达 {reachPct}%{samples != null ? `(n=${samples})` : ""}
            </span>
          ) : (
            <span>可达率未知</span>
          )}
          {lowSample && <span className="text-amber-600 dark:text-amber-400"> 少</span>}
          {unreachable && <span className="text-rose-600 dark:text-rose-400"> · 不可达</span>}
          {externalSec && <span> · 外{externalSec}</span>}
        </div>
      </div>
    );
  }

  // Station scope (legacy callers such as SignalsPage): never claim model output speed.
  const isProbed = verifLevel === "L2+" || verifLevel === "L4+";
  const probedTtftMs = isProbed && verifTtftMs != null && verifTtftMs > 0 ? verifTtftMs : null;
  const latencyMs = probedTtftMs ?? medianMs;
  const secTxt = fmtSec(latencyMs);
  const isSlow = latencyMs != null && latencyMs > SLOW_TTFT_MS;

  const subTxt = secTxt
    ? probedTtftMs != null
      ? `${isSlow ? "偏慢 " : ""}站级验证首字 ${secTxt}`
      : `${isSlow ? "偏慢 " : ""}抓价响应 ${secTxt}`
    : isProbed && verifTps
      ? `站级验证 ${verifTps} 字/秒`
      : isProbed
        ? "站级已验证"
        : uptime30d != null
          ? "巡检正常"
          : "监测中";
  const subCls = isSlow
    ? "text-amber-600 font-medium dark:text-amber-400"
    : "text-slate-500 dark:text-slate-400 group-hover:text-blue-600";

  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");
  const tipParts = [
    isProbed ? "该站点已通过站级真实对话验证（未必覆盖每个模型）" : "近 30 天公开接口自动巡检在线率",
    probedTtftMs != null ? `站级验证首字 ${fmtSec(probedTtftMs)}` : medianMs != null ? `${SCRAPE_LATENCY_NOTE}：${fmtSec(medianMs)}` : "",
    verifTps ? `站级验证生成速度约 ${verifTps} 字/秒` : "",
    isSlow ? "响应超过 3 秒，对话等待感较明显" : "",
    HB_LEGEND,
  ].filter(Boolean);

  if (compact) {
    return (
      <div onClick={onClick} className={`tnum ${clickCls}`} title={tipParts.join("；")}>
        <div className={`whitespace-nowrap text-[13px] font-semibold leading-[18px] ${uptimeTone(uptime30d)}`}>
          {reachPct != null ? `${reachPct}%` : "—"}
        </div>
        <div className={`mt-0.5 whitespace-nowrap text-[11px] leading-[15px] ${subCls}`}>{subTxt}</div>
      </div>
    );
  }

  return (
    <div onClick={onClick} className={`inline-flex flex-col gap-1.5 tnum ${clickCls}`} title={tipParts.join("；")}>
      <div className="flex items-baseline gap-2">
        <span className={`text-[14.5px] font-semibold ${uptimeTone(uptime30d)}`}>
          {reachPct != null ? `${reachPct}%` : "—"}
        </span>
        <span className={`text-[12.5px] ${subCls}`}>{subTxt}</span>
      </div>
      <div className="flex items-center gap-[3.5px]" title={HB_LEGEND} aria-label={HB_LEGEND}>
        {strip.split("").map((ch, idx) => (
          <span key={idx} className={`h-3.5 w-[5px] rounded-full ${SEG_COLOR[ch] || "bg-slate-200 dark:bg-slate-700"}`} />
        ))}
      </div>
    </div>
  );
}
