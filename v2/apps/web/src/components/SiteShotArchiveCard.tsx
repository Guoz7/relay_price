import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Calendar,
  Camera,
  Crown,
  Info,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  ZoomIn,
} from "lucide-react";
import { MEMBERSHIP_PLAN } from "@relay/shared";
import { ApiError, fetchSiteShots, type SiteShotItem } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export interface SiteShotArchiveCardProps {
  domainParam: string;
  stationName?: string;
}

const DEFAULT_COVERAGE_DISCLAIMER =
  "未登录公开页实拍：全站约 35%–42% 站点可展示公开价格页，其余站点因登录墙或人机盾仅显示入口页，快照作为会员存档权益，仅供比较参考。";

const KIND_LABELS: Record<SiteShotItem["kind"], string> = {
  pricing: "公开价格页实拍",
  home: "公开入口页实拍",
  status: "状态监控页实拍",
  console: "控制台实拍",
  archive: "历史归档实拍",
};

const SOURCE_LABELS: Record<NonNullable<SiteShotItem["source"]>, string> = {
  r2: "私有 R2 存档",
  kv: "管理员实时实拍",
  assets: "定时巡检实拍",
};

function fmtShotDate(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toISOString().slice(0, 10);
}

function fmtSizeKb(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function SiteShotArchiveCard({ domainParam, stationName }: SiteShotArchiveCardProps) {
  const { authToken } = useAppStore();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [imgErrorUrl, setImgErrorUrl] = useState<string | null>(null);

  const shotsQ = useQuery({
    queryKey: ["site-shots", domainParam, Boolean(authToken)],
    queryFn: () => fetchSiteShots(domainParam),
    enabled: Boolean(domainParam && authToken),
    staleTime: 5 * 60_000,
    retry: (failureCount, err) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
        return false;
      }
      return failureCount < 1;
    },
  });

  const shots = shotsQ.data?.shots ?? [];
  const activeShot = shots.find((s) => s.id === selectedId) ?? shots[0] ?? null;

  useEffect(() => {
    setSelectedId(null);
    setZoomOpen(false);
    setImgErrorUrl(null);
  }, [domainParam]);

  useEffect(() => {
    setImgErrorUrl(null);
  }, [activeShot?.signedUrl]);

  useEffect(() => {
    if (!zoomOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setZoomOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomOpen]);

  if (!domainParam) return null;

  if (!authToken) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <Camera className="h-3.5 w-3.5 text-slate-400" />
          网页实拍快照存档：登录后可查看快照覆盖状态，{MEMBERSHIP_PLAN.price} 会员可查看历史实拍存档
        </span>
        <button
          type="button"
          onClick={() => appStore.openAuthGate("登录后查看站点网页实拍快照存档", "login")}
          className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
        >
          登录查看
        </button>
      </div>
    );
  }

  if (shotsQ.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs text-slate-400 dark:border-slate-800 dark:bg-slate-900">
        <Camera className="h-3.5 w-3.5 shrink-0 animate-pulse text-slate-400" />
        <span>正在检查网页实拍快照存档…</span>
      </div>
    );
  }

  if (shotsQ.isError) {
    const err = shotsQ.error;
    if (err instanceof ApiError && err.status === 403) {
      return null;
    }
    if (err instanceof ApiError && err.status === 401) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <Camera className="h-3.5 w-3.5 text-slate-400" />
            网页实拍快照存档：登录后可查看快照覆盖状态与历史存档
          </span>
          <button
            type="button"
            onClick={() => appStore.openAuthGate("登录后查看站点网页实拍快照存档", "login")}
            className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
          >
            登录查看
          </button>
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <Camera className="h-3.5 w-3.5 text-slate-400" />
          网页实拍快照暂未加载成功
        </span>
        <button
          type="button"
          onClick={() => void shotsQ.refetch()}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        >
          <RefreshCw className="h-3 w-3" />
          重试
        </button>
      </div>
    );
  }

  const data = shotsQ.data;
  if (!data || data.totalAvailable === 0 || shots.length === 0) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/75 px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400"
        title={data?.coverageDisclaimer || DEFAULT_COVERAGE_DISCLAIMER}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Camera className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate">
            该站暂未收录公开网页快照（每日定时对 Top 活跃站与重点监控站采集）
          </span>
        </div>
        <span className="shrink-0 rounded-full bg-slate-200/70 px-2 py-0.5 text-[10.5px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          会员存档
        </span>
      </div>
    );
  }

  const coverageText = data.coverageDisclaimer || DEFAULT_COVERAGE_DISCLAIMER;
  const isProUnlocked = data.isSubscriber && Boolean(activeShot?.signedUrl);
  const currentImgFailed = Boolean(activeShot?.signedUrl && imgErrorUrl === activeShot.signedUrl);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
            <Camera className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                网页实拍快照存档（会员权益）
              </h3>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                共 {data.totalAvailable} 份存档
              </span>
              {activeShot?.source && SOURCE_LABELS[activeShot.source] && (
                <span className="rounded-full border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                  {SOURCE_LABELS[activeShot.source]}
                </span>
              )}
              {data.isSubscriber ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  会员已解锁
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                  <Lock className="h-3 w-3" />
                  会员可查看
                </span>
              )}
            </div>
            {stationName && (
              <p className="mt-0.5 truncate text-[11.5px] text-slate-500 dark:text-slate-400">
                {stationName} · 私有加密短链代理（不直出原始存储地址）
              </p>
            )}
          </div>
        </div>

        {isProUnlocked && activeShot && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void shotsQ.refetch()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              title="刷新 15 分钟短时签名直链"
            >
              <RefreshCw className={`h-3 w-3 ${shotsQ.isFetching ? "animate-spin" : ""}`} />
              刷新链接
            </button>
            <button
              type="button"
              onClick={() => setZoomOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <ZoomIn className="h-3 w-3" />
              放大预览
            </button>
          </div>
        )}
      </div>

      {/* Honest Coverage Disclaimer */}
      <div className="mt-3 flex items-start gap-2 rounded-xl border border-slate-200/75 bg-slate-50/85 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-500" />
        <span>{coverageText}</span>
      </div>

      {/* Free User Blurred Locked Preview + CTA */}
      {!data.isSubscriber && activeShot && (
        <div className="mt-3.5 overflow-hidden rounded-xl border border-amber-200/80 bg-slate-50 dark:border-amber-900/50 dark:bg-slate-950/70">
          <div className="relative h-56 w-full overflow-hidden">
            {/* Pure CSS/SVG placeholder backdrop under heavy blur — zero raw R2 keys or URLs */}
            <div
              aria-hidden="true"
              className="absolute inset-0 scale-105 bg-gradient-to-br from-slate-200 via-blue-50 to-slate-300 p-6 blur-md dark:from-slate-800 dark:via-slate-900 dark:to-slate-950"
            >
              <div className="mx-auto max-w-lg space-y-3 rounded-xl border border-white/60 bg-white/75 p-4 dark:border-slate-700/60 dark:bg-slate-800/75">
                <div className="flex items-center justify-between">
                  <div className="h-3.5 w-32 rounded bg-slate-300 dark:bg-slate-600" />
                  <div className="h-3.5 w-16 rounded bg-blue-200 dark:bg-blue-800" />
                </div>
                <div className="space-y-2 pt-2">
                  <div className="h-3 w-full rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="h-3 w-5/6 rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="h-3 w-4/6 rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="h-3 w-3/4 rounded bg-slate-200 dark:bg-slate-700" />
                </div>
              </div>
            </div>

            <div className="relative z-10 flex h-full flex-col items-center justify-center bg-slate-950/45 px-4 text-center backdrop-blur-[2px]">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 text-white ring-1 ring-white/25">
                <Lock className="h-5 w-5" />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-white/90">
                <span className="rounded-full bg-white/15 px-2 py-0.5 font-semibold">
                  已归档 {data.lockedCount || data.totalAvailable} 张实拍快照
                </span>
                <span className="rounded-full bg-white/15 px-2 py-0.5">
                  最近拍摄 {fmtShotDate(activeShot.capturedAt)}
                </span>
                <span className="rounded-full bg-white/15 px-2 py-0.5">
                  {activeShot.loginWallDetected
                    ? "公开入口页（该站价格页需登录）"
                    : KIND_LABELS[activeShot.kind]}
                </span>
              </div>
              <p className="mt-2 max-w-md text-[12px] text-white/85">
                快照为会员存档权益，采用 15 分钟私有签名代理保护
              </p>
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("subscription", "site_shot_archive")}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-blue-500"
              >
                <Crown className="h-3.5 w-3.5" />
                开通会员（{MEMBERSHIP_PLAN.price}）查看最新实拍存档
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Member Signed Preview + Multi-day Switcher + Honest Login Wall Notice + Watermark */}
      {data.isSubscriber && activeShot && (
        <div className="mt-3.5 space-y-3">
          {/* Multi-day / Multi-shot Switcher */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-slate-500 dark:text-slate-400">
              <Calendar className="h-3.5 w-3.5" />
              快照期次：
            </span>
            {shots.map((shot) => {
              const selected = shot.id === activeShot.id;
              const sizeLabel = fmtSizeKb(shot.sizeBytes);
              return (
                <button
                  key={shot.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedId(shot.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition ${
                    selected
                      ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <span className="tnum">{fmtShotDate(shot.capturedAt)}</span>
                  <span className="opacity-75">· {KIND_LABELS[shot.kind]}</span>
                  {sizeLabel && <span className="text-[10.5px] opacity-65 tnum">({sizeLabel})</span>}
                </button>
              );
            })}
          </div>

          {/* Honest Login-Wall Warning */}
          {activeShot.loginWallDetected && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200/85 bg-amber-50/85 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>该站价格页需登录后查看，此图为公开入口页实拍</span>
            </div>
          )}

          {/* Signed Screenshot Image Box */}
          {activeShot.signedUrl && !currentImgFailed ? (
            <div className="group relative overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="block w-full cursor-zoom-in text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                title="点击放大预览实拍快照"
              >
                <img
                  src={activeShot.signedUrl}
                  alt={`${stationName || data.domain} 网页实拍快照 (${fmtShotDate(activeShot.capturedAt)})`}
                  loading="lazy"
                  draggable={false}
                  onContextMenu={(e) => e.preventDefault()}
                  onError={() => setImgErrorUrl(activeShot.signedUrl)}
                  className="max-h-[420px] w-full object-contain bg-white dark:bg-slate-950"
                />
              </button>

              {/* Translucent Anti-Scraping & Disclaimer Watermark Overlay (Bottom-Left + Bottom-Right) */}
              <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap items-center justify-between gap-2 select-none">
                <span className="rounded-md bg-slate-950/70 px-2.5 py-1 text-[11px] font-medium text-white/95 backdrop-blur-xs">
                  {activeShot.watermarkLabel}
                </span>
                <span className="rounded-md bg-slate-950/55 px-2 py-1 text-[10.5px] font-medium text-white/85 backdrop-blur-xs">
                  15 分钟私有短链 · 禁止爬虫抓取
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950/50 dark:text-slate-400">
              <span>
                {currentImgFailed
                  ? "快照签名链接已过期或文件暂不可用，请刷新获取新的 15 分钟短链"
                  : "当前条目未包含可读取的图片流"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setImgErrorUrl(null);
                  void shotsQ.refetch();
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新签名快照
              </button>
            </div>
          )}
        </div>
      )}

      {/* Lightbox Zoom Preview Modal */}
      {zoomOpen && activeShot?.signedUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="网页实拍快照放大预览"
          onClick={() => setZoomOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[92vh] w-full max-w-5xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs text-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-white">
                  {stationName || data.domain} · {KIND_LABELS[activeShot.kind]}
                </span>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 tnum">
                  拍摄于 {fmtShotDate(activeShot.capturedAt)}
                </span>
                {activeShot.source && SOURCE_LABELS[activeShot.source] && (
                  <span className="rounded bg-slate-800/90 px-2 py-0.5 text-[10.5px] font-medium text-slate-300">
                    {SOURCE_LABELS[activeShot.source]}
                  </span>
                )}
                {activeShot.loginWallDetected && (
                  <span className="rounded bg-amber-950/80 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                    该站价格页需登录后查看，此图为公开入口页实拍
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                aria-label="关闭快照放大预览"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="relative max-h-[82vh] overflow-auto bg-slate-950 p-3">
              <img
                src={activeShot.signedUrl}
                alt={`${stationName || data.domain} 放大预览`}
                draggable={false}
                onContextMenu={(e) => e.preventDefault()}
                className="mx-auto max-h-[78vh] w-auto rounded-lg object-contain"
              />
              <div className="pointer-events-none sticky bottom-2 mt-2 flex flex-wrap items-center justify-between gap-2 select-none">
                <span className="rounded-md bg-slate-950/80 px-2.5 py-1 text-[11.5px] font-medium text-white/95">
                  {activeShot.watermarkLabel}
                </span>
                <span className="rounded-md bg-slate-950/70 px-2 py-1 text-[11px] text-white/80">
                  RelayPrice 会员存档权益 · 仅供比较参考
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
