import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, Image as ImageIcon, Link2, ShieldCheck, X } from "lucide-react";
import {
  copyCanvasToClipboard,
  downloadCanvasPng,
  renderSiteHealthShareCard,
  type SiteHealthSourceTag,
} from "../lib/shareCardCanvas";

export interface ShareCardStationData {
  displayName: string;
  /** Strictly masked domain or opaque token label — NEVER pass an unmasked private domain or secret. */
  safeHostLabel: string;
  /** Opaque public site token (`rp_*`). */
  siteToken: string;
  uptime30d: number | null;
  peakUptime?: number | null;
  modelCount: number | null;
  sourceTag: SiteHealthSourceTag;
  snapshotDate?: string;
}

export interface ShareCardModalProps {
  open: boolean;
  onClose: () => void;
  station: ShareCardStationData;
}

type ModalTab = "card" | "badge";
type FeedbackState = { tone: "ok" | "error"; text: string } | null;

const PUBLIC_ORIGIN = "https://agentied.work";

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function copyTextHonest(text: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (typeof navigator === "undefined" || !navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
    return { ok: false, reason: "当前浏览器不支持自动复制，请手动选中复制" };
  }
  try {
    await navigator.clipboard.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, reason: "复制失败，浏览器未授予剪贴板权限，请手动选中复制" };
  }
}

