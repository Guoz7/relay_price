import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  DatabaseZap,
  Gauge,
  KeyRound,
  Lock,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { fmtSecZh, formatRelativeTime } from "@relay/shared";
import { useAppStore } from "../lib/store";
import { ApiError, fetchSiteDetail, fetchSiteTelemetry, type SiteTelemetryResponse } from "../lib/api";
import {
  fmtSiteWeekTokens,
  fmtTokenShort,
  MAX_CREDIBLE_SITE_WEEK_TOKENS,
  SITE_WEEK_TOKENS_TIP,
} from "./StationZeroOpenDossier";

export interface SiteCommunityTelemetryCardProps {
  domainParam: string;
  hideObservations?: boolean;
}

function l0StatusBadge(status: string): { label: string; className: string; dotClass: string } {
  switch (status) {
    case "healthy":
      return {
        label: "站点巡检正常",
        className: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
        dotClass: "bg-emerald-500",
      };
    case "degraded":
      return {
        label: "站点有波动",
        className: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
        dotClass: "bg-amber-500",
      };
    case "flagged":
    case "down":
      return {
        label: "站点异常预警",
        className: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
        dotClass: "bg-rose-500",
      };
    default:
      return {
        label: "站点待巡检",
        className: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
        dotClass: "bg-slate-400",
      };
  }
}

