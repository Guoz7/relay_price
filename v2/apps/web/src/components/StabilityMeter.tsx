import { KeyRound, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import type { MarketRow } from "@relay/shared";
import type { RowTruth } from "../lib/api";

export type AuthenticityTone =
  | "alert_fake"
  | "alert_downgraded"
  | "alert_suspect"
  | "model_verified"
  | "station_verified"
  | "unverified";

export interface AuthenticityShieldState {
  tone: AuthenticityTone;
  label: string;
  title: string;
  isAlert: boolean;
  isVerified: boolean;
}

const PASSING_VERDICTS = new Set(["authentic", "verified_live", "pass"]);

function normVerdict(v: string | null | undefined): string {
  return (v || "").trim().toLowerCase();
}

export function resolveAuthenticityShield(params: {
  verifLevel?: string;
  modelVerifLevel?: "model_verified" | "station_only" | "unverified";
  modelVerdict?: string | null;
  hasModelProbedTtft?: boolean;
  verifReports?: MarketRow["verifReports"];
  modelSlug?: string | null;
}): AuthenticityShieldState {
  const reports = params.verifReports ?? [];
  const targetSlug = (params.modelSlug || "").trim().toLowerCase();
  const allVerdicts = [
    normVerdict(params.modelVerdict),
    ...reports.map((r) => normVerdict(r.verdict)),
  ].filter(Boolean);

  // 1. Alert / Risk takes highest precedence so we never paint a risky row green
  if (allVerdicts.includes("fake")) {
    return {
      tone: "alert_fake",
      label: "疑似套壳",
      title: "检测到疑似套壳风险，点击展开真伪与实测报告",
      isAlert: true,
      isVerified: false,
    };
  }
  if (allVerdicts.includes("downgraded")) {
    return {
      tone: "alert_downgraded",
      label: "疑似降智",
      title: "检测到疑似降智风险，点击展开真伪与实测报告",
      isAlert: true,
      isVerified: false,
    };
  }
  if (allVerdicts.includes("suspect") || params.verifLevel === "L2!") {
    return {
      tone: "alert_suspect",
      label: "验真预警",
      title: "检测到验真存疑或预警记录，点击展开真伪与实测报告",
      isAlert: true,
      isVerified: false,
    };
  }

  // 2. Model Verified (highlight Key IQ / authenticity / fingerprint proof)
  const matchingPassingReport = reports.find((r) => {
    const slug = (r.modelSlug || "").trim().toLowerCase();
    if (!slug || slug === "unknown") return false;
    if (!PASSING_VERDICTS.has(normVerdict(r.verdict))) return false;
    return !targetSlug || slug === targetSlug;
  });
  const hasPassingModelReport = Boolean(matchingPassingReport);
  const isModelVerified =
    params.modelVerifLevel === "model_verified" || Boolean(params.hasModelProbedTtft) || hasPassingModelReport;
  if (isModelVerified) {
    const iqTxt =
      matchingPassingReport?.iqPassed != null &&
      matchingPassingReport?.iqTotal != null &&
      matchingPassingReport.iqTotal > 0
        ? `Key智商 ${matchingPassingReport.iqPassed}/${matchingPassingReport.iqTotal}`
        : null;
    const cacheTxt =
      matchingPassingReport?.cacheHitRate != null
        ? `缓存 ${Math.round(matchingPassingReport.cacheHitRate * 100)}%`
        : null;
    const detailBits = [iqTxt, cacheTxt].filter(Boolean).join(" · ");
    return {
      tone: "model_verified",
      label: iqTxt || "Key指纹已验",
      title: detailBits
        ? `本模型已通过真实 Key 智商与真伪指纹实测（${detailBits}），点击展开详细报告`
        : "本模型已通过真实 Key 智商与真伪指纹实测，点击展开详细报告",
      isAlert: false,
      isVerified: true,
    };
  }

  // 3. Station Verified
  const hasPassingAnyReport = reports.some((r) => PASSING_VERDICTS.has(normVerdict(r.verdict)));
  const isStationVerif =
    params.verifLevel === "L2+" ||
    params.verifLevel === "L4+" ||
    params.modelVerifLevel === "station_only" ||
    hasPassingAnyReport;
  if (isStationVerif) {
    return {
      tone: "station_verified",
      label: "站级指纹已验",
      title: "该站已通过站级真伪/智商实测（当前模型暂未单独测速），点击展开详细报告",
      isAlert: false,
      isVerified: true,
    };
  }

  // 4. Unverified
  return {
    tone: "unverified",
    label: "待测",
    title: "暂未收录该模型公开真伪报告，点击展开验真面板或用你的 Key 一键 4 维深检",
    isAlert: false,
    isVerified: false,
  };
}

export function AuthenticityShieldPill({
  state,
  open = false,
  onClick,
  compact = false,
}: {
  state: AuthenticityShieldState;
  open?: boolean;
  onClick?: () => void;
  compact?: boolean;
}) {
  let cls: string;
  if (state.tone === "alert_fake") {
    cls = open
      ? "border-rose-600 bg-rose-600 text-white ring-2 ring-rose-500/25"
      : "border-rose-200/90 bg-rose-50/90 text-rose-700 hover:bg-rose-100/90 dark:border-rose-800/80 dark:bg-rose-950/65 dark:text-rose-300 dark:hover:bg-rose-900/60";
  } else if (state.tone === "alert_downgraded" || state.tone === "alert_suspect") {
    cls = open
      ? "border-amber-600 bg-amber-600 text-white ring-2 ring-amber-500/25"
      : "border-amber-300/90 bg-amber-50/95 text-amber-800 hover:bg-amber-100/90 dark:border-amber-800/80 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/55";
  } else if (state.tone === "model_verified") {
    cls = open
      ? "border-emerald-600 bg-emerald-600 text-white ring-2 ring-emerald-500/25"
      : "border-emerald-300/90 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/90 dark:border-emerald-700/80 dark:bg-emerald-950/70 dark:text-emerald-300 dark:hover:bg-emerald-900/60";
  } else if (state.tone === "station_verified") {
    cls = open
      ? "border-teal-600 bg-teal-600 text-white ring-2 ring-teal-500/25"
      : "border-teal-200/90 bg-teal-50/80 text-teal-700 hover:bg-teal-100/80 dark:border-teal-800/75 dark:bg-teal-950/55 dark:text-teal-300 dark:hover:bg-teal-900/55";
  } else {
    cls = open
      ? "border-blue-600 bg-blue-600 text-white ring-2 ring-blue-500/25"
      : "border-slate-200/90 bg-slate-100/85 text-slate-500 hover:border-blue-300 hover:bg-blue-50/75 hover:text-blue-700 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:border-blue-700 dark:hover:text-blue-300";
  }

  const Icon = state.isAlert
    ? ShieldAlert
    : state.tone === "model_verified"
      ? KeyRound
      : state.isVerified
        ? ShieldCheck
        : Shield;
  const sizeCls = compact
    ? "px-1.5 py-[1px] text-[10px] leading-[14px]"
    : "px-1.5 py-[1px] text-[10px] leading-[13.5px]";

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      aria-expanded={open}
      title={state.title}
      className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border font-semibold transition-colors ${sizeCls} ${cls}`}
    >
      <Icon className="h-2.5 w-2.5 shrink-0" />
      <span>{state.label}</span>
    </button>
  );
}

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
  /** Model-level verdict string when known (e.g. `authentic`, `fake`, `downgraded`, `suspect`). */
  modelVerdict?: string | null;
  /** Active model slug for matching model-level verification reports. */
  modelSlug?: string | null;
  /** Recent real verification report items for this station/model. */
  verifReports?: MarketRow["verifReports"];
  /** Whether the inline L2 verification report drawer is currently open for this row. */
  verifOpen?: boolean;
  /** Callback to toggle the inline L2 verification report drawer. */
  onOpenVerifReport?: () => void;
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
  modelVerdict,
  modelSlug,
  verifReports,
  verifOpen = false,
  onOpenVerifReport,
  defaultGroupAvailable,
  hasStatusPage = false,
  statusPageUrl,
  hasModelTagged: _hasModelTagged = false,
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
    const shieldState = resolveAuthenticityShield({
      verifLevel,
      modelVerifLevel,
      modelVerdict,
      hasModelProbedTtft: ttftMs != null,
      verifReports,
      modelSlug,
    });
    const isModelVerified = !shieldState.isAlert && shieldState.tone === "model_verified";
    const isStationVerif = !shieldState.isAlert && shieldState.tone === "station_verified";
    const slow = ttftMs != null && ttftMs > SLOW_TTFT_MS;
    const samples = truth?.uptimeSamples;
    const lowSample = samples != null && samples < 10;
    const httpSec = fmtSec(medianMs);
    const externalSec = fmtSec(truth?.externalStationLatencyMs);
    const unreachable = truth?.siteReachableRecent === false || (reachPct != null && reachPct < 80);

    const tip = [
      shieldState.isAlert
        ? shieldState.title
        : ttftMs != null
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

    const shieldPill = (
      <AuthenticityShieldPill
        state={shieldState}
        open={verifOpen}
        onClick={onOpenVerifReport}
      />
    );

    return (
      <div onClick={onClick} className={`min-w-0 tnum ${clickCls}`} title={tip.join("；")}>
        {/* Line 1: Honest evidence ladder (model TTFT -> model verified -> reachability + 12-bar heartbeat + HTTP latency) */}
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[12.5px] leading-[18px]">
          {ttftMs != null && !shieldState.isAlert ? (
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
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
              <span className="shrink-0 font-semibold text-rose-600 dark:text-rose-400">
                {reachPct != null ? `可达 ${reachPct}%` : "近检异常"}
              </span>
              <span className="truncate text-[11px] font-medium text-rose-600 dark:text-rose-400">· 偏低</span>
            </>
          ) : reachPct != null ? (
            <>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  reachPct >= 97 ? "bg-emerald-500" : reachPct >= 90 ? "bg-amber-500" : "bg-rose-500"
                }`}
              />
              <span className="shrink-0 font-semibold text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                可达 {reachPct}%
              </span>
              {httpSec && (
                <span
                  className={`shrink-0 text-[11px] ${
                    medianMs != null && medianMs < 1000
                      ? "font-medium text-emerald-600 dark:text-emerald-400"
                      : medianMs != null && medianMs >= 2500
                        ? "font-medium text-amber-600 dark:text-amber-400"
                        : "font-normal text-slate-500 dark:text-slate-400"
                  }`}
                >
                  · {httpSec}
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

        {/* Line 2: 12-bar heartbeat + clickable graphical Authenticity Shield Pill + reference signals */}
        <div className="mt-1 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
          {isModelVerified ? (
            <>
              {shieldPill}
              {reachPct != null && <span className="shrink-0">可达{reachPct}%</span>}
              {miniStrip}
              {truth?.modelProbeSource && <span className="min-w-0 truncate">·{truth.modelProbeSource}</span>}
              {hasStatus && <span className="shrink-0 text-blue-600 dark:text-blue-400">·状态页</span>}
            </>
          ) : (
            <>
              {miniStrip}
              {shieldPill}
              {defaultGroupAvailable === true ? (
                <span className="min-w-0 truncate text-slate-500 dark:text-slate-400">默认直连</span>
              ) : externalSec ? (
                <span className="min-w-0 truncate">外探{externalSec}</span>
              ) : samples != null ? (
                <span className="min-w-0 truncate text-slate-400 dark:text-slate-500">近{samples}次</span>
              ) : null}
              {hasStatus && <span className="shrink-0 text-blue-600 dark:text-blue-400">·状态页</span>}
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