export function ShareCardModal({ open, onClose, station }: ShareCardModalProps) {
  const [tab, setTab] = useState<ModalTab>("card");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasOpaqueToken = Boolean(station.siteToken && station.siteToken.startsWith("rp_"));
  const encodedToken = hasOpaqueToken ? encodeURIComponent(station.siteToken) : "";
  const snapshotDate = station.snapshotDate || new Date().toISOString().slice(0, 10);

  const dossierPath = hasOpaqueToken ? `/s/${encodedToken}?ref=badge` : "/";
  const dossierAbsoluteUrl = hasOpaqueToken ? `${PUBLIC_ORIGIN}/s/${encodedToken}?ref=badge` : PUBLIC_ORIGIN;
  const badgePreviewSrc = hasOpaqueToken ? `/api/v1/badge/${encodedToken}.svg` : "";
  const badgeAbsoluteUrl = hasOpaqueToken ? `${PUBLIC_ORIGIN}/api/v1/badge/${encodedToken}.svg` : "";

  const safeAltLabel = useMemo(() => {
    const clean = (station.displayName || "中转雷达").replace(/[\r\n[\]]/g, " ").trim().slice(0, 24);
    return `${clean || "中转雷达"} 状态徽章`;
  }, [station.displayName]);

  const markdownSnippet = hasOpaqueToken
    ? `[![${safeAltLabel}](${badgeAbsoluteUrl})](${dossierAbsoluteUrl})`
    : "";
  const htmlSnippet = hasOpaqueToken
    ? `<a href="${dossierAbsoluteUrl}" target="_blank" rel="noopener noreferrer"><img src="${badgeAbsoluteUrl}" alt="${escapeHtmlAttr(safeAltLabel)}" /></a>`
    : "";

  // Reset feedback when switching tabs or opening modal
  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    setCopiedId(null);
  }, [open, tab]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Render blank-canvas health card live preview whenever modal is open on card tab
  useEffect(() => {
    if (!open || tab !== "card" || !canvasRef.current) return;
    renderSiteHealthShareCard(
      {
        displayName: station.displayName,
        safeHostLabel: station.safeHostLabel,
        uptime30d: station.uptime30d,
        peakUptime: station.peakUptime ?? null,
        modelCount: station.modelCount,
        sourceTag: station.sourceTag,
        snapshotDate,
        publicUrl: dossierPath,
      },
      canvasRef.current,
    );
  }, [
    open,
    tab,
    station.displayName,
    station.safeHostLabel,
    station.uptime30d,
    station.peakUptime,
    station.modelCount,
    station.sourceTag,
    snapshotDate,
    dossierPath,
  ]);

  if (!open) return null;

  const markCopied = (id: string, okText: string) => {
    setCopiedId(id);
    setFeedback({ tone: "ok", text: okText });
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 2000);
  };

  const handleCopyImage = async () => {
    if (!canvasRef.current) return;
    setFeedback(null);
    const res = await copyCanvasToClipboard(canvasRef.current);
    if (res.ok) {
      markCopied("img", "已复制 PNG 图片到剪贴板");
    } else {
      setCopiedId(null);
      setFeedback({ tone: "error", text: res.reason });
    }
  };

  const handleDownloadPng = () => {
    if (!canvasRef.current) return;
    setFeedback(null);
    const day = snapshotDate.replace(/-/g, "");
    const tokenSuffix = hasOpaqueToken ? station.siteToken.slice(0, 14) : "station";
    const ok = downloadCanvasPng(canvasRef.current, `relayprice-${tokenSuffix}-${day}.png`);
    if (ok) {
      setFeedback({ tone: "ok", text: "已开始下载 1200×630 PNG 分享卡" });
    } else {
      setFeedback({ tone: "error", text: "下载触发失败，请稍后重试" });
    }
  };

  const handleCopyText = async (id: string, text: string, okText: string) => {
    setFeedback(null);
    const res = await copyTextHonest(text);
    if (res.ok) {
      markCopied(id, okText);
    } else {
      setCopiedId(null);
      setFeedback({ tone: "error", text: res.reason });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="分享卡与站长嵌入徽章"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-slate-200/95 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold text-slate-900 dark:text-white">
              {station.displayName}
            </h2>
            <p className="truncate font-mono text-[11.5px] text-slate-500 dark:text-slate-400">
              {station.safeHostLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Clean hairline tab bar */}
        <div
          role="tablist"
          aria-label="分享方式"
          className="flex items-center gap-1 border-b border-slate-100 bg-slate-50/50 px-4 py-2 sm:px-5 dark:border-slate-800 dark:bg-slate-950/35"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "card"}
            onClick={() => setTab("card")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
              tab === "card"
                ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/90 dark:bg-slate-800 dark:text-white dark:ring-slate-700"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5 shrink-0" />
            <span>健康分享卡</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "badge"}
            onClick={() => setTab("badge")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
              tab === "badge"
                ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/90 dark:bg-slate-800 dark:text-white dark:ring-slate-700"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>站长嵌入徽章</span>
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-4 py-4 sm:px-5">
          {tab === "card" ? (
            <div className="space-y-3.5">
              <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-slate-50 dark:border-slate-800 dark:bg-slate-950">
                <canvas
                  ref={canvasRef}
                  width={1200}
                  height={630}
                  className="block h-auto w-full"
                  aria-label={`${station.displayName} 健康档案分享卡预览`}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyImage()}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                  >
                    {copiedId === "img" ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400 dark:text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span>{copiedId === "img" ? "已复制图片" : "复制图片"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadPng}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" />
                    <span>下载 PNG</span>
                  </button>
                  {hasOpaqueToken && (
                    <button
                      type="button"
                      onClick={() => void handleCopyText("link", dossierAbsoluteUrl, "已复制独立档案链接")}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                    >
                      {copiedId === "link" ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Link2 className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{copiedId === "link" ? "已复制链接" : "复制链接"}</span>
                    </button>
                  )}
                </div>
                <span className="font-mono text-[11px] text-slate-400">1200 × 630 PNG</span>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {hasOpaqueToken ? (
                <>
                  {/* Live badge preview */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
                    <div className="space-y-1">
                      <div className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                        实时状态徽章预览
                      </div>
                      <div className="inline-flex items-center rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
                        <img
                          src={badgePreviewSrc}
                          alt={safeAltLabel}
                          className="h-[22px] w-auto"
                        />
                      </div>
                    </div>
                    <a
                      href={dossierPath}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      预览独立信用页 →
                    </a>
                  </div>

                  {/* Required station-owner assurance & consent note */}
                  <p className="border-l-2 border-slate-300 pl-3 text-[12.5px] leading-relaxed text-slate-600 dark:border-slate-700 dark:text-slate-300">
                    访客通过徽章进入的是本站独立信用页，页面不推荐其他竞品站点；嵌入公开站点即视为同意公开该档案链接
                  </p>

                  {/* Markdown & HTML embed snippets */}
                  <div className="divide-y divide-slate-100 border-y border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                    {[
                      { id: "md", label: "Markdown", code: markdownSnippet, okText: "已复制 Markdown 嵌入代码" },
                      { id: "html", label: "HTML", code: htmlSnippet, okText: "已复制 HTML 嵌入代码" },
                    ].map((item) => (
                      <div key={item.id} className="space-y-1.5 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                            {item.label}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyText(item.id, item.code, item.okText)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                          >
                            {copiedId === item.id ? (
                              <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            <span>{copiedId === item.id ? "已复制" : "复制代码"}</span>
                          </button>
                        </div>
                        <pre className="overflow-x-auto rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11.5px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                          {item.code}
                        </pre>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="py-8 text-center text-[13px] text-slate-500 dark:text-slate-400">
                  当前站点暂未生成公开令牌，暂不可生成外嵌徽章。
                </div>
              )}
            </div>
          )}

          {feedback && (
            <p
              role={feedback.tone === "error" ? "alert" : "status"}
              className={`mt-3 text-[12px] font-medium ${
                feedback.tone === "error"
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-emerald-700 dark:text-emerald-400"
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
