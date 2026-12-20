import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Download,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UploadCloud,
  X,
} from "lucide-react";
import {
  ApiError,
  type AdminShotUploadResponse,
  type SiteShotKind,
  uploadAdminShot,
} from "../lib/api";

export type CaptureCategory = "pricing" | "console" | "speed" | "issue" | "other";

const ADMIN_SECRET_SESSION_KEY = "rp_admin_secret";
const PRO_SHOT_TARGET_MAX_BYTES = 430 * 1024; // 430 KB (comfortably under 450 KB / 460,800 B server cap)
const PRO_SHOT_HARD_MAX_BYTES = 450 * 1024; // 460,800 bytes hard server cap

const CATEGORY_TO_SHOT_KIND: Record<CaptureCategory, SiteShotKind> = {
  pricing: "pricing",
  console: "console",
  speed: "status",
  issue: "archive",
  other: "home",
};

const SHOT_KIND_OPTIONS: Array<{ id: SiteShotKind; label: string }> = [
  { id: "pricing", label: "价格页 · pricing" },
  { id: "console", label: "控制台 · console" },
  { id: "status", label: "状态页 · status" },
  { id: "home", label: "入口页 · home" },
  { id: "archive", label: "归档 · archive" },
];

function readStoredAdminSecret(): string {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(ADMIN_SECRET_SESSION_KEY) || "" : "";
  } catch {
    return "";
  }
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1);
  let padding = 0;
  if (b64.endsWith("==")) padding = 2;
  else if (b64.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function formatAdminUploadError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403 || err.code === "unauthorized") {
      return "管理员口令校验失败或无权限（403），请核对口令后重试";
    }
    if (err.status === 413 || err.code === "image_too_large") {
      return "截图体积超过 450 KB 上限（413），请裁剪画面或降低分辨率后重试";
    }
    if (err.status === 415 || err.code === "unsupported_format") {
      return "图片格式校验未通过（415），仅支持真实 WebP / PNG / JPEG 图像";
    }
    if (err.status === 429 || err.code === "daily_write_quota_exceeded") {
      return "今日快照库写入配额已达上限（429），请明日再试或启用 R2 存储";
    }
    if (err.status === 503 || err.code === "admin_secret_not_configured") {
      return "服务端尚未配置管理员口令（503），请联系维护者设置 ADMIN_SECRET";
    }
    if (err.status === 400) {
      if (err.code === "unknown_domain") {
        return "当前站点域名尚未收录到主库（400），请先同步站点档案后再上传快照";
      }
      if (err.code === "invalid_kind") {
        return "快照页面类型无效（400），请重新选择类型后重试";
      }
      if (err.code === "must_confirm_redaction") {
        return "服务端要求必须完成脱敏核验确认（400）";
      }
      return `上传参数校验未通过（400）：${err.message}`;
    }
    return `上传失败（HTTP ${err.status}）：${err.message}`;
  }
  return "上传失败，请检查网络连接或稍后重试";
}

interface MaskRect {
  id: string;
  label: string;
  /** Normalized 0..1 coordinates so masks scale cleanly to any screenshot resolution */
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_WALLET_MASKS: MaskRect[] = [
  { id: "wallet-top-right", label: "右上角钱包/账户区", x: 0.68, y: 0.0, w: 0.32, h: 0.14 },
  { id: "wallet-left-nav", label: "左侧余额/充值栏", x: 0.0, y: 0.34, w: 0.17, h: 0.34 },
];

const CATEGORIES: Array<{ id: CaptureCategory; label: string }> = [
  { id: "pricing", label: "价目 / 分组页" },
  { id: "console", label: "控制台首页" },
  { id: "speed", label: "测速 / 日志" },
  { id: "issue", label: "报错 / 异常" },
  { id: "other", label: "其他资料" },
];

interface CaptureRedactorModalProps {
  domain: string;
  name: string;
  onClose: () => void;
  onComplete: (res: { dataUrl: string; category: CaptureCategory; shareToD1: boolean }) => void;
}

export function CaptureRedactorModal({ domain, name, onClose, onComplete }: CaptureRedactorModalProps) {
  const queryClient = useQueryClient();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const backdropStart = useRef(false);
  const imageVersion = useRef(0);

  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [masks, setMasks] = useState<MaskRect[]>(DEFAULT_WALLET_MASKS);
  const [category, setCategory] = useState<CaptureCategory>("pricing");
  const [walletChecked, setWalletChecked] = useState(false);
  const [apiKeyChecked, setApiKeyChecked] = useState(false);
  const [billingChecked, setBillingChecked] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragNow, setDragNow] = useState<{ x: number; y: number } | null>(null);

