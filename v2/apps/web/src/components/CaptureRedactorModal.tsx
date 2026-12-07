import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Check, ClipboardPaste, Download, EyeOff, Plus, RotateCcw, ShieldAlert, Upload, X } from "lucide-react";

export type CaptureCategory = "pricing" | "console" | "speed" | "issue" | "other";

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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [masks, setMasks] = useState<MaskRect[]>(DEFAULT_WALLET_MASKS);
  const [category, setCategory] = useState<CaptureCategory>("pricing");
  const [confirmedSafe, setConfirmedSafe] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragNow, setDragNow] = useState<{ x: number; y: number } | null>(null);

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
  }, [drawPreview]);

  const loadImageUrl = useCallback(
    (url: string) => {
      setErr(null);
      const img = new Image();
      img.onload = () => {
        imgRef.current = img;
        setImgSrc(url);
        setTimeout(() => drawPreview(), 20);
      };
      img.onerror = () => setErr("图片读取失败，请重试或改用粘贴截图");
      img.src = url;
    },
    [drawPreview],
  );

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
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string") loadImageUrl(reader.result);
            };
            reader.readAsDataURL(blob);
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
  }, [loadImageUrl, onClose]);

  const handleScreenCapture = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setErr("当前浏览器不支持一键屏幕截取，请直接按 Ctrl+V 粘贴截图或上传图片");
      return;
    }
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
      loadImageUrl(snap);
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
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") loadImageUrl(reader.result);
    };
    reader.readAsDataURL(f);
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
      }
    }
    setDragStart(null);
    setDragNow(null);
  };

  /** Permanently bake solid redaction masks onto a compressed WebP canvas (<= 220 KB) */
  const exportRedactedWebp = (): string | null => {
    const img = imgRef.current;
    if (!img) return null;
    const maxW = 1120;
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

    // Try WebP first, step down quality if needed to stay safely <= 220 KB
    for (const q of [0.76, 0.62, 0.48]) {
      const out = off.toDataURL("image/webp", q);
      if (out.startsWith("data:image/webp") && out.length <= 230_000) return out;
    }
    return off.toDataURL("image/jpeg", 0.68);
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
    if (!confirmedSafe) {
      setErr("请先确认已遮挡钱包余额、个人邮箱与密钥等敏感区域");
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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/75 p-4" onClick={onClose}>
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
                  onClick={() => setCategory(c.id)}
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
                        onClick={() => setMasks((prev) => prev.filter((x) => x.id !== m.id))}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setMasks(DEFAULT_WALLET_MASKS)}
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
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmedSafe}
              onChange={(e) => setConfirmedSafe(e.target.checked)}
              className="accent-emerald-600"
            />
            已核对：图中已遮挡钱包余额、个人账号与明文密钥
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {imgSrc && (
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" /> 下载脱敏图
              </button>
            )}
            <button
              type="button"
              disabled={!imgSrc}
              onClick={() => handleConfirm(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
            >
              仅存本地记录
            </button>
            <button
              type="button"
              disabled={!imgSrc}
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
