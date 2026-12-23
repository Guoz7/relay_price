import type { ReactNode } from "react";
import { KeyRound, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  classifyTimestampFreshness,
  formatRelativeTime,
  parseIsoUtcMs,
  type MarketRow,
  type StationCapabilityFingerprint,
  type TimestampFreshnessState,
} from "@relay/shared";
import type { RowTruth } from "../lib/api";
import { HeartbeatBarChart } from "./MarketDataVisuals";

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
  modelCanonical?: string | null;
}): AuthenticityShieldState {
  const reports = params.verifReports ?? [];
  const targetKeys = new Set(
    [params.modelSlug, params.modelCanonical]
      .map((s) => (s || "").trim().toLowerCase())
      .filter((s) => Boolean(s) && s !== "unknown"),
  );
  const isMatchingModelReport = (slug: string | null | undefined): boolean => {
    const norm = (slug || "").trim().toLowerCase();
    if (!norm || norm === "unknown") return false;
    return targetKeys.size === 0 || targetKeys.has(norm);
  };
  const matchingReports = targetKeys.size > 0 ? reports.filter((r) => isMatchingModelReport(r.modelSlug)) : reports;
  const otherReports = targetKeys.size > 0 ? reports.filter((r) => !isMatchingModelReport(r.modelSlug)) : [];

  const modelVerdicts = [
    params.modelVerifLevel === "model_verified" || targetKeys.size === 0 ? normVerdict(params.modelVerdict) : "",
    ...matchingReports.map((r) => normVerdict(r.verdict)),
  ].filter(Boolean);
  const otherVerdicts = [
    params.modelVerifLevel !== "model_verified" && targetKeys.size > 0 ? normVerdict(params.modelVerdict) : "",
    ...otherReports.map((r) => normVerdict(r.verdict)),
  ].filter(Boolean);

  // 1. Current-model Alert / Risk takes highest precedence so we never paint a risky row green
  if (modelVerdicts.includes("fake")) {
    return {
      tone: "alert_fake",
      label: "疑似套壳",
      title: "本模型检测到疑似套壳风险，点击展开验证证据",
      isAlert: true,
      isVerified: false,
    };
  }
  if (modelVerdicts.includes("downgraded")) {
    return {
      tone: "alert_downgraded",
      label: "疑似降智",
      title: "本模型检测到疑似降智风险，点击展开验证证据",
      isAlert: true,
      isVerified: false,
    };
  }
  if (modelVerdicts.some((v) => v === "suspect" || v === "fail" || v === "failed")) {
    return {
      tone: "alert_suspect",
      label: "本模预警",
      title: "本模型有存疑或未通过记录，点击查看验证证据",
      isAlert: true,
      isVerified: false,
    };
  }

  // 1b. Station-level or other-model alerts still warn without misattributing to the current model
  if (otherVerdicts.includes("fake") || otherVerdicts.includes("downgraded")) {
    return {
      tone: "alert_suspect",
      label: "站内他模预警",
      title: "该站其他型号或站级记录曾有疑似套壳/降智预警（非本模型单独报告），点击查看验证证据",
      isAlert: true,
      isVerified: false,
    };
  }
  if (otherVerdicts.some((v) => v === "suspect" || v === "fail" || v === "failed") || params.verifLevel === "L2!") {
    return {
      tone: "alert_suspect",
      label: "站级预警",
      title: "该站有站级或其他型号的存疑/未通过记录（未直接针对本模型），点击查看验证证据",
      isAlert: true,
      isVerified: false,
    };
  }

  // 2. Model Verified (highlight Key IQ / authenticity / fingerprint proof — strictly within 48h TTL)
  const matchingPassingReport = reports.find((r) => {
    if (!PASSING_VERDICTS.has(normVerdict(r.verdict))) return false;
    if (!isMatchingModelReport(r.modelSlug)) return false;
    const fresh = classifyTimestampFreshness(r.verifiedAt, { staleAfterHours: 24, expiredAfterHours: 48 });
    return fresh.state === "fresh" || fresh.state === "stale";
  });
  const hasPassingModelReport = Boolean(matchingPassingReport);
  const isModelVerified =
    params.modelVerifLevel === "model_verified" || Boolean(params.hasModelProbedTtft) || hasPassingModelReport;
  if (isModelVerified) {
    const iqTxt =
      matchingPassingReport?.iqPassed != null &&
      matchingPassingReport?.iqTotal != null &&
      matchingPassingReport.iqTotal > 0
        ? `题目通过 ${matchingPassingReport.iqPassed}/${matchingPassingReport.iqTotal}`
        : null;
    const cacheTxt =
      matchingPassingReport?.cacheHitRate != null
        ? `缓存 ${Math.round(matchingPassingReport.cacheHitRate * 100)}%`
        : null;
    const detailBits = [iqTxt, cacheTxt].filter(Boolean).join(" · ");
    return {
      tone: "model_verified",
      label: iqTxt || "本模型有实测",
      title: `本模型有历史测试记录${detailBits ? `（${detailBits}）` : ""}，不证明后端身份或当前可用性`,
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
      label: "站级记录",
      title: "站级记录未必覆盖本模型或当前分组",
      isAlert: false,
      isVerified: true,
    };
  }

  // 4. Unverified
  return {
    tone: "unverified",
    label: "待测",
    title: "查看已收录的验证记录及覆盖范围",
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

export interface StabilityPeakHint {
  label: string;
  tone: "rose" | "amber" | "emerald" | "neutral";
  title: string;
}

const PEAK_HINT_TONE_CLS: Record<StabilityPeakHint["tone"], string> = {
  rose: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75",
  amber: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/75",
  emerald: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70",
  neutral: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
};

interface Props {
  uptime30d: number | null;
  uptime7d?: number | null;
  stableDays?: number | null;
  /** Median latency of the *price-scrape* request (a station-level HTTP call), not model output speed. */
  medianMs: number | null;
  /** P90 tail latency of the price-scrape probe (ms), used to show response stability vs median. */
  p90Ms?: number | null;
  hbStrip: string;
  /** Independent public status page live telemetry when available. */
  statusPageMeta?: {
    uptime24h: number | null;
    status: string | null;
    engine: string | null;
    checkedAt: string | null;
  } | null;
  /** Optional public telemetry snapshot (24h req volume / SR / weekly tokens). */
  publicTelemetry?: MarketRow["publicTelemetry"];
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
  /** Selection page: the evidence action is separate; show only scoped historical observations. */
  marketObservation?: boolean;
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
  /** Hide the shield pill on >=xl when rendered in a dedicated table column. */
  hideShieldOnXl?: boolean;
  /** Suppress `default直连` / `需切分组` in Line 2 when the station column already displays group routing. */
  hideGroupHint?: boolean;
  /** Station-level cache-billing support coverage percentage (0..100). */
  cacheCoverage?: number | null;
  /** Station 24h call activity flag (`"active"` | `"quiet"` | `"unknown"`). */
  activity24h?: string | null;
  /** Quote scrape freshness timestamp (ISO string). */
  fetchedAt?: string | null;
  /** Optional concise evening-peak / concurrency conclusion rendered right next to the heartbeat bar. */
  peakHint?: StabilityPeakHint | null;
  /** Optional capability fingerprint (TTFT / TPS only attached when verified for the active model). */
  capability?: StationCapabilityFingerprint | null;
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

interface FreshnessBadgeInfo {
  state: TimestampFreshnessState;
  label: string;
  shortLabel: string;
  textCls: string;
  pillCls: string;
  dotCls: string;
  canPaintGreen: boolean;
}

function resolveObservationFreshness(iso?: string | null): FreshnessBadgeInfo {
  const f = classifyTimestampFreshness(iso, { staleAfterHours: 12, expiredAfterHours: 48 });
  const rel = formatRelativeTime(iso);
  if (f.state === "future") {
    return {
      state: "future",
      label: "时间戳异常",
      shortLabel: "时间异常",
      textCls: "text-rose-600 dark:text-rose-400 font-medium",
      pillCls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-800/70",
      dotCls: "bg-rose-500",
      canPaintGreen: false,
    };
  }
  if (f.state === "missing") {
    return {
      state: "missing",
      label: "采样时间未知",
      shortLabel: "时间未知",
      textCls: "text-slate-400 dark:text-slate-500",
      pillCls: "bg-slate-100/90 text-slate-500 dark:bg-slate-800/80 dark:text-slate-400",
      dotCls: "bg-slate-400",
      canPaintGreen: false,
    };
  }
  if (f.state === "expired") {
    return {
      state: "expired",
      label: rel ? `${rel} · 历史` : "超过48h · 历史",
      shortLabel: rel ? `${rel}·历史` : "历史",
      textCls: "text-slate-400 dark:text-slate-500",
      pillCls: "bg-slate-100/90 text-slate-500 dark:bg-slate-800/80 dark:text-slate-400",
      dotCls: "bg-slate-400",
      canPaintGreen: false,
    };
  }
  if (f.state === "stale") {
    return {
      state: "stale",
      label: rel ? `${rel} · 偏旧` : "超过12h · 偏旧",
      shortLabel: rel || "偏旧",
      textCls: "text-amber-600 dark:text-amber-400 font-medium",
      pillCls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70",
      dotCls: "bg-amber-500",
      canPaintGreen: false,
    };
  }
  return {
    state: "fresh",
    label: rel || "刚刚更新",
    shortLabel: rel || "刚刚",
    textCls: "text-slate-500 dark:text-slate-400",
    pillCls: "bg-slate-100/80 text-slate-600 dark:bg-slate-800/75 dark:text-slate-300",
    dotCls: "bg-emerald-500",
    canPaintGreen: true,
  };
}

function formatSampleLabel(samples: number | null | undefined): {
  text: string;
  isZero: boolean;
  isUnknown: boolean;
  isLow: boolean;
} {
  if (samples === 0) {
    return { text: "0 次 · 未测", isZero: true, isUnknown: false, isLow: true };
  }
  if (samples == null || !Number.isFinite(samples) || samples < 0) {
    return { text: "样本未知", isZero: false, isUnknown: true, isLow: false };
  }
  return { text: `${samples}次`, isZero: false, isUnknown: false, isLow: samples < 10 };
}

function fmtAbsoluteUtcShort(iso?: string | null): string | null {
  const ts = parseIsoUtcMs(iso);
  if (ts == null) return null;
  const d = new Date(ts);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

const PROTOCOL_SHORT: Record<string, string> = {
  openai: "OAI",
  responses: "Resp",
  anthropic: "Ant",
  gemini: "Gem",
};

const PROTOCOL_ORDER = ["OAI", "Resp", "Ant", "Gem"];

/** Normalize backend quote protocols into deterministic ordered protocol fingerprint tags. */
export function formatProtocolCodes(protocols?: string[] | null, hasAnthropic?: boolean): string[] {
  const seen = new Set<string>();
  const extras: string[] = [];
  for (const p of protocols || []) {
    const k = p.trim().toLowerCase();
    const label = PROTOCOL_SHORT[k] || p.trim();
    if (label && !seen.has(label)) {
      seen.add(label);
      if (!PROTOCOL_ORDER.includes(label)) extras.push(label);
    }
  }
  if (seen.size === 0 && hasAnthropic) {
    seen.add("Ant");
  }
  return [...PROTOCOL_ORDER.filter((x) => seen.has(x)), ...extras];
}

/** Dedicated column cell surfacing model/station authenticity, Key IQ, protocol & alias fingerprint. */
export function AuthenticityFingerprintCell({
  verifLevel = "L0",
  modelVerifLevel,
  modelVerdict,
  modelSlug,
  hasModelProbedTtft = false,
  verifReports,
  verifCacheRate,
  cacheCoverage,
  protocols,
  hasAnthropic,
  rawModelName,
  rawModelAliasMismatch,
  verifOpen = false,
  onOpenVerifReport,
  onOpenKeyTester,
}: {
  verifLevel?: string;
  modelVerifLevel?: "model_verified" | "station_only" | "unverified";
  modelVerdict?: string | null;
  modelSlug?: string | null;
  hasModelProbedTtft?: boolean;
  verifReports?: MarketRow["verifReports"];
  verifCacheRate?: number | null;
  cacheCoverage?: number | null;
  protocols?: string[] | null;
  hasAnthropic?: boolean;
  rawModelName?: string | null;
  rawModelAliasMismatch?: boolean;
  verifOpen?: boolean;
  onOpenVerifReport?: () => void;
  onOpenKeyTester?: () => void;
}) {
  const targetSlug = (modelSlug || "").trim().toLowerCase();
  const reports = verifReports ?? [];
  const matchingPassingReport = reports.find((r) => {
    const slug = (r.modelSlug || "").trim().toLowerCase();
    if (!slug || slug === "unknown") return false;
    if (!PASSING_VERDICTS.has(normVerdict(r.verdict))) return false;
    return !targetSlug || slug === targetSlug;
  });
  const shieldState = resolveAuthenticityShield({
    verifLevel,
    modelVerifLevel,
    modelVerdict,
    hasModelProbedTtft,
    verifReports: reports,
    modelSlug: targetSlug,
  });
  const protoCodes = formatProtocolCodes(protocols, hasAnthropic);
  const realCacheRate = verifCacheRate ?? matchingPassingReport?.cacheHitRate ?? null;
  const cachePct =
    realCacheRate != null
      ? Math.round(realCacheRate * 100)
      : cacheCoverage != null
        ? Math.round(cacheCoverage)
        : null;
  const isRealCache = realCacheRate != null;
  const sourceTag = matchingPassingReport?.sourceName || reports[0]?.sourceName || null;

  return (
    <div className="min-w-0 tnum space-y-1.5">
      {/* Line 1: Authenticity Shield + Level / Source / Quick Key Test CTA */}
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        <AuthenticityShieldPill
          state={shieldState}
          open={verifOpen}
          onClick={onOpenVerifReport}
          compact
        />
        {shieldState.isVerified && sourceTag ? (
          <span
            className="truncate text-[10.5px] font-medium text-emerald-700/85 dark:text-emerald-400"
            title={`实测来源：${sourceTag}`}
          >
            {sourceTag}
          </span>
        ) : !shieldState.isAlert && onOpenKeyTester ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenKeyTester();
            }}
            className="text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            title="用自己的 API Key 实测当前模型的真伪智商、协议指纹与缓存命中率"
          >
            Key验真
          </button>
        ) : null}
        {rawModelAliasMismatch && (
          <span
            className="shrink-0 rounded bg-amber-50 px-1 py-px text-[9.5px] font-medium text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800"
            title={`声明改名映射：${rawModelName || ""}`}
          >
            改名
          </span>
        )}
      </div>

      {/* Line 2: Protocol Fingerprint + Cache Truth */}
      <div
        className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px]"
        title={
          rawModelName && !rawModelAliasMismatch
            ? `原名直映：${rawModelName}`
            : rawModelAliasMismatch && rawModelName
              ? `上游改名映射：${rawModelName}`
              : undefined
        }
      >
        {protoCodes.length > 0 ? (
          <span
            className="inline-flex items-center gap-1 truncate"
            title={`接口协议指纹：${(protocols || []).join(", ") || protoCodes.join(", ")}`}
          >
            {protoCodes.slice(0, 4).map((code) => (
              <span
                key={code}
                className={`rounded px-1 py-px font-mono font-medium leading-[13px] ${
                  code === "Resp" || code === "Ant"
                    ? "bg-indigo-50/90 text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/70"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {code}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-slate-400 dark:text-slate-500">协议未标</span>
        )}
        {cachePct != null && (
          <span
            className={`shrink-0 text-[10px] ${
              isRealCache
                ? "font-semibold text-emerald-600 dark:text-emerald-400"
                : "text-slate-400 dark:text-slate-500"
            }`}
            title={isRealCache ? `本模型真 Key 实测缓存命中率 ${cachePct}%` : `全站价目表计价支持缓存覆盖率 ${cachePct}%`}
          >
            {isRealCache ? `真缓${cachePct}%` : `覆盖${cachePct}%`}
          </span>
        )}
      </div>

      {/* Line 3: Show ONLY when IQ score detail or long alias mismatch deserves attention */}
      {matchingPassingReport?.iqPassed != null && matchingPassingReport?.iqTotal != null && (
        <div className="truncate whitespace-nowrap text-[10px] leading-[13px] text-emerald-700 dark:text-emerald-400">
          智商题 {matchingPassingReport.iqPassed}/{matchingPassingReport.iqTotal} 通过
        </div>
      )}
    </div>
  );
}

export interface ExternalMonitorProof {
  pct: number;
  pctText: string;
  source: string;
  samplesText: string | null;
  verifiedAt: string | null;
  summary: string | null;
  isRecent48h: boolean;
}

/**
 * Extracts the strongest passing external continuous-monitor observation (e.g. TokenAPI Scan / RelayPulse)
 * without claiming it is current-model verified or painting >48h historical records green.
 */
export function extractExternalMonitorProof(
  verifReports?: MarketRow["verifReports"],
): ExternalMonitorProof | null {
  if (!verifReports || verifReports.length === 0) return null;
  let best: ExternalMonitorProof | null = null;
  for (const r of verifReports) {
    if (!PASSING_VERDICTS.has(normVerdict(r.verdict))) continue;
    if (r.uptime24h == null || !Number.isFinite(r.uptime24h)) continue;
    const fresh = classifyTimestampFreshness(r.verifiedAt, {
      staleAfterHours: 24,
      expiredAfterHours: 48,
    });
    const isRecent48h = fresh.state === "fresh" || fresh.state === "stale";
    const m = (r.summary || "").match(/(\d[\d,]*)\s*(?:次样本|时段)/);
    const samplesText = m ? m[0].replace(/\s+/g, "") : null;
    const pct = Math.round(r.uptime24h * 10) / 10;
    const pctText = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
    const candidate: ExternalMonitorProof = {
      pct,
      pctText,
      source: r.sourceName || "外部监测",
      samplesText,
      verifiedAt: r.verifiedAt ?? null,
      summary: r.summary ?? null,
      isRecent48h,
    };
    if (!best || (candidate.isRecent48h && !best.isRecent48h) || candidate.pct > best.pct) {
      best = candidate;
    }
  }
  return best;
}

function uptimeTone(uptime30d: number | null, canPaintGreen = true): string {
  if (uptime30d == null) return "text-slate-400";
  if (uptime30d >= 95) return canPaintGreen ? "text-emerald-700 dark:text-emerald-400" : "text-slate-600 dark:text-slate-300";
  if (uptime30d >= 80) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

function fmtCompactReqs(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)}万`;
  return String(Math.round(n));
}

function fmtCompactMs(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function stripModelSnapshotSuffix(s: string): string {
  return s
    .replace(/@.*$/, "")
    .replace(/-(?:20\d{6}|20\d{2}-\d{2}-\d{2}|\d{4}|latest)$/, "");
}

export function capModelMatchesSlug(
  capModel: string | null | undefined,
  modelSlug: string | null | undefined,
): boolean {
  const capModelNorm = (capModel || "").trim().toLowerCase();
  const normSlug = (modelSlug || "").trim().toLowerCase();
  if (!capModelNorm || capModelNorm === "unknown" || !normSlug) return false;
  return (
    capModelNorm === normSlug ||
    stripModelSnapshotSuffix(capModelNorm) === stripModelSnapshotSuffix(normSlug)
  );
}

export function StabilityMeter({
  uptime30d,
  uptime7d,
  stableDays,
  medianMs,
  p90Ms,
  hbStrip,
  statusPageMeta,
  publicTelemetry,
  verifLevel = "L0",
  verifTps,
  verifTtftMs,
  onClick,
  compact = false,
  scope = "station",
  marketObservation = false,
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
  hideShieldOnXl = false,
  hideGroupHint = false,
  cacheCoverage,
  activity24h,
  fetchedAt,
  peakHint,
  capability,
  truth,
}: Props) {
  const clickCls = onClick ? "cursor-pointer group" : "";
  const reachPct = uptime30d != null ? Math.round(uptime30d) : null;
  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");
  const hasHbTicks = /[olsxe]/i.test(strip);
  const hasStatus = Boolean(hasStatusPage || statusPageUrl);

  const obsFresh = resolveObservationFreshness(fetchedAt);
  const sampleInfo = formatSampleLabel(truth?.uptimeSamples);
  const weekRate = !sampleInfo.isZero && uptime7d != null && uptime7d > 0 && uptime7d <= 100
    ? `${Number(uptime7d.toFixed(1))}%` : null;
  const streak = !sampleInfo.isZero && stableDays != null && Number.isSafeInteger(stableDays) && stableDays >= 2 ? stableDays : null;
  const stationTrend = [
    weekRate && `近 7 天可达率 ${weekRate}（站级巡检）`,
    streak && `站级巡检连续稳定 ${streak} 天`,
  ].filter(Boolean).join("；");

  if (scope === "model") {
    const ttftMs = truth?.hasModelProbedTtft && (truth.modelProbedTtftMs ?? 0) > 0 ? truth.modelProbedTtftMs! : null;
    const tps = ttftMs != null && (truth?.modelProbedTps ?? 0) > 0 ? Math.round(truth!.modelProbedTps!) : null;
    if (marketObservation) {
      // Crisp 2-line stability readout:
      // Line 1 [站]: Station-level 30d reachability + median HTTP latency + highest-signal peak/status/P90/7d indicator
      // Line 2 [模]: Current-model TTFT/TPS, 24h telemetry, external monitor / IQ, or honest "待测" + scoped station fallback
      const absUtc = fmtAbsoluteUtcShort(fetchedAt);
      const freshness72h = classifyTimestampFreshness(fetchedAt, {
        staleAfterHours: 24,
        expiredAfterHours: 72,
      });
      // Only mute when > 72h stale, anomalous future timestamp, or 0 samples — never wash 12–48h snapshots into dead grey.
      const isVeryStale =
        freshness72h.state === "expired" ||
        freshness72h.state === "future" ||
        sampleInfo.isZero;

      const normSlug = (modelSlug || "").trim().toLowerCase();
      const spUptime =
        statusPageMeta?.uptime24h != null && Number.isFinite(statusPageMeta.uptime24h)
          ? Math.round(statusPageMeta.uptime24h * 10) / 10
          : null;
      const statusChecked = fmtAbsoluteUtcShort(statusPageMeta?.checkedAt);
      const statusTip = `独立公开状态页${spUptime != null ? ` 24h 可用率 ${Number(spUptime.toFixed(1))}%` : ""}${statusChecked ? ` · 检测于 ${statusChecked}` : ""}`;
      const medianMsText = fmtCompactMs(medianMs);
      const p90Text = fmtCompactMs(p90Ms);
      const lowSampleWarn =
        !sampleInfo.isZero &&
        !sampleInfo.isUnknown &&
        truth?.uptimeSamples != null &&
        truth.uptimeSamples < 8;

      // ---- Model-scoped signals (strictly matched to modelSlug; never misattribute station-wide metrics) ----
      const matchingModelReports = (verifReports ?? []).filter((r) => {
        if (!PASSING_VERDICTS.has(normVerdict(r.verdict))) return false;
        const slug = (r.modelSlug || "").trim().toLowerCase();
        if (!slug || slug === "unknown") return false;
        return Boolean(normSlug) && slug === normSlug;
      });
      const modelExtProof = extractExternalMonitorProof(matchingModelReports);
      const modelIqReport =
        matchingModelReports.find(
          (r) => r.iqPassed != null && r.iqTotal != null && r.iqTotal > 0,
        ) ?? null;
      const modelCacheReport =
        matchingModelReports.find(
          (r) => r.cacheHitRate != null && Number.isFinite(r.cacheHitRate),
        ) ?? null;
      const modelCachePct =
        modelCacheReport?.cacheHitRate != null
          ? Math.round(modelCacheReport.cacheHitRate * 100)
          : null;
      const modelTtftReport =
        matchingModelReports.find(
          (r) => r.ttftMs != null && Number.isFinite(r.ttftMs) && r.ttftMs > 0,
        ) ?? null;

      const canUseCapForModel =
        Boolean(capability) &&
        capability?.modelMatch !== false &&
        (modelVerifLevel === "model_verified" || Boolean(truth?.hasModelProbedTtft)) &&
        capModelMatchesSlug(capability?.model, normSlug);

      const modelTtftMs =
        truth?.hasModelProbedTtft && (truth.modelProbedTtftMs ?? 0) > 0
          ? truth.modelProbedTtftMs!
          : canUseCapForModel && capability?.ttftMs != null && capability.ttftMs > 0
            ? capability.ttftMs
            : modelTtftReport?.ttftMs != null && modelTtftReport.ttftMs > 0
              ? modelTtftReport.ttftMs
              : null;
      const modelTps =
        truth?.hasModelProbedTtft && (truth.modelProbedTps ?? 0) > 0
          ? truth.modelProbedTps!
          : canUseCapForModel && capability?.tps != null && capability.tps > 0
            ? capability.tps
            : modelTtftReport?.tps != null && modelTtftReport.tps > 0
              ? modelTtftReport.tps
              : null;
      const modelProbeSource =
        (truth?.hasModelProbedTtft ? truth.modelProbeSource : null) ||
        (canUseCapForModel ? capability?.source : null) ||
        modelTtftReport?.sourceName ||
        null;

      const modelPerf = publicTelemetry?.modelPerf24h;
      const useModel = Boolean(
        modelPerf &&
          normSlug &&
          modelPerf.model.trim().toLowerCase() === normSlug &&
          modelPerf.reqs !== 0 &&
          (modelPerf.sr > 0 || (modelPerf.reqs ?? 0) > 0),
      );
      const model24hSr =
        useModel && modelPerf!.sr > 0 && modelPerf!.sr <= 100 ? modelPerf!.sr : null;
      const model24hReqs = useModel ? fmtCompactReqs(modelPerf!.reqs) : null;
      const model24hLatMs =
        useModel &&
        modelPerf!.latMs != null &&
        Number.isFinite(modelPerf!.latMs) &&
        modelPerf!.latMs > 0
          ? modelPerf!.latMs
          : null;

      // ---- Station-wide fallback signals (explicitly scoped as 全站 / 站外监) ----
      const rawStation24hSr =
        publicTelemetry?.perf24hReqs !== 0 &&
        publicTelemetry?.perf24hSr != null &&
        publicTelemetry.perf24hSr > 0 &&
        publicTelemetry.perf24hSr <= 100
          ? publicTelemetry.perf24hSr
          : null;
      const rawStation24hReqs = fmtCompactReqs(publicTelemetry?.perf24hReqs);
      const station24hSr = !useModel ? rawStation24hSr : null;
      const station24hReqs = !useModel ? rawStation24hReqs : null;
      const stationExtProof = extractExternalMonitorProof(verifReports);

      // ---- Line 1: Station-level stability ([站] + 30d uptime + median latency + 1 key indicator) ----
      const stationUptimeText =
        sampleInfo.isZero || uptime30d == null
          ? "待采样"
          : `${Number(uptime30d.toFixed(1))}%`;
      const stationUptimeCls =
        sampleInfo.isZero || uptime30d == null
          ? "text-slate-400 dark:text-slate-500"
          : uptime30d < 80
            ? "text-rose-600 dark:text-rose-400"
            : isVeryStale
              ? freshness72h.state === "future"
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-500 dark:text-slate-400"
              : uptime30d >= 95
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-amber-600 dark:text-amber-400";
      const stationUptimeTip = [
        `近 30 天站级接口可达率 ${stationUptimeText}（${sampleInfo.text}）`,
        weekRate ? `近 7 天 ${weekRate}` : "",
        streak ? `连续稳定 ${streak} 天` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      const stationLatencyCls =
        medianMs == null || medianMs <= 0
          ? ""
          : isVeryStale
            ? medianMs >= 2000
              ? "bg-amber-50/90 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/45 dark:text-amber-300 dark:ring-amber-800/60"
              : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            : medianMs < 800
              ? "bg-emerald-50/90 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/60"
              : medianMs < 1800
                ? "bg-slate-100/90 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                : "bg-amber-50 text-amber-700 ring-1 ring-amber-200/75 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70";
      const stationLatencyTip = [
        medianMs != null && medianMs > 0 ? `站级接口中位延迟 ${Math.round(medianMs)}ms` : "",
        p90Text ? `P90 尾延迟 ${p90Text}` : "",
        weekRate ? `7天可达率 ${weekRate}` : "",
        !sampleInfo.isUnknown ? `30天巡检 ${sampleInfo.text}` : "",
        "站级抓价 HTTP 耗时，非模型出字速度",
      ]
        .filter(Boolean)
        .join(" · ");

      const peakLabel = peakHint ? peakHint.label.replace(/^晚20-24点\s*/, "晚高峰 ") : null;
      let p90ShownOnLine1 = false;
      let line1KeyIndicator: ReactNode = null;
      if (peakHint && peakLabel) {
        line1KeyIndicator = (
          <span
            className={`inline-flex min-w-0 truncate items-center rounded px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight ${PEAK_HINT_TONE_CLS[peakHint.tone]}`}
            title={peakHint.title}
          >
            {peakLabel}
          </span>
        );
      } else if (spUptime != null) {
        line1KeyIndicator = (
          <span
            className="inline-flex min-w-0 truncate items-center rounded bg-blue-50/85 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/50 dark:text-blue-300 dark:ring-blue-800/70"
            title={statusTip}
          >
            状态页 {Number(spUptime.toFixed(1))}%
          </span>
        );
      } else if (p90Text) {
        p90ShownOnLine1 = true;
        line1KeyIndicator = (
          <span
            className="inline-flex min-w-0 truncate items-center rounded bg-slate-100/90 px-1 py-[0.5px] font-mono text-[9.5px] font-medium leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            title={`站级接口 P90 慢请求响应 ${p90Text}（衡量尾延迟波动）`}
          >
            P90 {p90Text}
          </span>
        );
      } else if (weekRate) {
        line1KeyIndicator = (
          <span
            className="inline-flex min-w-0 truncate items-center rounded bg-slate-100/80 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-slate-600 dark:bg-slate-800/80 dark:text-slate-300"
            title={`近 7 天站级接口可达率 ${weekRate}`}
          >
            7天 {weekRate}
          </span>
        );
      } else if (hasStatus) {
        line1KeyIndicator = (
          <span
            className="inline-flex shrink-0 items-center rounded bg-blue-50/85 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/50 dark:text-blue-300 dark:ring-blue-800/70"
            title="该站点提供独立公开状态页"
          >
            状态页
          </span>
        );
      } else if (lowSampleWarn) {
        line1KeyIndicator = (
          <span
            className="inline-flex shrink-0 items-center rounded bg-amber-50 px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight text-amber-700 ring-1 ring-amber-200/75 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
            title={`近 30 天仅采集到 ${truth?.uptimeSamples} 次有效巡检，样本偏少`}
          >
            仅{truth?.uptimeSamples}次
          </span>
        );
      } else if (!sampleInfo.isZero && !sampleInfo.isUnknown && truth?.uptimeSamples != null) {
        line1KeyIndicator = (
          <span className="shrink-0 text-[10px] text-slate-400 dark:text-slate-500">
            {truth.uptimeSamples}次
          </span>
        );
      }

      // ---- Line 2: Current-model stability / probes ([模] + up to 2 model metrics OR 待测 + scoped station fallback) ----
      const hasModelData = Boolean(
        modelTtftMs != null ||
          (useModel && (model24hSr != null || model24hReqs != null)) ||
          modelExtProof != null ||
          modelIqReport != null ||
          modelCachePct != null ||
          matchingModelReports.length > 0,
      );

      const modelBadgeCls = !hasModelData
        ? "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
        : model24hSr != null && model24hSr < 80
          ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/75"
          : (model24hSr != null && model24hSr < 95) ||
              (modelTtftMs != null && modelTtftMs > SLOW_TTFT_MS)
            ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75"
            : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75";

      const modelMetricNodes: ReactNode[] = [];
      let singleMetricIsWide = false;

      if (hasModelData) {
        const hasCriticalProof = Boolean(modelExtProof || modelIqReport);
        let ttftShortenedForCriticalProof = false;

        if (modelTtftMs != null) {
          const ttftText = fmtCompactMs(modelTtftMs);
          const slowTtft = modelTtftMs > SLOW_TTFT_MS;
          const tpsRounded = modelTps != null && modelTps > 0 ? Math.round(modelTps) : null;
          const fullLabel = tpsRounded ? `首字 ${ttftText}·${tpsRounded}t/s` : `首字 ${ttftText}`;
          const isWideCombined = fullLabel.length >= 10;

          let displayLabel = fullLabel;
          if (isWideCombined && hasCriticalProof) {
            displayLabel = `首字 ${ttftText}`;
            ttftShortenedForCriticalProof = true;
          } else if (isWideCombined) {
            singleMetricIsWide = true;
          }

          modelMetricNodes.push(
            <span
              key="model-ttft"
              className={`inline-flex ${
                singleMetricIsWide ? "min-w-0 truncate" : "shrink-0"
              } items-center rounded px-1 py-[0.5px] font-mono text-[10px] font-semibold leading-tight tnum ${
                slowTtft
                  ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
                  : "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/50 dark:text-blue-300 dark:ring-blue-800/70"
              }`}
              title={`本模型真实首字响应 ${Math.round(modelTtftMs)}ms${tpsRounded ? ` · 生成约 ${tpsRounded} tok/s` : ""}${modelProbeSource ? `（${modelProbeSource}）` : ""}`}
            >
              {displayLabel}
            </span>,
          );
        }

        const allowSecondMetric = !singleMetricIsWide && modelMetricNodes.length < 2;

        if (allowSecondMetric && !ttftShortenedForCriticalProof && useModel && model24hSr != null) {
          const srDisp = Number(model24hSr.toFixed(1));
          const showInlineReqs =
            modelMetricNodes.length === 0 && !hasCriticalProof && Boolean(model24hReqs);
          if (showInlineReqs) singleMetricIsWide = true;
          const srCls =
            model24hSr < 80
              ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/55 dark:text-rose-300 dark:ring-rose-800/75"
              : model24hSr < 95
                ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/75"
                : "bg-emerald-50/90 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/70";
          modelMetricNodes.push(
            <span
              key="model-24h-sr"
              className={`inline-flex min-w-0 truncate items-center rounded px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight tnum ${srCls}`}
              title={`本模型（${modelSlug}）24h 公开遥测成功率 ${srDisp}%${model24hReqs ? ` · 24h 调用 ${model24hReqs}次` : ""}${model24hLatMs ? ` · 均耗 ${fmtCompactMs(model24hLatMs)}` : ""}`}
            >
              24h {srDisp}%{showInlineReqs ? `·${model24hReqs}次` : ""}
            </span>,
          );
        } else if (allowSecondMetric && !ttftShortenedForCriticalProof && useModel && model24hReqs) {
          const reqLabel = `24h ${model24hReqs}次`;
          if (modelMetricNodes.length === 0 && !hasCriticalProof && reqLabel.length >= 10) {
            singleMetricIsWide = true;
          }
          modelMetricNodes.push(
            <span
              key="model-24h-reqs"
              className="inline-flex min-w-0 truncate items-center rounded bg-sky-50/90 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-sky-700 ring-1 ring-sky-200/75 tnum dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-800/70"
              title={`本模型（${modelSlug}）24h 公开遥测调用 ${model24hReqs}次`}
            >
              {reqLabel}
            </span>,
          );
        }

        if (!singleMetricIsWide && modelMetricNodes.length < 2 && modelExtProof) {
          const extCls = modelExtProof.isRecent48h
            ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70"
            : "bg-indigo-50/75 text-indigo-700 ring-1 ring-indigo-200/75 hover:bg-indigo-100/80 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-800/70";
          modelMetricNodes.push(
            <button
              key="model-ext"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenVerifReport?.();
              }}
              title={
                modelExtProof.summary ||
                `本模型外部监测（${modelExtProof.source}）通过率 ${modelExtProof.pctText}（点击查看完整监测报告）`
              }
              className={`inline-flex min-w-0 items-center truncate rounded px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight transition-colors tnum ${extCls}`}
            >
              <span className="truncate">外监 {modelExtProof.pctText}</span>
            </button>,
          );
        }

        if (!singleMetricIsWide && modelMetricNodes.length < 2 && modelIqReport) {
          modelMetricNodes.push(
            <button
              key="model-iq"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenVerifReport?.();
              }}
              title={`本模型防降智/真伪实测通过 ${modelIqReport.iqPassed}/${modelIqReport.iqTotal}${modelIqReport.sourceName ? `（${modelIqReport.sourceName}）` : ""}（点击查看验证报告）`}
              className="inline-flex min-w-0 items-center truncate rounded bg-emerald-50 px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/80 transition-colors hover:bg-emerald-100 tnum dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
            >
              <span className="truncate">
                防降智 {modelIqReport.iqPassed}/{modelIqReport.iqTotal}
              </span>
            </button>,
          );
        }

        if (modelMetricNodes.length === 0 && modelCachePct != null) {
          modelMetricNodes.push(
            <button
              key="model-cache"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenVerifReport?.();
              }}
              title={`本模型实测缓存命中率 ${modelCachePct}%（点击查看验证报告）`}
              className="inline-flex shrink-0 items-center rounded bg-emerald-50 px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/80 transition-colors hover:bg-emerald-100 tnum dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
            >
              真缓 {modelCachePct}%
            </button>,
          );
        }

        if (modelMetricNodes.length === 0 && matchingModelReports.length > 0) {
          const firstReport = matchingModelReports[0];
          modelMetricNodes.push(
            <button
              key="model-verified-pass"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenVerifReport?.();
              }}
              title={`本模型已有实测通过记录${firstReport?.sourceName ? `（${firstReport.sourceName}）` : ""}（点击查看验证报告）`}
              className="inline-flex shrink-0 items-center rounded bg-emerald-50 px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/80 transition-colors hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
            >
              已实测
            </button>,
          );
        }
      }

      const hbTickCount = (strip.match(/[olsxe]/gi) ?? []).length;
      const hbSamplesDisplay =
        truth?.uptimeSamples != null && truth.uptimeSamples > 0
          ? truth.uptimeSamples
          : hbTickCount || 12;

      // ---- Structured 2-segment hover tooltip ----
      const rawStation24hTip = [
        rawStation24hSr != null ? `成功率 ${Number(rawStation24hSr.toFixed(1))}%` : "",
        rawStation24hReqs ? `调用 ${rawStation24hReqs}次` : "",
      ]
        .filter(Boolean)
        .join(" / ");
      const stationTipLine = `【站点稳定】${[
        `30天可达 ${stationUptimeText}（${sampleInfo.isZero ? "0次巡检" : sampleInfo.isUnknown ? "巡检次数未知" : `${truth?.uptimeSamples}次巡检`}）`,
        medianMs != null && medianMs > 0 ? `中位延迟 ${Math.round(medianMs)}ms` : "",
        p90Text ? `P90 ${p90Text}` : "",
        weekRate ? `7天可达 ${weekRate}` : "",
        streak ? `连稳 ${streak} 天` : "",
        peakHint ? peakHint.title : "",
        rawStation24hTip ? `全站24h ${rawStation24hTip}` : "",
        stationExtProof && !modelExtProof
          ? `站外监（${stationExtProof.source}）${stationExtProof.pctText}${stationExtProof.samplesText ? ` · ${stationExtProof.samplesText}` : ""}`
          : "",
        hasStatus || spUptime != null ? statusTip : "",
        `报价抓取 ${obsFresh.label}${absUtc ? `（${absUtc}）` : ""}`,
      ]
        .filter(Boolean)
        .join(" · ")}`;

      const modelTipParts = [
        modelTtftMs != null
          ? `本模型首字 ${Math.round(modelTtftMs)}ms${modelTps != null && modelTps > 0 ? ` / ${Math.round(modelTps)} tok/s` : ""}${modelProbeSource ? `（${modelProbeSource}）` : ""}`
          : "",
        useModel && (model24hSr != null || model24hReqs != null)
          ? [
              model24hSr != null ? `24h 成功率 ${Number(model24hSr.toFixed(1))}%` : "",
              model24hReqs ? `24h 调用 ${model24hReqs}次` : "",
              model24hLatMs ? `均耗 ${fmtCompactMs(model24hLatMs)}` : "",
            ]
              .filter(Boolean)
              .join(" / ")
          : "",
        modelExtProof
          ? `外部监测（${modelExtProof.source}）${modelExtProof.pctText}${modelExtProof.samplesText ? ` · ${modelExtProof.samplesText}` : ""}${modelExtProof.verifiedAt ? ` · ${formatRelativeTime(modelExtProof.verifiedAt)}` : ""}`
          : "",
        modelIqReport
          ? `防降智 ${modelIqReport.iqPassed}/${modelIqReport.iqTotal}${modelIqReport.sourceName ? `（${modelIqReport.sourceName}）` : ""}`
          : "",
        modelCachePct != null ? `实测缓存命中 ${modelCachePct}%` : "",
      ].filter(Boolean);
      const modelTipLine =
        modelTipParts.length > 0
          ? `【当前模型${modelSlug ? ` · ${modelSlug}` : ""}】${modelTipParts.join(" · ")}`
          : `【当前模型${modelSlug ? ` · ${modelSlug}` : ""}】当前模型暂无单独稳定性采样，以上为站级参考`;
      const tip = `${stationTipLine}\n${modelTipLine}`;

      return (
        <div
          className="min-w-0 space-y-1.5 text-[11px] leading-tight text-slate-500 tnum dark:text-slate-400"
          title={tip}
        >
          {/* Line 1: Station-level stability ([站] + 30d reachability + median HTTP latency + 1 key indicator) */}
          <div className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
            <span
              className="inline-flex shrink-0 items-center rounded bg-slate-100 px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              title="站点级接口可达与响应稳定性"
            >
              站
            </span>
            <span
              className={`shrink-0 text-[12.5px] font-bold leading-none ${stationUptimeCls}`}
              title={stationUptimeTip}
            >
              {stationUptimeText}
            </span>
            {medianMsText && (
              <span
                className={`inline-flex shrink-0 items-center rounded px-1 py-[0.5px] font-mono text-[10px] font-medium leading-tight tnum ${stationLatencyCls}`}
                title={stationLatencyTip}
              >
                {medianMsText}
              </span>
            )}
            {line1KeyIndicator}
          </div>

          {/* Line 2: Current-model stability / probes ([模] + real model metrics OR 待测 + scoped station supplement) */}
          <div className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
            <span
              className={`inline-flex shrink-0 items-center rounded px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight ${modelBadgeCls}`}
              title="当前选中模型的实测速度、24h 成功率与外部监测"
            >
              模
            </span>
            {hasModelData ? (
              <>
                {modelMetricNodes}
                {modelMetricNodes.length === 1 && !singleMetricIsWide && hasHbTicks && (
                  <span className="ml-0.5 inline-flex shrink-0 items-center">
                    <HeartbeatBarChart hbStrip={strip} muted={isVeryStale} size="sm" />
                  </span>
                )}
              </>
            ) : (
              <>
                <span
                  className="shrink-0 text-[10.5px] font-medium text-slate-400 dark:text-slate-500"
                  title="尚未对当前模型单独测速/统计单模成功率"
                >
                  待测
                </span>
                {stationExtProof ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenVerifReport?.();
                    }}
                    title={
                      stationExtProof.summary ||
                      `站级外部监测（${stationExtProof.source}）通过率 ${stationExtProof.pctText}（站级记录，非当前模型单独采样；点击查看监测报告）`
                    }
                    className={`inline-flex min-w-0 truncate items-center rounded px-1 py-[0.5px] text-[9.5px] font-semibold leading-tight transition-colors tnum ${
                      stationExtProof.isRecent48h
                        ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70"
                        : "bg-indigo-50/75 text-indigo-700 ring-1 ring-indigo-200/75 hover:bg-indigo-100/80 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-800/70"
                    }`}
                  >
                    站外监 {stationExtProof.pctText}
                  </button>
                ) : !useModel && station24hSr != null ? (
                  <span
                    className="inline-flex min-w-0 truncate items-center rounded bg-sky-50/90 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-sky-700 ring-1 ring-sky-200/75 tnum dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-800/70"
                    title={`全站公开遥测（非单模）：24h 成功率 ${Number(station24hSr.toFixed(1))}%${station24hReqs ? ` · 24h 调用 ${station24hReqs}次` : ""}`}
                  >
                    全站24h {Number(station24hSr.toFixed(1))}%
                  </span>
                ) : !useModel && station24hReqs ? (
                  <span
                    className="inline-flex min-w-0 truncate items-center rounded bg-sky-50/90 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-sky-700 ring-1 ring-sky-200/75 tnum dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-800/70"
                    title={`全站公开遥测（非单模）：24h 调用 ${station24hReqs}次`}
                  >
                    全站24h {station24hReqs}次
                  </span>
                ) : p90Text && !p90ShownOnLine1 ? (
                  <span
                    className="inline-flex min-w-0 truncate items-center rounded bg-slate-100/90 px-1 py-[0.5px] font-mono text-[9.5px] font-medium leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    title={`站级接口 P90 慢请求响应 ${p90Text}（站级参考，非当前模型单独采样）`}
                  >
                    站P90 {p90Text}
                  </span>
                ) : hasHbTicks ? (
                  <span
                    className="inline-flex min-w-0 items-center gap-1"
                    title={`站点近 12 次抓价巡检心跳（30天累计 ${hbSamplesDisplay} 次巡检，非当前模型单独采样）`}
                  >
                    <span className="shrink-0 text-[9.5px] text-slate-400 dark:text-slate-500">
                      站近12次
                    </span>
                    <HeartbeatBarChart hbStrip={strip} muted={isVeryStale} size="sm" />
                  </span>
                ) : activity24h === "active" ? (
                  <span className="inline-flex shrink-0 items-center rounded bg-slate-100 px-1 py-[0.5px] text-[9.5px] font-medium leading-tight text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    全站24h活跃
                  </span>
                ) : null}
              </>
            )}
          </div>
        </div>
      );
    }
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
    const targetSlug = (modelSlug || "").trim().toLowerCase();
    const matchingPassingReport = (verifReports ?? []).find((r) => {
      const slug = (r.modelSlug || "").trim().toLowerCase();
      if (!slug || slug === "unknown") return false;
      if (targetSlug && slug !== targetSlug) return false;
      return PASSING_VERDICTS.has(normVerdict(r.verdict));
    });
    const probe24hPct =
      matchingPassingReport?.uptime24h != null
        ? Math.round(matchingPassingReport.uptime24h * 10) / 10
        : null;
    const lowUptime = reachPct != null && reachPct < 80;
    const hasRecentFailTick = /[xe]/i.test(strip.slice(-4));
    const recentProbeAlert =
      !lowUptime && truth?.siteReachableRecent === false && (hasRecentFailTick || verifLevel === "L2!");
    const awaitingRecentCheck = !lowUptime && !recentProbeAlert && truth?.siteReachableRecent === false && !hasHbTicks;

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
              ? "该站已通过站级真实对话验证，但尚未对当前模型单独发起测速"
              : "尚未对当前模型单独发起真实对话测速，展示内容为站级巡检可达率、采样次数与接口响应参考",
      reachPct != null
        ? `网站可达 ${reachPct}%：近 30 天抓价接口成功率（${sampleInfo.text}）`
        : `暂无抓价可达率数据（${sampleInfo.text}）`,
      stationTrend,
      httpSec ? `${SCRAPE_LATENCY_NOTE}：${httpSec}` : "暂无抓价响应耗时记录",
      probe24hPct != null ? `外部真Token 24h 在线率：${probe24hPct}%` : "",
      cacheCoverage != null ? `全站价目表支持缓存计费覆盖率：${Math.round(cacheCoverage)}%` : "",
      activity24h === "active" ? "近 24 小时检测到公开调用活跃" : "",
      `采样时间：${obsFresh.label}${fetchedAt ? `（${fetchedAt}）` : ""}`,
      externalSec
        ? `外部站级探测延迟 ${externalSec}${truth?.externalProbeSource ? `（来源：${truth.externalProbeSource}）` : ""}，仅代表网站响应，非模型出字速度`
        : "",
      defaultGroupAvailable === true ? "该模型在默认分组（default）即可直连调用" : defaultGroupAvailable === false ? "需手动切换至非默认分组调用" : "",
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
      <span className={hideShieldOnXl ? "xl:hidden" : undefined}>
        <AuthenticityShieldPill
          state={shieldState}
          open={verifOpen}
          onClick={onOpenVerifReport}
        />
      </span>
    );

    const line2Extra: Array<{ text: string; cls?: string }> = [];
    if (obsFresh.state === "future" || obsFresh.state === "missing" || obsFresh.state === "expired" || obsFresh.state === "stale") {
      line2Extra.push({ text: obsFresh.label, cls: obsFresh.textCls });
    } else if (activity24h === "active") {
      line2Extra.push({ text: "24h活跃", cls: "text-emerald-600 dark:text-emerald-400 font-medium" });
    }
    if (obsFresh.state === "fresh") {
      line2Extra.push({ text: obsFresh.shortLabel });
    }
    if (hasStatus) {
      line2Extra.push({ text: "状态页", cls: "text-blue-600 dark:text-blue-400" });
    }

    return (
      <div onClick={onClick} className={`min-w-0 tnum ${clickCls}`} title={tip.join("；")}>
        {/* Line 1: Honest evidence ladder (model TTFT -> model verified -> reachability + sample depth + HTTP latency) */}
        <div className="flex min-w-0 items-center gap-1 whitespace-nowrap text-[12px] leading-[17px]">
          {ttftMs != null && !shieldState.isAlert ? (
            <span className="truncate">
              <span
                className={`font-semibold ${
                  slow ? "text-amber-600 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"
                }`}
              >
                出字 {fmtSec(ttftMs)}
              </span>
              {tps != null && <span className="text-slate-500 dark:text-slate-400"> · {tps}t/s</span>}
            </span>
          ) : isModelVerified ? (
            <span className="truncate font-semibold text-emerald-700 dark:text-emerald-400">
              ✓ 本模型已验{reachPct != null ? ` · 网站可达 ${reachPct}%` : ""}
              {httpSec ? ` · 接口 ${httpSec}` : ""}
            </span>
          ) : lowUptime ? (
            <>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
              <span className="shrink-0 font-semibold text-rose-600 dark:text-rose-400">
                {reachPct != null ? `可达 ${reachPct}%` : "近检异常"}
              </span>
              <span className="truncate text-[11px] font-medium text-rose-600 dark:text-rose-400">
                {httpSec ? `· 接口${httpSec}` : "· 偏低"}
              </span>
            </>
          ) : recentProbeAlert ? (
            <>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
              {reachPct != null ? (
                <>
                  <span className="shrink-0 font-semibold text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                    可达 {reachPct}%
                  </span>
                  {httpSec && (
                    <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">· 接口{httpSec}</span>
                  )}
                  <span className="truncate text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    {verifLevel === "L2!" ? "· 风控异常" : "· 近检异常"}
                  </span>
                </>
              ) : (
                <span className="shrink-0 font-semibold text-rose-600 dark:text-rose-400">
                  {verifLevel === "L2!" ? "风控异常" : "近检异常"}
                </span>
              )}
            </>
          ) : reachPct != null ? (
            <>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  !obsFresh.canPaintGreen
                    ? obsFresh.dotCls
                    : sampleInfo.isZero
                      ? "bg-slate-400"
                      : reachPct >= 97
                        ? "bg-emerald-500"
                        : reachPct >= 90
                          ? "bg-amber-500"
                          : "bg-rose-500"
                }`}
              />
              <span
                className={`shrink-0 font-semibold ${
                  !obsFresh.canPaintGreen
                    ? obsFresh.state === "future"
                      ? "text-rose-600 dark:text-rose-400"
                      : obsFresh.state === "stale"
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-slate-500 dark:text-slate-400"
                    : "text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400"
                }`}
              >
                {sampleInfo.isZero ? "0 次 · 未测" : `可达 ${reachPct}%`}
              </span>
              {!sampleInfo.isZero && (
                <span
                  className={`shrink-0 text-[10.5px] ${
                    lowSample ? "font-medium text-amber-600 dark:text-amber-400" : "text-slate-400 dark:text-slate-500"
                  }`}
                >
                  ({sampleInfo.text})
                </span>
              )}
              {httpSec ? (
                <span
                  className={`shrink-0 text-[11px] ${
                    !obsFresh.canPaintGreen
                      ? "font-normal text-slate-500 dark:text-slate-400"
                      : medianMs != null && medianMs < 1000
                        ? "font-medium text-emerald-600 dark:text-emerald-400"
                        : medianMs != null && medianMs >= 2500
                          ? "font-medium text-amber-600 dark:text-amber-400"
                          : "font-normal text-slate-500 dark:text-slate-400"
                  }`}
                >
                  · 接口{httpSec}
                </span>
              ) : externalSec ? (
                <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">· 外探{externalSec}</span>
              ) : (
                <span className="shrink-0 text-[10.5px] text-slate-400 dark:text-slate-500">· 待测速</span>
              )}
              {awaitingRecentCheck && (
                <span className="shrink-0 text-[10.5px] text-slate-400 dark:text-slate-500">· 待近检</span>
              )}
            </>
          ) : (
            <span className="truncate font-medium text-slate-500 dark:text-slate-400">
              {httpSec ? `接口 ${httpSec}` : "可达率未知"}
            </span>
          )}
        </div>

        {/* Line 2: 12-bar heartbeat + mobile Shield + concise group/24h/freshness */}
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] leading-[15px] text-slate-500 dark:text-slate-400">
          {miniStrip}
          {shieldPill}
          {probe24hPct != null ? (
            <span className="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">
              本模型24h {probe24hPct}%
            </span>
          ) : !hideGroupHint && defaultGroupAvailable === true ? (
            <span className="shrink-0 text-slate-500 dark:text-slate-400">默认直连</span>
          ) : !hideGroupHint && defaultGroupAvailable === false ? (
            <span className="shrink-0 text-amber-600/90 dark:text-amber-400">需切分组</span>
          ) : hasHbTicks ? (
            <span className="shrink-0 text-slate-400 dark:text-slate-500">近12次</span>
          ) : null}
          {peakHint ? (
            <span
              className={`inline-flex shrink-0 items-center rounded px-1.5 py-[0.5px] text-[9.5px] font-semibold leading-tight ${PEAK_HINT_TONE_CLS[peakHint.tone]}`}
              title={peakHint.title}
            >
              {peakHint.label}
            </span>
          ) : (
            line2Extra.slice(0, 1).map((part, idx) => (
              <span key={idx} className={`truncate text-[10.5px] ${part.cls || "text-slate-400 dark:text-slate-500"}`}>
                · {part.text}
              </span>
            ))
          )}
        </div>
      </div>
    );
  }

  // Station scope (legacy callers such as SignalsPage): never claim model output speed or paint stale/missing/future green.
  const isProbed = verifLevel === "L2+" || verifLevel === "L4+";
  const probedTtftMs = isProbed && verifTtftMs != null && verifTtftMs > 0 ? verifTtftMs : null;
  const latencyMs = probedTtftMs ?? medianMs;
  const secTxt = fmtSec(latencyMs);
  const isSlow = latencyMs != null && latencyMs > SLOW_TTFT_MS;
  const stationCanGreen = obsFresh.canPaintGreen && !sampleInfo.isZero;

  const subTxt =
    obsFresh.state === "future"
      ? "时间戳异常"
      : obsFresh.state === "missing"
        ? secTxt
          ? `${secTxt} · 采样时间未知`
          : "采样时间未知"
        : obsFresh.state === "expired"
          ? `${obsFresh.shortLabel}${secTxt ? ` · ${secTxt}` : ""}`
          : obsFresh.state === "stale"
            ? `${obsFresh.label}${secTxt ? ` · ${secTxt}` : ""}`
            : secTxt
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
  const subCls =
    obsFresh.state === "future"
      ? "text-rose-600 font-medium dark:text-rose-400"
      : obsFresh.state === "stale" || isSlow
        ? "text-amber-600 font-medium dark:text-amber-400"
        : "text-slate-500 dark:text-slate-400 group-hover:text-blue-600";

  const tipParts = [
    isProbed ? "该站点已通过站级真实对话验证（未必覆盖每个模型）" : "近 30 天公开接口自动巡检在线率",
    `样本数：${sampleInfo.text}`,
    stationTrend,
    `采样时间：${obsFresh.label}${fetchedAt ? `（${fetchedAt}）` : ""}`,
    probedTtftMs != null ? `站级验证首字 ${fmtSec(probedTtftMs)}` : medianMs != null ? `${SCRAPE_LATENCY_NOTE}：${fmtSec(medianMs)}` : "",
    verifTps ? `站级验证生成速度约 ${verifTps} 字/秒` : "",
    isSlow ? "响应超过 3 秒，对话等待感较明显" : "",
    HB_LEGEND,
  ].filter(Boolean);

  if (compact) {
    return (
      <div onClick={onClick} className={`tnum ${clickCls}`} title={[...tipParts, peakHint?.title].filter(Boolean).join("；")}>
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className={`text-[13px] font-semibold leading-[18px] ${uptimeTone(uptime30d, stationCanGreen)}`}>
            {sampleInfo.isZero ? "0 次 · 未测" : reachPct != null ? `${reachPct}%` : "—"}
          </span>
          {peakHint && (
            <span
              className={`inline-flex shrink-0 items-center rounded px-1.5 py-[0.5px] text-[9.5px] font-semibold leading-tight ${PEAK_HINT_TONE_CLS[peakHint.tone]}`}
              title={peakHint.title}
            >
              {peakHint.label}
            </span>
          )}
        </div>
        <div className={`mt-0.5 whitespace-nowrap text-[11px] leading-[15px] ${subCls}`}>{subTxt}</div>
      </div>
    );
  }

  return (
    <div onClick={onClick} className={`inline-flex flex-col gap-1.5 tnum ${clickCls}`} title={tipParts.join("；")}>
      <div className="flex items-baseline gap-2">
        <span className={`text-[14.5px] font-semibold ${uptimeTone(uptime30d, stationCanGreen)}`}>
          {sampleInfo.isZero ? "0 次 · 未测" : reachPct != null ? `${reachPct}%` : "—"}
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