  // Admin direct upload to Pro snapshot archive
  const [adminSecret, setAdminSecret] = useState<string>(() => readStoredAdminSecret());
  const [adminPanelOpen, setAdminPanelOpen] = useState<boolean>(() => readStoredAdminSecret().trim().length > 0);
  const [kindOverride, setKindOverride] = useState<SiteShotKind | null>(null);
  const [uploadingPro, setUploadingPro] = useState(false);
  const [proSuccess, setProSuccess] = useState<AdminShotUploadResponse | null>(null);
  const [proError, setProError] = useState<string | null>(null);

  const effectiveShotKind: SiteShotKind = kindOverride ?? CATEGORY_TO_SHOT_KIND[category];
  const redactionGatePassed = masks.length > 0 && walletChecked && apiKeyChecked;
  const canUploadPro = Boolean(
    imgSrc && redactionGatePassed && adminSecret.trim().length > 0 && !uploadingPro,
  );

  const drawPreview = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const maxW = 920;
    const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
    const cw = Math.max(1, Math.round(img.naturalWidth * scale));
    const ch = Math.max(1, Math.round(img.naturalHeight * scale));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);

    // Draw opaque privacy masks
    for (const m of masks) {
      const rx = Math.round(m.x * cw);
      const ry = Math.round(m.y * ch);
      const rw = Math.round(m.w * cw);
      const rh = Math.round(m.h * ch);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2;
      ctx.strokeRect(rx + 1, ry + 1, Math.max(0, rw - 2), Math.max(0, rh - 2));
      ctx.fillStyle = "#fde68a";
      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (rw > 64 && rh > 20) {
        ctx.fillText("已遮挡敏感区", rx + rw / 2, ry + rh / 2);
      }
    }

    // Active drag preview rectangle
    if (dragStart && dragNow) {
      const x0 = Math.min(dragStart.x, dragNow.x) * cw;
      const y0 = Math.min(dragStart.y, dragNow.y) * ch;
      const w0 = Math.abs(dragNow.x - dragStart.x) * cw;
      const h0 = Math.abs(dragNow.y - dragStart.y) * ch;
      ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
      ctx.fillRect(x0, y0, w0, h0);
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x0, y0, w0, h0);
      ctx.setLineDash([]);
    }
  }, [masks, dragStart, dragNow]);

  useEffect(() => {
    drawPreview();
  }, [drawPreview, imgSrc]);

  const loadImageUrl = useCallback(
    (url: string, version: number) => {
      if (version !== imageVersion.current) return;
      setErr(null);
      setProSuccess(null);
      setProError(null);
      const img = new Image();
      img.onload = () => {
        if (version !== imageVersion.current) return;
        imgRef.current = img;
        setImgSrc(url);
        setMasks(DEFAULT_WALLET_MASKS);
        setDragStart(null);
        setDragNow(null);
        setWalletChecked(false);
        setApiKeyChecked(false);
        setBillingChecked(false);
      };
      img.onerror = () => {
        if (version === imageVersion.current) setErr("图片读取失败，请重试或改用粘贴截图");
      };
      img.src = url;
    },
    [],
  );

  const loadFile = useCallback((file: File) => {
    const version = ++imageVersion.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") loadImageUrl(reader.result, version);
    };
    reader.readAsDataURL(file);
  }, [loadImageUrl]);

  // Support instant Ctrl+V clipboard paste (Snipaste / Win+Shift+S / WeChat)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith("image/")) {
          const blob = it.getAsFile();
          if (blob) {
            e.preventDefault();
            loadFile(blob);
            return;
          }
        }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
    };
  }, [loadFile, onClose]);

  const handleScreenCapture = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setErr("当前浏览器不支持一键屏幕截取，请直接按 Ctrl+V 粘贴截图或上传图片");
      return;
    }
    const version = ++imageVersion.current;
    setCapturing(true);
    setErr(null);
    let stream: MediaStream | null = null;
    try {
      const opts: DisplayMediaStreamOptions & { preferCurrentTab?: boolean } = {
        video: { width: { ideal: 1600 }, height: { ideal: 1000 } },
        audio: false,
        preferCurrentTab: true,
      };
      stream = await navigator.mediaDevices.getDisplayMedia(opts);
      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      await new Promise((r) => setTimeout(r, 120));
      const c = document.createElement("canvas");
      c.width = video.videoWidth || 1280;
      c.height = video.videoHeight || 800;
      const ctx = c.getContext("2d");
      ctx?.drawImage(video, 0, 0, c.width, c.height);
      const snap = c.toDataURL("image/png");
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      loadImageUrl(snap, version);
    } catch (e: unknown) {
      stream?.getTracks().forEach((t) => t.stop());
      const msg = e instanceof Error ? e.message : "";
      if (!msg.toLowerCase().includes("cancel") && !msg.toLowerCase().includes("denied")) {
        setErr("截取未完成，也可以直接按 Ctrl+V 粘贴任意截图");
      }
    } finally {
      setCapturing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    e.currentTarget.value = "";
    loadFile(f);
  };

  const getNormPt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getNormPt(e);
    setDragStart(pt);
    setDragNow(pt);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragStart) return;
    setDragNow(getNormPt(e));
  };

  const handleMouseUp = () => {
    if (dragStart && dragNow) {
      const x = Math.min(dragStart.x, dragNow.x);
      const y = Math.min(dragStart.y, dragNow.y);
      const w = Math.abs(dragNow.x - dragStart.x);
      const h = Math.abs(dragNow.y - dragStart.y);
      if (w > 0.02 && h > 0.02) {
        setMasks((prev) => [
          ...prev,
          { id: `custom-${Date.now()}`, label: `自定义遮罩 #${prev.length + 1}`, x, y, w, h },
        ]);
        setProSuccess(null);
        setProError(null);
      }
    }
    setDragStart(null);
    setDragNow(null);
  };

  const buildRedactedCanvas = (maxW: number): HTMLCanvasElement | null => {
    const img = imgRef.current;
    if (!img || masks.length === 0) return null;
    const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
    const cw = Math.max(1, Math.round(img.naturalWidth * scale));
    const ch = Math.max(1, Math.round(img.naturalHeight * scale));
    const off = document.createElement("canvas");
    off.width = cw;
    off.height = ch;
    const ctx = off.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, cw, ch);

    for (const m of masks) {
      const rx = Math.round(m.x * cw);
      const ry = Math.round(m.y * ch);
      const rw = Math.round(m.w * cw);
      const rh = Math.round(m.h * ch);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "bold 13px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (rw > 72 && rh > 22) {
        ctx.fillText("已遮挡钱包/隐私区", rx + rw / 2, ry + rh / 2);
      }
    }
    return off;
  };

  /** Permanently bake solid redaction masks onto a compressed WebP canvas (<= 220 KB) */
  const exportRedactedWebp = (): string | null => {
    const off = buildRedactedCanvas(1120);
    if (!off) return null;

    // Try WebP first, step down quality if needed to stay safely <= 220 KB
    for (const q of [0.76, 0.62, 0.48]) {
      const out = off.toDataURL("image/webp", q);
      if (out.startsWith("data:image/webp") && out.length <= 230_000) return out;
    }
    return off.toDataURL("image/jpeg", 0.68);
  };

  /**
   * Permanently bake solid redaction masks onto a Pro archive image.
   * Steps WebP quality 0.82 -> 0.7 -> 0.55 -> 0.4 to stay comfortably <= 430 KB decoded
   * (under the 450 KB / 460,800 B server hard cap), falling back to JPEG when WebP export is unsupported.
   */
  const exportProShotImage = (): { dataUrl: string; bytes: number; mime: "image/webp" | "image/jpeg" } | null => {
    const qualitySteps = [0.82, 0.7, 0.55, 0.4];
    const widthSteps = [1440, 1120, 880];
    let best: { dataUrl: string; bytes: number; mime: "image/webp" | "image/jpeg" } | null = null;
    let webpSupported: boolean | null = null;

    for (const maxW of widthSteps) {
      const off = buildRedactedCanvas(maxW);
      if (!off) return null;

      if (webpSupported !== false) {
        for (const q of qualitySteps) {
          const out = off.toDataURL("image/webp", q);
          if (!out.startsWith("data:image/webp;")) {
            webpSupported = false;
            break;
          }
          webpSupported = true;
          const bytes = estimateDataUrlBytes(out);
          if (!best || bytes < best.bytes) {
            best = { dataUrl: out, bytes, mime: "image/webp" };
          }
          if (bytes <= PRO_SHOT_TARGET_MAX_BYTES) {
            return { dataUrl: out, bytes, mime: "image/webp" };
          }
        }
      }

      if (webpSupported === false) {
        for (const q of qualitySteps) {
          const out = off.toDataURL("image/jpeg", q);
          const bytes = estimateDataUrlBytes(out);
          if (!best || bytes < best.bytes) {
            best = { dataUrl: out, bytes, mime: "image/jpeg" };
          }
          if (bytes <= PRO_SHOT_TARGET_MAX_BYTES) {
            return { dataUrl: out, bytes, mime: "image/jpeg" };
          }
        }
      }
    }

    return best;
  };

  const handleAdminSecretChange = (val: string) => {
    setAdminSecret(val);
    setProError(null);
    try {
      if (typeof sessionStorage !== "undefined" && val.trim().length > 0) {
        sessionStorage.setItem(ADMIN_SECRET_SESSION_KEY, val);
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleUploadProShot = async () => {
    if (!canUploadPro) return;
    setProError(null);
    setProSuccess(null);

    const encoded = exportProShotImage();
    if (!encoded) {
      setProError("请先截取、粘贴或上传一张图片");
      return;
    }
    if (encoded.bytes > PRO_SHOT_HARD_MAX_BYTES) {
      setProError(
        `压缩后体积仍为 ${Math.round(encoded.bytes / 1024)} KB，超过 450 KB 服务端上限，请裁剪截图区域后重试`,
      );
      return;
    }

    setUploadingPro(true);
    try {
      const res = await uploadAdminShot(adminSecret, {
        domain,
        kind: effectiveShotKind,
        image: encoded.dataUrl,
        redacted: true,
      });
      setProSuccess(res);
      void queryClient.invalidateQueries({ queryKey: ["site-shots"] });
    } catch (e: unknown) {
      setProError(formatAdminUploadError(e));
    } finally {
      setUploadingPro(false);
    }
  };

  const handleDownload = () => {
    const dataUrl = exportRedactedWebp();
    if (!dataUrl) return;
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${domain}-${category}-masked.webp`;
    a.click();
  };

  const handleConfirm = (shareToD1: boolean) => {
    if (!redactionGatePassed) {
      setErr("请先完成上方脱敏核验必选项（钱包余额与 API Key 已遮挡）");
      return;
    }
    const dataUrl = exportRedactedWebp();
    if (!dataUrl) {
      setErr("请先截取或粘贴一张图片");
      return;
    }
    onComplete({ dataUrl, category, shareToD1 });
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/75 p-4"
      onMouseDown={(e) => { backdropStart.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (backdropStart.current && e.target === e.currentTarget) onClose();
        backdropStart.current = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="脱敏截图采集"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center gap-2 min-w-0">
            <EyeOff className="h-4 w-4 text-amber-600 shrink-0" />
            <h3 className="truncate text-sm font-extrabold text-slate-900 dark:text-white">
              安全截图采集 · {name}（默认遮挡钱包敏感区）
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {/* Privacy Guard Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                <strong>脱敏规则：</strong>已自动叠加「右上角账户/钱包」与「左侧余额栏」黑框，鼠标在图上拖动可继续框选打码；导出时直接销毁像素，绝不保留原始余额/密钥。
              </span>
            </div>
          </div>

          {/* Capture Triggers & Category */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleScreenCapture}
                disabled={capturing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Camera className="h-3.5 w-3.5" />
                {capturing ? "等待选择画面…" : "一键截取当前窗口"}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Upload className="h-3.5 w-3.5" /> 上传图片
              </button>
              <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
              <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-500">
                <ClipboardPaste className="h-3.5 w-3.5" /> 或直接 <kbd className="rounded bg-slate-100 px-1 font-mono text-[10px] dark:bg-slate-800">Ctrl+V</kbd> 粘贴截图
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setCategory(c.id);
                    setKindOverride(null);
                  }}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                    category === c.id
                      ? "bg-slate-900 text-white dark:bg-blue-600"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {err && <p className="text-xs font-semibold text-rose-600">{err}</p>}

          {/* Interactive Canvas Redaction Area */}
          {!imgSrc ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/70 text-center dark:border-slate-700 dark:bg-slate-950/50">
              <Camera className="h-8 w-8 text-slate-300 dark:text-slate-600" />
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                点击「一键截取当前窗口」或直接按 <kbd className="rounded bg-white px-1.5 py-0.5 font-mono text-xs ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">Ctrl+V</kbd> 粘贴价目/分组截图
              </p>
              <p className="text-xs text-slate-400">
                载入后自动遮挡钱包位置，并支持手动拖框涂黑任意敏感信息
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                    <Plus className="h-3.5 w-3.5 text-blue-600" /> 在图上按住左键拖动即可追加打码框：
                  </span>
                  {masks.map((m) => (
                    <span
                      key={m.id}
                      className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-2 py-0.5 text-[10.5px] font-medium text-amber-200"
                    >
                      {m.label}
                      <button
                        type="button"
                        onClick={() => {
                          setMasks((prev) => prev.filter((x) => x.id !== m.id));
                          setWalletChecked(false);
                          setApiKeyChecked(false);
                          setProSuccess(null);
                          setProError(null);
                        }}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMasks(DEFAULT_WALLET_MASKS);
                    setWalletChecked(false);
                    setApiKeyChecked(false);
                    setProSuccess(null);
                    setProError(null);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:underline"
                >
                  <RotateCcw className="h-3 w-3" /> 恢复默认钱包遮罩
                </button>
              </div>
              <div className="flex justify-center overflow-auto rounded-xl border border-slate-200 bg-slate-950/90 p-2 dark:border-slate-800">
                <canvas
                  ref={canvasRef}
                  onMouseDown={handleMouseDown}
                  onMouseMove={handleMouseMove}
                  onMouseUp={handleMouseUp}
                  onMouseLeave={handleMouseUp}
                  className="max-h-[46vh] max-w-full cursor-crosshair rounded shadow"
                />
              </div>
            </div>
          )}

          {/* Mandatory RedactionGate Checklist (shown whenever an image is loaded) */}
          {imgSrc && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 transition ${
                redactionGatePassed
                  ? "border-emerald-200/90 bg-emerald-50/55 dark:border-emerald-900/60 dark:bg-emerald-950/25"
                  : "border-amber-200/90 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/25"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                  {redactionGatePassed ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  )}
                  <span>脱敏放行核验清单（RedactionGate）</span>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    redactionGatePassed
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300"
                      : "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200"
                  }`}
                >
                  {masks.length === 0 ? "至少保留 1 个脱敏遮罩区域" : redactionGatePassed ? "必选项已核验" : "请手动勾选 2 项必选确认"}
                </span>
              </div>
              <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-white dark:border-slate-700/80 dark:bg-slate-900/80 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={walletChecked}
                    onChange={(e) => {
                      setWalletChecked(e.target.checked);
                      setErr(null);
                    }}
                    className="h-3.5 w-3.5 shrink-0 accent-emerald-600"
                  />
                  <span className="min-w-0 leading-snug">
                    <span className="mr-1 font-bold text-rose-600 dark:text-rose-400">*</span>
                    钱包余额 / 充值金额已遮挡
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-white dark:border-slate-700/80 dark:bg-slate-900/80 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={apiKeyChecked}
                    onChange={(e) => {
                      setApiKeyChecked(e.target.checked);
                      setErr(null);
                    }}
                    className="h-3.5 w-3.5 shrink-0 accent-emerald-600"
                  />
                  <span className="min-w-0 leading-snug">
                    <span className="mr-1 font-bold text-rose-600 dark:text-rose-400">*</span>
                    API Key / 令牌完整字段已遮挡
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200/70 bg-white/70 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-white dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={billingChecked}
                    onChange={(e) => setBillingChecked(e.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 accent-blue-600"
                  />
                  <span className="min-w-0 leading-snug">
                    <span className="mr-1 text-[10px] font-medium text-slate-400">[可选]</span>
                    账单地址 / 个人邮箱（如有）已遮挡
                  </span>
                </label>
              </div>
            </div>
          )}

          {/* Collapsible Admin Direct Upload to Pro Snapshot Archive */}
          <div className="overflow-hidden rounded-xl border border-indigo-200/80 bg-indigo-50/40 dark:border-indigo-900/60 dark:bg-indigo-950/20">
            <button
              type="button"
              aria-expanded={adminPanelOpen}
              onClick={() => setAdminPanelOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-indigo-50/80 dark:hover:bg-indigo-950/40"
            >
              <div className="flex flex-wrap items-center gap-2">
                <UploadCloud className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                <span className="text-xs font-extrabold text-indigo-950 dark:text-indigo-100">
                  管理员直传快照库
                </span>
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-700 dark:bg-indigo-900/70 dark:text-indigo-200">
                  {adminSecret.trim().length > 0 ? "已载入管理口令" : "直写 R2 / KV 存档"}
                </span>
              </div>
              {adminPanelOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-indigo-500" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-indigo-500" />
              )}
            </button>

            {adminPanelOpen && (
              <div className="space-y-2.5 border-t border-indigo-200/70 bg-white/75 px-3.5 py-3 dark:border-indigo-900/50 dark:bg-slate-900/65">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    <span>目标站点：</span>
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                      {domain}
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">快照类型：</span>
                    {SHOT_KIND_OPTIONS.map((opt) => {
                      const active = effectiveShotKind === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setKindOverride(opt.id);
                            setProSuccess(null);
                            setProError(null);
                          }}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <KeyRound className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="password"
                      autoComplete="off"
                      value={adminSecret}
                      onChange={(e) => handleAdminSecretChange(e.target.value)}
                      placeholder="输入或粘贴管理员口令（自动复用 /admin 会话）"
                      className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!canUploadPro}
                    onClick={() => void handleUploadProShot()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {uploadingPro ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        上传压缩中…
                      </>
                    ) : (
                      <>
                        <UploadCloud className="h-3.5 w-3.5" />
                        上传到快照库
                      </>
                    )}
                  </button>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {!imgSrc
                    ? "请先截取、粘贴或上传图片后再执行直传。"
                    : masks.length === 0 ? "至少保留 1 个脱敏遮罩区域"
                    : !redactionGatePassed
                      ? "请先勾选上方 RedactionGate 的两项必选脱敏核验后解锁上传按钮。"
                      : !adminSecret.trim()
                        ? "请输入管理员口令（或先在 /admin 页面认证，同会话自动生效）。"
                        : "导出时自动将打码像素固化为 WebP（自动降质至 ≤ 430 KB），上传后立即刷新站点快照存档。"}
                </p>

                {proSuccess && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-200">
                    <span className="font-bold">
                      ✓ 已同步发布到快照库（ID: {proSuccess.id}）
                    </span>
                    <span className="text-[11px] opacity-85 tnum">
                      {proSuccess.storage === "r2" ? "私有 R2" : "KV 实时库"} ·{" "}
                      {Math.max(1, Math.round(proSuccess.sizeBytes / 1024))} KB · {proSuccess.kind}
                    </span>
                  </div>
                )}

                {proError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/45 dark:text-rose-200">
                    {proError}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
            {!imgSrc ? (
              <span>载入截图后请勾选 RedactionGate 完成脱敏核验</span>
            ) : redactionGatePassed ? (
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="h-4 w-4" />
                脱敏必选项已核验，可保存或发布
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                <ShieldAlert className="h-4 w-4" />
                {masks.length === 0 ? "至少保留 1 个脱敏遮罩区域" : "请先勾选上方 2 项脱敏必选项"}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {imgSrc && (
              <button
                type="button"
                onClick={handleDownload}
                disabled={masks.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" /> 下载脱敏图
              </button>
            )}
            <button
              type="button"
              disabled={!imgSrc || !redactionGatePassed}
              onClick={() => handleConfirm(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
            >
              仅存本地记录
            </button>
            <button
              type="button"
              disabled={!imgSrc || !redactionGatePassed}
              onClick={() => handleConfirm(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" /> 附带到资料提交
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
