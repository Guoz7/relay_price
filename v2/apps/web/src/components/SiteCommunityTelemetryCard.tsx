import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Clock,
  Cpu,
  DatabaseZap,
  Gauge,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { fmtSecZh, formatRelativeTime } from "@relay/shared";
import { ApiError, fetchSiteTelemetry, type SiteTelemetryResponse } from "../lib/api";

export interface SiteCommunityTelemetryCardProps {
  domainParam: string;
}

function l0StatusBadge(status: string): { label: string; className: string; dotClass: string } {
  switch (status) {
    case "healthy":
      return {
        label: "L0 探活正常",
        className: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
        dotClass: "bg-emerald-500",
      };
    case "degraded":
      return {
        label: "L0 波动降级",
        className: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
        dotClass: "bg-amber-500",
      };
    case "flagged":
    case "down":
      return {
        label: "L0 异常预警",
        className: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
        dotClass: "bg-rose-500",
      };
    default:
      return {
        label: "L0 待巡检",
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

export function SiteCommunityTelemetryCard({ domainParam }: SiteCommunityTelemetryCardProps) {
  const cleanParam = (domainParam || "").trim();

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
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-400">
          <Activity className="h-4 w-4 animate-pulse text-blue-500" />
          <span>正在加载近 24 小时社区实测遥测…</span>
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
      <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-slate-400" />
            社区实测遥测暂时无法加载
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

  return (
    <section
      aria-label="社区实测遥测"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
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
                社区实测遥测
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

        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tnum">
          <Users className="h-3.5 w-3.5 text-slate-400" />
          <span>{data.trustedUsers} 位可信开发者</span>
        </div>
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
              {alert.reason ||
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
            <div className="font-bold">监测到用户报错，L0 探针复检中</div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-amber-800/90 dark:text-amber-200/85">
              {alert.reason ||
                `已收到 ${alert.distinctTrustedFailUsers} 位可信开发者报错，正在等待 30 分钟防误杀观察期与 L0 交叉复核，暂未公开标红。`}
            </p>
          </div>
        </div>
      )}

      {/* High-Density 5-Metric Grid */}
      <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-5 tnum">
        <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Cpu className="h-3 w-3 text-slate-400" />
            <span>实测样本</span>
          </div>
          <div className="mt-1 text-base font-extrabold text-slate-900 dark:text-white">
            {data.sampleCount}
            <span className="ml-0.5 text-xs font-semibold text-slate-500">条</span>
          </div>
          <div className="text-[10.5px] text-slate-400">{data.trustedUsers} 人贡献</div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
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
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Gauge className="h-3 w-3 text-slate-400" />
            <span>中位 TTFT</span>
          </div>
          <div className="mt-1 text-base font-extrabold text-slate-900 dark:text-white">
            {data.medianTtftMs != null ? (
              <>
                {Math.round(data.medianTtftMs)}
                <span className="ml-0.5 text-[11px] font-semibold text-slate-500">ms</span>
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="text-[10.5px] text-slate-400">{ttftSub ? `约 ${ttftSub}` : "首字响应中位"}</div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Wrench className="h-3 w-3 text-slate-400" />
            <span>Tool Call 通过</span>
          </div>
          <div className={`mt-1 text-base font-extrabold ${rateToneClass(data.toolPassRatePct)}`}>
            {fmtPct(data.toolPassRatePct)}
          </div>
          <div className="text-[10.5px] text-slate-400">函数调用核验</div>
        </div>

        <div className="col-span-2 rounded-xl border border-slate-100 bg-slate-50/75 px-3 py-2.5 sm:col-span-1 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <DatabaseZap className="h-3 w-3 text-slate-400" />
            <span>缓存命中率</span>
          </div>
          <div className={`mt-1 text-base font-extrabold ${rateToneClass(data.cacheHitRatePct)}`}>
            {fmtPct(data.cacheHitRatePct)}
          </div>
          <div className="text-[10.5px] text-slate-400">Prompt Cache</div>
        </div>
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
          <span>{data.antiPoisoningPolicy || "7天+实名权重 · L0交叉复核 · 30分钟防误杀延迟"}</span>
        </span>
        <span className="text-[10.5px] text-slate-400">去敏回传 · 物理拒绝 Key/Token 字段</span>
      </div>
    </section>
  );
}
