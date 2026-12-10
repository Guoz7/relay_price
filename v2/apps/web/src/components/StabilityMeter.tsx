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
   * `model`: model-scoped availability for a market row — renders an honest evidence ladder
   * (model probed TTFT/TPS -> model verified -> 30d site reachability + 12-bar heartbeat + HTTP latency),
   * demoting "未单测" to a muted badge instead of replacing Line 1 with blank negative copy.
   */
  scope?: "station" | "model";
  /** Model-level verification tier (`model_verified` | `station_only` | `unverified`). */
  modelVerifLevel?: "model_verified" | "station_only" | "unverified";
  /** Whether the current model is directly usable in the station's `default` group. */
  defaultGroupAvailable?: boolean | null;
  /** Whether an independent public status page exists (preserved even when URL is anti-scrape masked). */
  hasStatusPage?: boolean;
  /** Independent public status page URL if exposed unmasked for this station. */
  statusPageUrl?: string | null;
  /** Whether this model appears in an explicit group / channel listing on the station. */
  hasModelTagged?: boolean;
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
  modelVerifLevel,
  defaultGroupAvailable,
  hasStatusPage = false,
  statusPageUrl,
  hasModelTagged = false,
  truth,
}: Props) {
  const clickCls = onClick ? "cursor-pointer group" : "";
  const reachPct = uptime30d != null ? Math.round(uptime30d) : null;
  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");
  const hasHbTicks = /[olsxe]/i.test(strip);
  const hasStatus = Boolean(hasStatusPage || statusPageUrl);

  if (scope === "model") {
    const ttftMs = truth?.hasModelProbedTtft && (truth.modelProbedTtftMs ?? 0) > 0 ? truth.modelProbedTtftMs! : null;
    const tps = ttftMs != null && (truth?.modelProbedTps ?? 0) > 0 ? Math.round(truth!.modelProbedTps!) : null;
    const isModelVerified = modelVerifLevel === "model_verified" || ttftMs != null;
    const isStationVerif = verifLevel === "L2+" || verifLevel === "L4+";
    const slow = ttftMs != null && ttftMs > SLOW_TTFT_MS;
    const samples = truth?.uptimeSamples;
    const lowSample = samples != null && samples < 10;
    const httpSec = fmtSec(medianMs);
    const externalSec = fmtSec(truth?.externalStationLatencyMs);
    const unreachable = truth?.siteReachableRecent === false || (reachPct != null && reachPct < 80);

    const tip = [
      ttftMs != null
        ? `本模型真实请求实测${truth?.modelProbeSource ? `（来源：${truth.modelProbeSource}）` : ""}：首字 ${Math.round(ttftMs)}ms${
            tps ? `，生成约 ${tps} tok/s` : ""
          }`
        : isModelVerified
          ? `本模型已通过真伪/可用性验证${truth?.modelProbeSource ? `（来源：${truth.modelProbeSource}）` : ""}，暂无首字耗时记录`
          : isStationVerif
            ? `该站已通过站级真实对话验证（${verifLevel}），但尚未对当前模型单独发起测速`
            : "尚未对当前模型单独发起真实对话测速，展示内容为站级巡检可达率与接口响应参考",
      reachPct != null
        ? `网站可达 ${reachPct}%：近 30 天抓价接口成功率${samples != null ? `（近 ${samples} 次心跳采样）` : ""}`
        : "暂无抓价可达率数据",
      httpSec ? `${SCRAPE_LATENCY_NOTE}：${httpSec}` : "",
      externalSec
        ? `外部站级探测延迟 ${externalSec}${truth?.externalProbeSource ? `（来源：${truth.externalProbeSource}）` : ""}，仅代表网站响应，非模型出字速度`
        : "",
      defaultGroupAvailable === true ? "该模型在默认分组（default）即可直连调用" : "",
      hasStatus ? "已验证提供独立公开状态页（点击弹窗或站点档案可查看）" : "",
      hasHbTicks ? HB_LEGEND : "",
    ].filter(Boolean);

    const miniStrip = hasHbTicks ? (
      <span
        className="inline-flex shrink-0 items-center gap-[1.5px]"
        aria-label={HB_LEGEND}
      >
        {strip.split("").map((ch, idx) => (
          <span
            key={idx}
            className={`h-2.5 w-[2.5px] rounded-full ${SEG_COLOR[ch] || "bg-slate-200 dark:bg-slate-700"}`}
          />
        ))}
      </span>
    ) : null;

    return (
      <div onClick={onClick} className={`min-w-0 tnum ${clickCls}`} title={tip.join("；")}>
        {/* Line 1: Honest evidence ladder (model TTFT -> model verified -> reachability + 12-bar heartbeat + HTTP latency) */}
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[12.5px] leading-[18px]">
          {ttftMs != null ? (
            <span className="truncate">
              <span
                className={`font-semibold ${
                  slow ? "text-amber-600 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"
                }`}
              >
                出字 {fmtSec(ttftMs)}
              </span>
              {tps != null && <span className="text-slate-500 dark:text-slate-400"> · {tps} t/s</span>}
            </span>
          ) : isModelVerified ? (
            <span className="truncate font-semibold text-emerald-700 dark:text-emerald-400">
              ✓ 本模型已验{reachPct != null ? ` · ${reachPct}%` : ""}
            </span>
          ) : unreachable ? (
            <>
              <span className="shrink-0 font-semibold text-rose-600 dark:text-rose-400">
                {reachPct != null ? `可达 ${reachPct}%` : "近检异常"}
              </span>
              {miniStrip}
              <span className="truncate text-[11px] font-medium text-rose-600 dark:text-rose-400">偏低</span>
            </>
          ) : reachPct != null ? (
            <>
              <span className="shrink-0 font-semibold text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                可达 {reachPct}%
              </span>
              {miniStrip}
              {httpSec && (
                <span className="truncate text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  接口{httpSec}
                </span>
              )}
              {lowSample && <span className="shrink-0 text-[10.5px] font-medium text-amber-600 dark:text-amber-400">少</span>}
            </>
          ) : (
            <span className="truncate font-medium text-slate-500 dark:text-slate-400">
              {httpSec ? `接口 ${httpSec}` : "可达率未知"}
            </span>
          )}
        </div>

        {/* Line 2: Reference signals + honest scope badge (未单测 is a muted badge, never Line 1) */}
        <div className="mt-0.5 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
          {isModelVerified ? (
            <>
              {reachPct != null && <span className="shrink-0">可达{reachPct}%</span>}
              {miniStrip}
              {truth?.modelProbeSource && <span className="min-w-0 truncate">·{truth.modelProbeSource}</span>}
              {hasStatus && <span className="shrink-0 text-blue-600 dark:text-blue-400">·状态页</span>}
            </>
          ) : (
            <>
              {isStationVerif ? (
                <span className="shrink-0 font-medium text-slate-700 dark:text-slate-200">
                  {hasModelTagged ? "站级验真" : "站级已验"}
                </span>
              ) : externalSec ? (
                <span className="shrink-0">外探{externalSec}</span>
              ) : null}
              {defaultGroupAvailable === true && (
                <span className="shrink-0 text-slate-600 dark:text-slate-300">
                  {isStationVerif || externalSec ? "·" : ""}直连
                </span>
              )}
              {hasStatus && (
                <span className="shrink-0 text-blue-600 dark:text-blue-400">
                  {isStationVerif || externalSec || defaultGroupAvailable === true ? "·" : ""}状态页
                </span>
              )}
              {!isStationVerif && !externalSec && defaultGroupAvailable !== true && !hasStatus && (
                <span className="truncate text-slate-400 dark:text-slate-500">
                  {samples != null ? `近${samples}次巡检` : "站级巡检"}
                </span>
              )}
              <span className="shrink-0 rounded bg-slate-100 px-1 py-px text-[10px] leading-[13px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                未单测
              </span>
            </>
          )}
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
