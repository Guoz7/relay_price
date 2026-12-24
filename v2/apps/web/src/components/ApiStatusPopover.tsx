import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Gauge, Loader2, X } from "lucide-react";
import {
  copyTextHonestly,
  fetchGatewayStatus,
  GatewayApiError,
  parseGatewayTimestamp,
  probeGatewayStatus,
  type GatewayApiEndpoint,
  type GatewayStatusResponse,
} from "../lib/gatewayClient";
import { useAppStore } from "../lib/store";

type EndpointMode = "v1" | "root";

interface ApiStatusPopoverProps {
  catalogEndpoints?: GatewayApiEndpoint[];
  fallbackBaseUrl: string;
  fallbackRootUrl: string;
}

function formatUpdatedClock(raw: string | null | undefined): string | null {
  const parsed = parseGatewayTimestamp(raw);
  if (!parsed) return null;
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatSuccessPct(pct: number): string {
  if (!Number.isFinite(pct)) return "—";
  if (pct >= 99.95) return "100%";
  return `${pct.toFixed(1)}%`;
}

function formatTtftMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function rttToneClass(rttMs: number): string {
  if (rttMs < 180) return "text-emerald-600 dark:text-emerald-400";
  if (rttMs < 400) return "text-blue-600 dark:text-blue-400";
  return "text-amber-600 dark:text-amber-400";
}

export function ApiStatusPopover({
  catalogEndpoints,
  fallbackBaseUrl,
  fallbackRootUrl,
}: ApiStatusPopoverProps) {
  const qc = useQueryClient();
  const { compare } = useAppStore();
  const hasCompareBasket = compare.length > 0;

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const [open, setOpen] = useState(false);
  const [endpointMode, setEndpointMode] = useState<EndpointMode>("v1");
  const [probing, setProbing] = useState(false);
  const [measuredRttMs, setMeasuredRttMs] = useState<number | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);

  const statusQ = useQuery({
    queryKey: ["gateway", "status"],
    queryFn: fetchGatewayStatus,
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const statusData = statusQ.data;
  const overall = statusData?.overall;
  const updatedClock = formatUpdatedClock(statusData?.updatedAt);

  const endpoints = useMemo<GatewayApiEndpoint[]>(() => {
    if (statusData?.endpoints && statusData.endpoints.length > 0) {
      return statusData.endpoints;
    }
    if (catalogEndpoints && catalogEndpoints.length > 0) {
      return catalogEndpoints;
    }
    const cleanBase = fallbackBaseUrl.replace(/\/+$/, "");
    const cleanRoot = fallbackRootUrl.replace(/\/+$/, "");
    return [
      {
        id: "primary",
        label: "主线路",
        baseUrl: cleanBase,
        rootUrl: cleanRoot,
        recommended: true,
      },
    ];
  }, [statusData?.endpoints, catalogEndpoints, fallbackBaseUrl, fallbackRootUrl]);

  const metrics = useMemo(() => {
    const items: Array<{ label: string; value: string; tone?: string }> = [];
    if (
      statusData?.successRate24hPct != null &&
      Number.isFinite(statusData.successRate24hPct) &&
      statusData.successRate24hPct >= 0
    ) {
      items.push({
        label: "24h 成功率",
        value: formatSuccessPct(statusData.successRate24hPct),
        tone:
          statusData.successRate24hPct >= 99
            ? "text-emerald-600 dark:text-emerald-400"
            : statusData.successRate24hPct >= 90
              ? "text-amber-600 dark:text-amber-400"
              : "text-rose-600 dark:text-rose-400",
      });
    }
    if (
      statusData?.avgTtftMs24h != null &&
      Number.isFinite(statusData.avgTtftMs24h) &&
      statusData.avgTtftMs24h > 0
    ) {
      items.push({
        label: "24h 平均首字",
        value: formatTtftMs(statusData.avgTtftMs24h),
      });
    }
    if (statusData?.activeModelCount && statusData.activeModelCount > 0) {
      items.push({
        label: "在售模型",
        value: `${statusData.activeModelCount} 款`,
      });
    }
    return items;
  }, [statusData]);

  const handleSpeedTest = async () => {
    if (probing) return;
    setProbing(true);
    setProbeError(null);
    try {
      const result = await probeGatewayStatus();
      if (!mountedRef.current) return;
      setMeasuredRttMs(result.rttMs);
      qc.setQueryData<GatewayStatusResponse>(["gateway", "status"], result.status);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof GatewayApiError
          ? err.message
          : "测速失败，请检查网络后重试";
      setProbeError(msg);
    } finally {
      if (mountedRef.current) {
        setProbing(false);
      }
    }
  };

  const handleCopyEndpoint = async (id: string, value: string) => {
    window.clearTimeout(copyTimerRef.current);
    setCopyFailedId(null);
    const ok = await copyTextHonestly(value);
    if (!mountedRef.current) return;
    if (ok) {
      setCopiedId(id);
    } else {
      setCopiedId(null);
      setCopyFailedId(id);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setCopiedId(null);
        setCopyFailedId(null);
      }
    }, 2200);
  };

  const dotColor =
    overall === "degraded"
      ? "bg-amber-500"
      : overall === "healthy"
        ? "bg-emerald-500"
        : "bg-slate-400";

  const pillLabel =
    overall === "degraded"
      ? "部分波动"
      : overall === "healthy"
        ? "API 正常"
        : statusQ.isError
          ? "状态待检测"
          : "服务状态";

  const panelTitle =
    overall === "degraded"
      ? "接口部分波动"
      : overall === "healthy"
        ? "API 服务正常"
        : statusQ.isError
          ? "暂未获取到实时状态"
          : "正在读取服务状态…";

  return (
    <div
      ref={rootRef}
      className={`rp-no-print fixed right-3 z-30 pb-safe sm:right-5 sm:bottom-5 sm:pb-0 ${
        hasCompareBasket ? "bottom-[4.5rem]" : "bottom-3"
      }`}
    >
      {/* Anchored Popover Panel */}
      {open && (
        <div
          role="dialog"
          aria-label="API 运行状态与线路测速"
          className="mb-2 w-[calc(100vw-1.5rem)] max-w-[336px] overflow-hidden rounded-xl border border-slate-200/95 bg-white shadow-lg dark:border-slate-700/90 dark:bg-slate-900"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
              <span className="truncate text-[12.5px] font-semibold text-slate-900 dark:text-white">
                {panelTitle}
              </span>
              {updatedClock && (
                <span className="shrink-0 font-mono text-[10.5px] text-slate-400 tnum dark:text-slate-500">
                  {updatedClock} 更新
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              aria-label="关闭状态面板"
              className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 24h Metrics Strip (hidden entirely if all metrics are null/0) */}
          {metrics.length > 0 && (
            <div
              className="grid divide-x divide-slate-100 border-b border-slate-100 text-center tnum dark:divide-slate-800 dark:border-slate-800"
              style={{ gridTemplateColumns: `repeat(${metrics.length}, minmax(0, 1fr))` }}
            >
              {metrics.map((m) => (
                <div key={m.label} className="px-2.5 py-2">
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">{m.label}</div>
                  <div
                    className={`mt-0.5 font-mono text-[13px] font-semibold ${
                      m.tone ?? "text-slate-900 dark:text-slate-100"
                    }`}
                  >
                    {m.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* In-Browser Live Speed Test */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 py-2.5 text-[12px] dark:border-slate-800 dark:bg-slate-950/40">
            <div className="min-w-0 tnum">
              {probeError ? (
                <span className="text-rose-600 dark:text-rose-400">{probeError}</span>
              ) : measuredRttMs != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  本机往返延迟{" "}
                  <span className={`font-mono font-semibold ${rttToneClass(measuredRttMs)}`}>
                    {measuredRttMs}ms
                  </span>
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  测当前浏览器到接口延迟
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleSpeedTest()}
              disabled={probing}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {probing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Gauge className="h-3 w-3" />
              )}
              <span>{probing ? "测速中…" : "立即测速"}</span>
            </button>
          </div>

          {/* API Endpoints with /v1 vs Root toggle */}
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2 dark:border-slate-800">
              <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                接入地址
              </span>
              <div
                role="tablist"
                aria-label="接口地址格式"
                className="inline-flex rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800"
              >
                {(
                  [
                    { id: "v1", label: "含 /v1" },
                    { id: "root", label: "根地址" },
                  ] as const
                ).map((opt) => {
                  const active = endpointMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setEndpointMode(opt.id)}
                      className={`rounded px-2 py-0.5 font-medium transition-colors ${
                        active
                          ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {endpoints.map((ep) => {
                const urlValue = endpointMode === "v1" ? ep.baseUrl : ep.rootUrl;
                const copyKey = `${ep.id}:${endpointMode}`;
                const copied = copiedId === copyKey;
                const failed = copyFailedId === copyKey;
                return (
                  <li
                    key={ep.id}
                    className="flex items-center justify-between gap-2 px-3.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        <span className="truncate">{ep.label}</span>
                        {ep.recommended && endpoints.length > 1 && (
                          <span className="shrink-0 rounded bg-emerald-50 px-1 py-[1px] text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            推荐
                          </span>
                        )}
                      </div>
                      <div
                        className="mt-0.5 truncate font-mono text-[11.5px] text-slate-800 dark:text-slate-100"
                        title={urlValue}
                      >
                        {urlValue}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyEndpoint(copyKey, urlValue)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copied ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span
                        className={
                          failed
                            ? "text-rose-600 dark:text-rose-400"
                            : copied
                              ? "text-emerald-600 dark:text-emerald-400"
                              : undefined
                        }
                      >
                        {copied ? "已复制" : failed ? "复制失败" : "复制"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      {/* Compact Floating Status Pill (Static dot — no infinite blink) */}
      <div className="flex justify-end">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="inline-flex h-9 items-center gap-2 rounded-full border border-slate-200/95 bg-white/95 px-3 text-[12px] font-medium text-slate-800 shadow-md backdrop-blur-xs transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700/90 dark:bg-slate-900/95 dark:text-slate-100 dark:hover:border-blue-500/60 dark:hover:text-blue-300 tnum"
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
          <span className="whitespace-nowrap">{pillLabel}</span>
          {measuredRttMs != null && (
            <>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className={`font-mono text-[11.5px] font-semibold ${rttToneClass(measuredRttMs)}`}>
                {measuredRttMs}ms
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