function rateToneClass(rate: number | null): string {
  if (rate == null) return "text-slate-500 dark:text-slate-400";
  if (rate >= 95) return "text-emerald-700 dark:text-emerald-400";
  if (rate >= 80) return "text-amber-700 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

function fmtPct(val: number | null): string {
  if (val == null || !Number.isFinite(val)) return "—";
  return `${Number.isInteger(val) ? val : val.toFixed(1)}%`;
}

export interface SiteVerifItem {
  tier: string;
  verdict: string;
  modelSlug?: string;
  uptime24h: number | null;
  ttftMs: number | null;
  tps: number | null;
  cacheHitRate?: number | null;
  iqPassed?: number | null;
  iqTotal?: number | null;
  sourceName: string;
  summary: string | null;
  proofUrl?: string | null;
  verifiedAt: string;
}

export interface Evidence {
  l1: {
    observed_at: string; auth_state: string; concurrency: number | null; usd_to_cny_rate: number | null;
    logged_in_groups: string[];
    channels: Array<{
      channel_name: string; primary_model: string | null; availability_24h: number | null; availability_7d: number | null;
      primary_latency_ms: number | null; ping_latency_ms: number | null; timeline: unknown[]; uptime: number | null;
      status?: string | number | null; cache_rate?: number | null;
    }>;
  } | null;
  spots: Array<{
    model_slug: string; group_name: string; source_kind: string; observed_at: string;
    ttft_ms: number | null; passed: number | null; ok: number | null; iq_score: number | null;
    authenticity_score: number | null; reasoning_tokens: number | null;
  }>;
  procurement: Array<{
    model_slug: string; group_name: string; tier: string; stage: string; status: string; updated_at: string;
    samples_20plus_ok: number; receipt_tri_match_ok: number; effective_cny_rate: number | null;
  }>;
  publicTelemetry?: {
    weekTokens: number | null;
    dailyAvgTokens: number | null;
    perf24hReqs: number | null;
    perf24hSr: number | null;
    annCount: number | null;
    uptimeKuma: unknown;
    perfByModel: Array<{
      model: string;
      sr: number | null;
      ttftSec: number | null;
      tps: number | null;
      reqs: number | null;
      recentBars?: number[];
    }>;
  } | null;
  summary?: {
    hasL1: boolean;
    loggedInGroupsCount: number;
    concurrency: number | null;
    channelsCount: number;
    avgAvail24h: number | null;
    avgAvail7d: number | null;
    medianLatencyMs: number | null;
    spotCount: number;
    passedSpotCount: number;
    latestSpotAt: string | null;
    weekTokens: number | null;
    dailyAvgTokens: number | null;
    perf24hReqs: number | null;
    perf24hSr: number | null;
  } | null;
}

const verdictLabels: Record<string, string> = {
  authentic: "验真通过", verified_live: "实时可调用", pass: "通过", suspect: "存疑",
  downgraded: "疑似降智", fake: "疑似套壳", fail: "未通过", failed: "未通过",
};

// Older snapshots include internal labels even in public summaries and alerts.
function publicText(text: string): string {
  return text.replace(/\bL0\s*探针/g, "站点巡检").replace(/\bL0\b/g, "站点巡检")
    .replace(/\bL1\b/g, "站方自报").replace(/\bL2\b\+?/g, "外部实测")
    .replace(/\bL3\b\+?/g, "密钥实测").replace(/\bL4\b\+?/g, "深度核验")
    .replace(/\bTTFT\b/gi, "首字耗时").replace(/\bTPS\b/gi, "吐字速度")
    .replace(/\bDAU\b/g, "日活跃用户").replace(/\bMAU\b/g, "月活跃用户")
    .replace(/\bschema\b/gi, "数据格式").replace(/周吞吐/g, "周耗");
}

function computeAvg(vals: Array<number | null | undefined>): number | null {
  const valid = vals.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!valid.length) return null;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

export function SiteLoginStabilityBanner({
  data,
  verifications = [],
  defaultExpanded = false,
  onOpenKeyTester,
}: {
  data?: Evidence | null;
  verifications?: SiteVerifItem[];
  defaultExpanded?: boolean;
  onOpenKeyTester?: () => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [activeTab, setActiveTab] = useState<"all" | "channels" | "tokens" | "spots">("all");

  const l1 = data?.l1 ?? null;
  const spots = data?.spots ?? [];
  const procurement = data?.procurement ?? [];
  const tele = data?.publicTelemetry ?? null;
  const channels = l1?.channels ?? [];
  const perfModels = tele?.perfByModel ?? [];
  const weekTokInfo = fmtSiteWeekTokens(tele?.weekTokens);
  const dailyRaw = tele?.dailyAvgTokens;
  const daily =
    !weekTokInfo?.outlier &&
    dailyRaw != null &&
    Number.isFinite(dailyRaw) &&
    dailyRaw <= MAX_CREDIBLE_SITE_WEEK_TOKENS / 7
      ? fmtTokenShort(dailyRaw)
      : null;
  const usage = weekTokInfo?.outlier
    ? "站方自报周量异常偏高（未采信）"
    : [weekTokInfo && `自报周量 ${weekTokInfo.text} Token`, daily && `日均 ${daily} Token`]
        .filter(Boolean)
        .join(" · ");
  const summary = [
    !weekTokInfo?.outlier && (daily ? `自报日均 ${daily} Token` : weekTokInfo && `自报周量 ${weekTokInfo.text} Token`),
    tele?.perf24hSr != null && tele.perf24hSr > 0 && `24h 成功率 ${fmtPct(tele.perf24hSr)}`,
    tele?.perf24hReqs != null && tele.perf24hReqs > 0 && `${tele.perf24hReqs} 次请求`,
    !daily && !weekTokInfo && l1?.concurrency != null && l1.concurrency > 0 && `并发 ${l1.concurrency}`,
  ].filter(Boolean).join(" · ");

  const avg24 = data?.summary?.avgAvail24h ?? computeAvg(channels.map((c) => c.availability_24h));
  const avg7d = data?.summary?.avgAvail7d ?? computeAvg(channels.map((c) => c.availability_7d));
  const medianChanLat = data?.summary?.medianLatencyMs ?? (() => {
    const lats = channels
      .map((c) => (c.primary_latency_ms && c.primary_latency_ms > 0 ? c.primary_latency_ms : c.ping_latency_ms))
      .filter((v): v is number => typeof v === "number" && v > 0)
      .sort((a, b) => a - b);
    return lats.length > 0 ? lats[Math.floor(lats.length / 2)] : null;
  })();

  // Strictly separate real Key IQ/fingerprint tests from L2 external multi-source probes
  const isKeyTestVerif = (v: SiteVerifItem) =>
    (v.iqPassed != null && v.iqTotal != null && v.iqTotal > 0) ||
    (!String(v.sourceName || "").toLowerCase().startsWith("external") &&
      ["L3", "L4", "L3+", "L4+"].includes((v.tier || "").toUpperCase()));
  const keyVerifs = verifications.filter(isKeyTestVerif);
  const extVerifs = verifications.filter((v) => !isKeyTestVerif(v));
  const totalKeyTests = spots.length + keyVerifs.length;
  const passedSpotCount = spots.filter((s) => s.passed === 1 || (s.ok === 1 && s.passed !== 0)).length;
  const passedKeyVerifCount = keyVerifs.filter((v) =>
    ["authentic", "verified_live", "pass"].includes((v.verdict || "").toLowerCase()),
  ).length;
  const bestIq = spots.reduce<number | null>(
    (acc, s) => (s.iq_score != null && (acc == null || s.iq_score > acc) ? s.iq_score : acc),
    null,
  );
  const bestAuth = spots.reduce<number | null>(
    (acc, s) =>
      s.authenticity_score != null && (acc == null || s.authenticity_score > acc)
        ? s.authenticity_score
        : acc,
    null,
  );
  const hasAnyEvidence =
    Boolean(l1) || channels.length > 0 || spots.length > 0 || verifications.length > 0 || perfModels.length > 0 || Boolean(tele) || procurement.length > 0;

  return (
    <section
      aria-label="站内通道与Token稳定性实测"
      className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900"
    >
      {/* L1 Always-Visible Crisp Strip */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 bg-slate-50/75 px-3 py-2 dark:bg-slate-950/55 ${
          expanded ? "border-b border-slate-200/80 dark:border-slate-800" : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-[11.5px] tnum">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-emerald-100/90 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
            <Radio className="h-3.5 w-3.5" />
          </span>
          <h2 className="text-[12.5px] font-bold text-slate-900 dark:text-white">
            站内通道 &amp; Token 稳定性
          </h2>
          <span
            className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            title="已自动脱敏剔除账号密码、Cookies 与 Key 原文"
          >
            <Lock className="h-2.5 w-2.5" />
            仅公开脱敏指标
          </span>

          {/* L3 Key IQ / Fingerprint Verification Pill */}
          {totalKeyTests > 0 ? (
            <button
              type="button"
              onClick={() => {
                setActiveTab("spots");
                setExpanded(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-200/90 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              <KeyRound className="h-3 w-3 shrink-0" />
              <span>
                密钥实测 {passedSpotCount + passedKeyVerifCount}/{totalKeyTests}
                {bestIq != null && bestIq > 0 ? ` · 推理 ${bestIq}` : ""}
                {bestAuth != null && bestAuth > 0 ? ` · 真伪 ${bestAuth}` : ""}
              </span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              <KeyRound className="h-2.5 w-2.5" />
              密钥指纹待测
            </span>
          )}
          {extVerifs.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("spots");
                setExpanded(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-200/80 bg-indigo-50/75 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100/80 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
            >
              外部实测 {extVerifs.length} 条
            </button>
          )}

          {/* Post-login L1 Channels Stability Pill */}
          {(channels.length > 0 || (l1?.logged_in_groups.length ?? 0) > 0) && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("channels");
                setExpanded(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/75 px-2 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
            >
              <span>
                {channels.length > 0 ? `站方自报通道 ${channels.length} 路` : `可见分组 ${l1?.logged_in_groups.length}`}
                {avg24 != null && avg24 > 0 ? ` · 24h ${fmtPct(avg24)}` : ""}
                {avg7d != null && avg7d > 0 ? ` · 7天 ${fmtPct(avg7d)}` : ""}
                {medianChanLat != null && medianChanLat > 0 ? ` · ${medianChanLat}ms` : ""}
              </span>
            </button>
          )}

          {/* Token Throughput & 24h Request Success Pill */}
          {summary && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("tokens");
                setExpanded(true);
              }}
              title={weekTokInfo && !weekTokInfo.outlier ? SITE_WEEK_TOKENS_TIP : undefined}
              className="inline-flex items-center gap-1 rounded-md border border-teal-200/80 bg-teal-50/75 px-2 py-0.5 text-[11px] font-semibold text-teal-700 hover:bg-teal-100/80 dark:border-teal-800 dark:bg-teal-950/50 dark:text-teal-300"
            >
              <span>{summary}</span>
            </button>
          )}
          {weekTokInfo?.outlier && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("tokens");
                setExpanded(true);
              }}
              title={SITE_WEEK_TOKENS_TIP}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200/85 bg-slate-100/80 px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400"
            >
              <span>站方自报周量异常偏高（未采信）</span>
            </button>
          )}
          {procurement.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("channels");
                setExpanded(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-amber-200/80 bg-amber-50/75 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100/80 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
            >
              <span>实扣核验 {procurement.length} 条</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenKeyTester && (
            <button
              type="button"
              onClick={onOpenKeyTester}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-emerald-200/90 bg-emerald-50/70 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              <ShieldCheck className="h-3 w-3" />
              测我的 Key
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <span>{expanded ? "收起明细" : "展开稳定性报告"}</span>
            {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* L2 Expandable Detailed Breakdown */}
      {expanded && (
        <div className="space-y-3 p-3.5 text-xs text-slate-600 dark:text-slate-300">
          {!hasAnyEvidence ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-3 py-2.5 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
              <span>该站暂未沉淀站内登录后通道/Token稳定性样本；你可以使用自己的 Key 进行 4 维智商指纹实时检测并共享脱敏状态。</span>
              {onOpenKeyTester && (
                <button
                  type="button"
                  onClick={onOpenKeyTester}
                  className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600"
                >
                  立即 4 维测 Key →
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Filter Sub-Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
                <div className="inline-flex max-w-full flex-wrap rounded-full border border-slate-200/80 bg-slate-50 p-0.5 text-[11px] tnum dark:border-slate-700 dark:bg-slate-950">
                  {(
                    [
                      ["all", "全部", 0],
                      ["spots", "实测记录", totalKeyTests + extVerifs.length],
                      ["channels", "站内通道", channels.length],
                      ["tokens", "模型用量", perfModels.length],
                    ] as const
                  ).map(([id, lbl, count]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`rounded-full px-2.5 py-0.5 font-semibold transition-colors ${
                        activeTab === id
                          ? "bg-white text-blue-700 shadow-2xs dark:bg-slate-800 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {lbl}{count > 0 && ` (${count})`}
                    </button>
                  ))}
                </div>
                {l1 && (
                  <span className="text-[11px] text-slate-400 tnum">
                    站内观测 {formatRelativeTime(l1.observed_at)}
                    {l1.concurrency != null && l1.concurrency > 0 && ` · 并发 ${l1.concurrency}`}
                    {l1.logged_in_groups.length > 0 && ` · 可见分组 ${l1.logged_in_groups.length} 个`}
                    {l1.usd_to_cny_rate != null && l1.usd_to_cny_rate > 0 && ` · 站内折算 ¥${l1.usd_to_cny_rate}`}
                  </span>
                )}
              </div>

              {/* 1. Key IQ & Authenticity Fingerprint Tests */}
              {(activeTab === "all" || activeTab === "spots") && (spots.length > 0 || verifications.length > 0) && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[12px] font-bold text-slate-800 dark:text-slate-100">
                      🔑 模型验真与推理测试记录
                    </h3>
                    <span className="text-[10.5px] text-slate-400">
                      包含协议指纹、推理签名、工具调用与动态逻辑题实测
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 tnum">
                    {spots.map((s, i) => {
                      const passOk = s.ok === 0 ? false : s.passed === 1 || (s.ok === 1 && s.passed !== 0);
                      return (
                        <div
                          key={`spot-${i}`}
                          className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                            passOk
                              ? "border-emerald-200/80 bg-emerald-50/45 dark:border-emerald-900/60 dark:bg-emerald-950/25"
                              : "border-rose-200/80 bg-rose-50/45 dark:border-rose-900/60 dark:bg-rose-950/25"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-mono font-bold text-slate-900 dark:text-white truncate">
                              {s.model_slug || "全站采样"} · {s.group_name || "默认分组"}
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                passOk
                                  ? "bg-emerald-600 text-white"
                                  : "bg-rose-600 text-white"
                              }`}
                            >
                              {s.ok === 0 ? "请求失败" : s.passed === 1 ? "智商/指纹通过" : s.passed === 0 ? "未通过" : "请求成功"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-slate-600 dark:text-slate-300">
                            {s.iq_score != null && s.iq_score > 0 && <b>推理得分 {s.iq_score}</b>}
                            {s.authenticity_score != null && s.authenticity_score > 0 && <b>真实性 {s.authenticity_score}</b>}
                            {s.ttft_ms != null && s.ttft_ms > 0 && <span className="font-mono">首字 {s.ttft_ms}ms</span>}
                            {s.reasoning_tokens != null && s.reasoning_tokens > 0 && <span>推理 {s.reasoning_tokens} Token</span>}
                            <span className="text-slate-400">{[publicText(s.source_kind || ""), formatRelativeTime(s.observed_at)].filter(Boolean).join(" · ")}</span>
                          </div>
                        </div>
                      );
                    })}
                    {verifications.map((v, i) => {
                      const isPass = ["authentic", "verified_live", "pass"].includes((v.verdict || "").toLowerCase());
                      const isBad = ["fake", "downgraded", "suspect"].includes((v.verdict || "").toLowerCase());
                      return (
                        <div
                          key={`verif-${i}`}
                          className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                            isBad
                              ? "border-rose-200/80 bg-rose-50/45 dark:border-rose-900/60 dark:bg-rose-950/25"
                              : isPass
                                ? "border-emerald-200/80 bg-emerald-50/45 dark:border-emerald-900/60 dark:bg-emerald-950/25"
                                : "border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-mono font-bold text-slate-900 dark:text-white truncate">
                              {v.modelSlug || "站级"} · {publicText(v.sourceName || "")}
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                isBad ? "bg-rose-600 text-white" : isPass ? "bg-emerald-600 text-white" : "bg-slate-600 text-white"
                              }`}
                            >
                              {verdictLabels[v.verdict?.toLowerCase()] ?? "待核实"} · {isKeyTestVerif(v) ? "密钥实测" : "外部实测"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-slate-600 dark:text-slate-300">
                            {v.iqPassed != null && v.iqTotal != null && v.iqTotal > 0 && <b>推理通过 {v.iqPassed}/{v.iqTotal}</b>}
                            {v.cacheHitRate != null && v.cacheHitRate > 0 && <span>缓存命中 {Math.round(v.cacheHitRate * 100)}%</span>}
                            {v.ttftMs != null && v.ttftMs > 0 && <span className="font-mono">首字 {Math.round(v.ttftMs)}ms</span>}
                            {v.tps != null && v.tps > 0 && <span>吐字 {v.tps} Token/秒</span>}
                            {v.uptime24h != null && v.uptime24h > 0 && <span>24h {fmtPct(v.uptime24h)}</span>}
                            <span className="text-slate-400">{formatRelativeTime(v.verifiedAt)}</span>
                          </div>
                          {v.summary && <p className="mt-1 line-clamp-2 text-[10.5px] text-slate-500">{publicText(v.summary)}</p>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 2. L1 Station Channel Monitors Table (Sanitized public stats, no login wall) */}
              {(activeTab === "all" || activeTab === "channels") && l1 && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[12px] font-bold text-slate-800 dark:text-slate-100">
                      📡 站方自报通道稳定性明细（已脱敏）
                    </h3>
                    {l1.logged_in_groups.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10.5px] text-slate-400">可见分组：</span>
                        {l1.logged_in_groups.slice(0, 8).map((g) => (
                          <span key={g} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {g}
                          </span>
                        ))}
                        {l1.logged_in_groups.length > 8 && (
                          <span className="text-[10px] text-slate-400">+{l1.logged_in_groups.length - 8}</span>
                        )}
                      </div>
                    )}
                  </div>
                  {channels.length > 0 ? (
                    <div className="max-h-60 overflow-auto rounded-lg border border-slate-100 dark:border-slate-800">
                      <table className="w-full whitespace-nowrap text-right text-[11px] tabular-nums">
                        <thead className="sticky top-0 bg-slate-50 text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          <tr>
                            <th className="px-2.5 py-1.5 text-left">频道 / 主模型</th>
                            <th className="px-2 py-1.5">24h 可用率</th>
                            <th className="px-2 py-1.5">7天可用率</th>
                            <th className="px-2 py-1.5">主模型 / 网络延迟 (ms)</th>
                            <th className="px-2 py-1.5">心跳脉冲</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          {channels.map((m, i) => (
                            <tr key={i} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                              <td className="px-2.5 py-1.5 text-left">
                                <span className="font-semibold text-slate-800 dark:text-slate-100">{m.channel_name}</span>
                                <span className="ml-1.5 font-mono text-[10.5px] text-slate-400">{m.primary_model || "未标型号"}</span>
                              </td>
                              <td className={`px-2 py-1.5 font-bold ${rateToneClass(m.availability_24h)}`}>{fmtPct(m.availability_24h)}</td>
                              <td className={`px-2 py-1.5 font-semibold ${rateToneClass(m.availability_7d)}`}>{fmtPct(m.availability_7d)}</td>
                              <td className="px-2 py-1.5 text-slate-600 dark:text-slate-300">
                                {m.primary_latency_ms ?? "—"} / {m.ping_latency_ms ?? "—"}
                              </td>
                              <td className="px-2 py-1.5 text-slate-400">{m.timeline.length} 点</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
                      暂无各通道的公开延迟数据。
                    </div>
                  )}
                </div>
              )}

              {/* 3. Public Telemetry Token Throughput & Per-Model Stability */}
              {(activeTab === "all" || activeTab === "tokens") && (perfModels.length > 0 || usage) && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[12px] font-bold text-slate-800 dark:text-slate-100">
                      🪙 站内公开用量与近 24 小时模型稳定性
                    </h3>
                    {usage && (
                      <span
                        title={weekTokInfo ? SITE_WEEK_TOKENS_TIP : undefined}
                        className={`text-[11px] font-semibold tnum ${
                          weekTokInfo?.outlier
                            ? "text-slate-400 dark:text-slate-500"
                            : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {usage}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 tnum">
                    {perfModels.map((m) => (
                      <div
                        key={m.model}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/75 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/40"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono text-[11px] font-bold text-slate-800 dark:text-slate-100">
                            {m.model}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {[
                              m.ttftSec != null && m.ttftSec > 0 && `首字 ${m.ttftSec}s`,
                              m.tps != null && m.tps > 0 && `吐字 ${m.tps} Token/秒`,
                              m.reqs != null && m.reqs > 0 && `${m.reqs}次`,
                            ].filter(Boolean).join(" · ")}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {m.recentBars && m.recentBars.length > 0 && (
                            <span className="inline-flex items-center gap-[1.5px]">
                              {m.recentBars.slice(-8).map((val, bi) => (
                                <span
                                  key={bi}
                                  className={`h-3 w-1 rounded-full ${
                                    val >= 90 ? "bg-emerald-500" : val >= 60 ? "bg-amber-400" : "bg-rose-500"
                                  }`}
                                  title={`${val}%`}
                                />
                              ))}
                            </span>
                          )}
                          <span className={`font-bold ${rateToneClass(m.sr)}`}>{fmtPct(m.sr)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 4. L4 Procurement Tri-Match Audit Records (Sanitized summary, public) */}
              {(activeTab === "all" || activeTab === "channels") && procurement.length > 0 && (
                <div className="space-y-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <h3 className="text-[11.5px] font-bold text-slate-700 dark:text-slate-200">
                    🧾 采购实扣三单对账 ({procurement.length} 条 · 仅公开脱敏核账结论)
                  </h3>
                  {procurement.map((r, i) => (
                    <p key={i} className="break-words text-[11px] text-slate-500">
                      {r.model_slug} / {r.group_name || "组未知"} ·{" "}
                      {r.tier === "L4" && r.samples_20plus_ok && r.receipt_tri_match_ok ? "实扣已核验" : "核验中"}
                      {" · "}20 次样本{r.samples_20plus_ok ? "达标" : "待核"} · 三单{r.receipt_tri_match_ok ? "一致" : "待核"}
                      {r.effective_cny_rate != null && ` · 实付折算率 ${r.effective_cny_rate}`} · {formatRelativeTime(r.updated_at)}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function SiteCommunityTelemetryCard({ domainParam, hideObservations = false }: SiteCommunityTelemetryCardProps) {
  const { authToken } = useAppStore();
  const detail = useQuery({
    queryKey: ["site-detail", domainParam, Boolean(authToken)],
    queryFn: () => fetchSiteDetail(domainParam),
    staleTime: 30_000,
    enabled: Boolean(domainParam) && !hideObservations,
    retry: false,
  });
  const data = (detail.data as { observations?: Evidence } | undefined)?.observations;
  return <>
    {!hideObservations && detail.isSuccess && detail.data.ok && data && <SiteLoginStabilityBanner data={data} />}
    <CommunityTelemetry domainParam={domainParam} />
  </>;
}

function CommunityTelemetry({ domainParam }: SiteCommunityTelemetryCardProps) {
  const cleanParam = (domainParam || "").trim();
  const [emptyExpanded, setEmptyExpanded] = useState(false);

  const telQ = useQuery<SiteTelemetryResponse>({
    queryKey: ["site-telemetry", cleanParam],
    queryFn: () => fetchSiteTelemetry(cleanParam),
    enabled: Boolean(cleanParam),
    staleTime: 30_000,
    retry: false,
  });

  if (!cleanParam) return null;

  if (telQ.isLoading) {
    return (
      <section className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
          <Activity className="h-3.5 w-3.5 animate-pulse text-blue-500 motion-reduce:animate-none" />
          <span>正在加载近 24 小时社区实测数据…</span>
        </div>
      </section>
    );
  }

  if (telQ.isError) {
    const err = telQ.error;
    if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
      return null;
    }
    return (
      <section className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-slate-400" />
            社区实测数据暂时无法加载
          </span>
          <button
            type="button"
            onClick={() => void telQ.refetch()}
            className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            重试
          </button>
        </div>
      </section>
    );
  }

  const data = telQ.data;
  if (!data?.ok) return null;

  const badge = l0StatusBadge(data.l0Status);
  const alert = data.communityAlert;
  const ttftSub = data.medianTtftMs != null ? fmtSecZh(data.medianTtftMs) : "";
  const updatedText = formatRelativeTime(data.updatedAt);

  // When no community BYOK reports exist yet and no outage alert is active, collapse into a compact 1-line strip
  if (data.sampleCount === 0 && !alert.active && !alert.pendingReview && !emptyExpanded) {
    return (
      <section
        aria-label="社区实测"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs shadow-2xs dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Activity className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
          <span className="font-bold text-slate-900 dark:text-white">社区实测</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${badge.className}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} />
            {badge.label}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            近 {data.windowHours} 小时暂无用户自带密钥的实测记录，可通过「测 Key」分享脱敏样本。
          </span>
        </div>
        <button
          type="button"
          onClick={() => setEmptyExpanded(true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <span>规则与详情</span>
          <ChevronDown className="h-3 w-3" />
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label="社区实测"
      className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-300">
            <Activity className="h-4 w-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white">
                社区实测
              </h2>
              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                近 {data.windowHours}h
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${badge.className}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} />
                {badge.label}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              来自真实开发者的去敏实测聚合{updatedText ? ` · ${updatedText}` : ""}
            </p>
          </div>
        </div>

        {data.trustedUsers > 0 && <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tnum">
          <Users className="h-3.5 w-3.5 text-slate-400" />
          <span>{data.trustedUsers} 位可信开发者</span>
        </div>}
      </div>

      {/* Active Community Outage Alert Banner */}
      {alert.active && (
        <div
          role="alert"
          className="mt-3.5 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/90 px-3.5 py-3 text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
          <div className="min-w-0 text-xs">
            <div className="font-extrabold">社区实测异常预警</div>
            <p className="mt-0.5 leading-relaxed text-rose-800/95 dark:text-rose-200/90">
              {publicText(alert.reason || "") ||
                `近 2 小时 ${alert.distinctTrustedFailUsers} 位可信开发者持续报错（异常权重 ${alert.weightedFailScore}），建议切至备用渠道或先小额测 Key。`}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-rose-700/90 dark:text-rose-300/85 tnum">
              <span>独立可信报错：{alert.distinctTrustedFailUsers} 人</span>
              <span>· 异常权重：{alert.weightedFailScore}</span>
              {alert.oldestFailAgeMin != null && <span>· 持续约 {Math.round(alert.oldestFailAgeMin)} 分钟</span>}
            </div>
          </div>
        </div>
      )}

      {/* Pending Review Gentle Notice */}
      {!alert.active && alert.pendingReview && (
        <div
          role="status"
          className="mt-3.5 flex items-start gap-2.5 rounded-xl border border-amber-200/85 bg-amber-50/80 px-3.5 py-2.5 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200"
        >
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 text-xs">
            <div className="font-bold">监测到用户报错，正在复检站点</div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-amber-800/90 dark:text-amber-200/85">
              {publicText(alert.reason || "") ||
                `已收到 ${alert.distinctTrustedFailUsers} 位可信开发者报错，正在进行 30 分钟观察和站点复核，暂未判定为故障。`}
            </p>
          </div>
        </div>
      )}

      {/* High-Density 5-Metric Grid */}
      <div className="mt-3.5 grid grid-cols-2 gap-2.5 empty:hidden sm:grid-cols-5 tnum">
        {data.sampleCount > 0 && <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Cpu className="h-3 w-3 text-slate-400" />
            <span>实测样本</span>
          </div>
          <div className="mt-1 text-base font-extrabold text-slate-900 dark:text-white">
            {data.sampleCount}
            <span className="ml-0.5 text-xs font-semibold text-slate-500">条</span>
          </div>
          {data.trustedUsers > 0 && <div className="text-[10.5px] text-slate-400">{data.trustedUsers} 人贡献</div>}
        </div>}

        {data.passRatePct != null && data.passRatePct > 0 && <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <ShieldCheck className="h-3 w-3 text-slate-400" />
            <span>实测通过率</span>
          </div>
          <div className={`mt-1 text-base font-extrabold ${rateToneClass(data.passRatePct)}`}>
            {fmtPct(data.passRatePct)}
          </div>
          <div className="text-[10.5px] text-slate-400">
            {data.sampleCount > 0 ? "加权去重统计" : "等待样本"}
          </div>
        </div>}

        {data.medianTtftMs != null && data.medianTtftMs > 0 && <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Gauge className="h-3 w-3 text-slate-400" />
            <span>首字耗时中位数</span>
          </div>
          <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
            {Math.round(data.medianTtftMs)}
            <span className="ml-0.5 text-[11px] font-semibold text-slate-500">ms</span>
          </div>
          <div className="text-[10.5px] text-slate-400">{ttftSub ? `约 ${ttftSub}` : "首字响应中位"}</div>
        </div>}

        {data.toolPassRatePct != null && data.toolPassRatePct > 0 && <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Wrench className="h-3 w-3 text-slate-400" />
            <span>工具调用通过率</span>
          </div>
          <div className={`mt-1 text-base font-extrabold ${rateToneClass(data.toolPassRatePct)}`}>
            {fmtPct(data.toolPassRatePct)}
          </div>
          <div className="text-[10.5px] text-slate-400">函数调用核验</div>
        </div>}

        {data.cacheHitRatePct != null && data.cacheHitRatePct > 0 && <div className="col-span-2 rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 sm:col-span-1 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <DatabaseZap className="h-3 w-3 text-slate-400" />
            <span>缓存命中率</span>
          </div>
          <div className={`mt-1 text-base font-extrabold ${rateToneClass(data.cacheHitRatePct)}`}>
            {fmtPct(data.cacheHitRatePct)}
          </div>
          <div className="text-[10.5px] text-slate-400">提示词缓存</div>
        </div>}
      </div>

      {data.sampleCount === 0 && !alert.active && !alert.pendingReview && (
        <p className="mt-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-3 py-2 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
          近 24 小时暂无可信开发者实测样本；点击上方「现场测 Key」完成测试后可自愿回传脱敏状态指标。
        </p>
      )}

      {/* Transparent Anti-Poisoning Rule Footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{publicText(data.antiPoisoningPolicy || "7天+实名权重 · 站点巡检交叉复核 · 30分钟观察期")}</span>
        </span>
        <span className="text-[10.5px] text-slate-400">去敏回传 · 物理拒绝 Key/Token 字段</span>
      </div>
    </section>
  );
}
