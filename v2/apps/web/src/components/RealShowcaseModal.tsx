import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  EyeOff,
  FileText,
  Grid2x2,
  Layers,
  Loader2,
  Monitor,
  RotateCcw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { captureRealScreen } from "../lib/screenCapture";
import { appStore, type ShowcaseStyle, useAppStore } from "../lib/store";

type BackdropTone = "studio-light" | "studio-dark" | "clean-white";
type BadgePos = "br" | "tr" | "bl";

interface BlurRect {
  id: string;
  /** Normalized 0..1 coordinates over the real screenshot area */
  x: number;
  y: number;
  w: number;
  h: number;
}

interface StitchSlot {
  domain: string;
  name: string;
  src: string | null;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawBrandLogo(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, "#2563eb");
  grad.addColorStop(1, "#4f46e5");
  roundRect(ctx, x, y, size, size, size * 0.24);
  ctx.fillStyle = grad;
  ctx.fill();
  roundRect(ctx, x + 1.5, y + 1.5, size - 3, size * 0.44, size * 0.2);
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `900 ${Math.round(size * 0.48)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("RP", x + size / 2, y + size / 2 + 0.5);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/**
 * Applies genuine pixelated frosted-glass mosaic directly over a region of the real screenshot
 * (or stitched collage canvas) so wallet balances, emails, or visible API keys are irreversibly scrubbed.
 */
function applyFrostedMosaic(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  imgX: number,
  imgY: number,
  imgW: number,
  imgH: number,
  rect: BlurRect,
) {
  const dx = Math.round(imgX + rect.x * imgW);
  const dy = Math.round(imgY + rect.y * imgH);
  const dw = Math.max(8, Math.round(rect.w * imgW));
  const dh = Math.max(8, Math.round(rect.h * imgH));

  const sx = Math.round(rect.x * srcWidth);
  const sy = Math.round(rect.y * srcHeight);
  const sw = Math.max(4, Math.round(rect.w * srcWidth));
  const sh = Math.max(4, Math.round(rect.h * srcHeight));

  const blocksX = Math.max(3, Math.round(dw / 14));
  const blocksY = Math.max(2, Math.round(dh / 14));
  const tmp = document.createElement("canvas");
  tmp.width = blocksX;
  tmp.height = blocksY;
  const tctx = tmp.getContext("2d");
  if (!tctx) return;
  tctx.drawImage(src, sx, sy, sw, sh, 0, 0, blocksX, blocksY);

  ctx.save();
  roundRect(ctx, dx, dy, dw, dh, 6);
  ctx.clip();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, blocksX, blocksY, dx, dy, dw, dh);
  ctx.imageSmoothingEnabled = true;
  // Subtle frosted sheen
  ctx.fillStyle = "rgba(15, 23, 42, 0.22)";
  ctx.fillRect(dx, dy, dw, dh);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1.5;
  roundRect(ctx, dx + 0.75, dy + 0.75, dw - 1.5, dh - 1.5, 6);
  ctx.stroke();
  ctx.restore();
}

export function RealShowcaseModal() {
  const { realShowcase } = useAppStore();

  const [style, setStyle] = useState<ShowcaseStyle>("frame");
  const [backdrop, setBackdrop] = useState<BackdropTone>("studio-light");
  const [badgePos, setBadgePos] = useState<BadgePos>("br");
  const [showLogoBar, setShowLogoBar] = useState(true);
  const [caption, setCaption] = useState("");

  // Primary real screenshot (for "frame" & "raw-badge" modes)
  const [mainSrc, setMainSrc] = useState<string | null>(null);
  const mainImgRef = useRef<HTMLImageElement | null>(null);
  const [imgTick, setImgTick] = useState(0);

  // Multi-window real screenshot slots (for "multi-stitch" mode)
  const [slots, setSlots] = useState<StitchSlot[]>([]);
  const [activeSlotIdx, setActiveSlotIdx] = useState(0);
  const slotImgsRef = useRef<Map<number, HTMLImageElement>>(new Map());

  // Frosted-glass mosaic redaction boxes (both single screenshot and multi-stitch collage)
  const [blurs, setBlurs] = useState<BlurRect[]>([]);
  const [stitchBlurs, setStitchBlurs] = useState<BlurRect[]>([]);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragNow, setDragNow] = useState<{ x: number; y: number } | null>(null);
  const imageBoundsRef = useRef<{ x: number; y: number; w: number; h: number; cw: number; ch: number }>({
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    cw: 1,
    ch: 1,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);
  const [copiedTxt, setCopiedTxt] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const sites = realShowcase?.sites ?? [];

  const loadMainImage = useCallback((url: string) => {
    const img = new Image();
    img.onload = () => {
      mainImgRef.current = img;
      setMainSrc(url);
      setBlurs([]);
      setImgTick((t) => t + 1);
    };
    img.src = url;
  }, []);

  const loadSlotImage = useCallback((idx: number, url: string) => {
    const img = new Image();
    img.onload = () => {
      slotImgsRef.current.set(idx, img);
      setSlots((prev) => prev.map((s, i) => (i === idx ? { ...s, src: url } : s)));
      setImgTick((t) => t + 1);
    };
    img.src = url;
  }, []);

  useEffect(() => {
    if (!realShowcase) return;
    setStyle(realShowcase.style || "frame");
    setCaption(realShowcase.caption || "");
    setStatusMsg(null);
    setBlurs([]);
    setStitchBlurs([]);
    slotImgsRef.current.clear();

    const initSlots: StitchSlot[] = (
      realShowcase.sites.length > 0
        ? realShowcase.sites.slice(0, 4)
        : [
            { domain: "relay-1", name: "站点窗口 1" },
            { domain: "relay-2", name: "站点窗口 2" },
          ]
    ).map((s) => ({ domain: s.domain, name: s.name, src: null }));
    setSlots(initSlots);
    setActiveSlotIdx(0);

    if (realShowcase.initialImage) {
      loadMainImage(realShowcase.initialImage);
    } else {
      mainImgRef.current = null;
      setMainSrc(null);
    }
  }, [realShowcase, loadMainImage]);

  // Global Ctrl+V paste support while modal is open (pastes into main screen or active multi-window slot!)
  useEffect(() => {
    if (!realShowcase) return;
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
              if (typeof reader.result === "string") {
                if (style === "multi-stitch") {
                  loadSlotImage(activeSlotIdx, reader.result);
                  setActiveSlotIdx((i) => Math.min(slots.length - 1, i + 1));
                } else {
                  loadMainImage(reader.result);
                }
              }
            };
            reader.readAsDataURL(blob);
            return;
          }
        }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") appStore.closeRealShowcase();
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
    };
  }, [realShowcase, style, activeSlotIdx, slots.length, loadMainImage, loadSlotImage]);

  const urlBarLabel = useMemo(() => {
    if (sites.length === 0) return "relay-price-v2.pages.dev";
    if (sites.length === 1) return `https://${sites[0]!.domain}`;
    return `${sites.map((s) => s.domain).slice(0, 3).join("  ·  ")}${sites.length > 3 ? ` 等 ${sites.length} 站` : ""}`;
  }, [sites]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dateStr = new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

    // --- MODE 3: MULTI-WINDOW REAL SCREENSHOT STITCH ---
    if (style === "multi-stitch") {
      const filled = slots
        .map((s, idx) => ({ slot: s, img: slotImgsRef.current.get(idx) ?? null }))
        .filter((x) => x.img != null);
      if (filled.length === 0) return;

      const cols = filled.length === 1 ? 1 : 2;
      const rows = Math.ceil(filled.length / cols);
      const cellW = cols === 1 ? 1360 : 760;
      const cellH = cols === 1 ? 820 : 480;
      const barH = 34;
      const gap = 22;
      const pad = 34;
      const footH = showLogoBar ? 62 : 0;

      const W = pad * 2 + cols * cellW + (cols - 1) * gap;
      const H = pad * 2 + rows * (cellH + barH) + (rows - 1) * gap + footH;
      canvas.width = W;
      canvas.height = H;

      // Studio backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      if (backdrop === "studio-dark") {
        bgGrad.addColorStop(0, "#0b1120");
        bgGrad.addColorStop(1, "#111827");
      } else if (backdrop === "clean-white") {
        bgGrad.addColorStop(0, "#ffffff");
        bgGrad.addColorStop(1, "#f8fafc");
      } else {
        bgGrad.addColorStop(0, "#eef2f7");
        bgGrad.addColorStop(1, "#e2e8f0");
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      filled.forEach(({ slot, img }, i) => {
        if (!img) return;
        const c = i % cols;
        const r = Math.floor(i / cols);
        const x = pad + c * (cellW + gap);
        const y = pad + r * (cellH + barH + gap);
        const totalH = cellH + barH;

        ctx.save();
        ctx.shadowColor = backdrop === "studio-dark" ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.14)";
        ctx.shadowBlur = 24;
        ctx.shadowOffsetY = 10;
        roundRect(ctx, x, y, cellW, totalH, 14);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.restore();

        // Clip window interior
        ctx.save();
        roundRect(ctx, x, y, cellW, totalH, 14);
        ctx.clip();

        // Real browser mini chrome bar
        ctx.fillStyle = backdrop === "studio-dark" ? "#1e293b" : "#f1f5f9";
        ctx.fillRect(x, y, cellW, barH);
        const dots = ["#ff5f56", "#ffbd2e", "#27c93f"];
        dots.forEach((colHex, di) => {
          ctx.beginPath();
          ctx.arc(x + 16 + di * 14, y + barH / 2, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = colHex;
          ctx.fill();
        });
        ctx.fillStyle = backdrop === "studio-dark" ? "#cbd5e1" : "#334155";
        ctx.font = `700 12px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(`${slot.name}  ·  https://${slot.domain}`, x + 64, y + 21);

        // Draw real captured screenshot (cover-crop from top-left cleanly preserving aspect ratio)
        const srcRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
        const dstRatio = cellW / cellH;
        let sx = 0;
        let sy = 0;
        let sw = img.naturalWidth;
        let sh = img.naturalHeight;
        if (srcRatio > dstRatio) {
          sw = img.naturalHeight * dstRatio;
          sx = (img.naturalWidth - sw) / 2;
        } else {
          sh = img.naturalWidth / dstRatio;
        }
        ctx.drawImage(img, sx, sy, sw, sh, x, y + barH, cellW, cellH);

        ctx.strokeStyle = backdrop === "studio-dark" ? "rgba(148,163,184,0.22)" : "rgba(15,23,42,0.09)";
        ctx.lineWidth = 1.5;
        roundRect(ctx, x + 0.75, y + 0.75, cellW - 1.5, totalH - 1.5, 14);
        ctx.stroke();
        ctx.restore();
      });

      if (showLogoBar) {
        const fy = H - footH - 4;
        drawBrandLogo(ctx, pad, fy + 10, 38);
        ctx.fillStyle = backdrop === "studio-dark" ? "#f8fafc" : "#0f172a";
        ctx.font = `800 16px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
        ctx.fillText(
          caption.trim() || `RelayPrice 实机验真 · ${filled.map((f) => f.slot.name).join(" / ")}`,
          pad + 50,
          fy + 27,
        );
        ctx.fillStyle = backdrop === "studio-dark" ? "#94a3b8" : "#64748b";
        ctx.font = `600 12.5px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(`relay-price-v2.pages.dev  ·  agentied.work  ·  实机截图 ${dateStr}`, pad + 50, fy + 46);
      }

      imageBoundsRef.current = { x: 0, y: 0, w: W, h: H, cw: W, ch: H };
      for (const b of stitchBlurs) {
        applyFrostedMosaic(ctx, canvas, W, H, 0, 0, W, H, b);
      }
    } else {
      // --- MODE 1 & 2: SINGLE REAL SCREENSHOT ("frame" OR "raw-badge") ---
      const img = mainImgRef.current;
      if (!img) return;

      const maxW = 1920;
      const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
      const iw = Math.max(1, Math.round(img.naturalWidth * scale));
      const ih = Math.max(1, Math.round(img.naturalHeight * scale));

      if (style === "raw-badge") {
        // 100% full-bleed authentic screenshot + clean frosted-glass RP logo corner watermark!
        canvas.width = iw;
        canvas.height = ih;
        ctx.drawImage(img, 0, 0, iw, ih);
        imageBoundsRef.current = { x: 0, y: 0, w: iw, h: ih, cw: iw, ch: ih };

        for (const b of blurs) {
          applyFrostedMosaic(ctx, img, img.naturalWidth, img.naturalHeight, 0, 0, iw, ih, b);
        }

        if (showLogoBar) {
          const logoS = Math.max(28, Math.round(iw * 0.022));
          const fontMain = Math.max(13, Math.round(iw * 0.01));
          const fontSub = Math.max(11, Math.round(iw * 0.0085));
          const label = caption.trim() || "RelayPrice 实机验真";
          const sub = "relay-price-v2.pages.dev";
          ctx.font = `800 ${fontMain}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
          const w1 = ctx.measureText(label).width;
          ctx.font = `600 ${fontSub}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          const w2 = ctx.measureText(sub).width;
          const bw = logoS + Math.max(w1, w2) + 34;
          const bh = logoS + 18;
          const margin = Math.max(16, Math.round(iw * 0.015));

          const bx = badgePos === "bl" ? margin : iw - bw - margin;
          const by = badgePos === "tr" ? margin : ih - bh - margin;

          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.28)";
          ctx.shadowBlur = 16;
          ctx.shadowOffsetY = 4;
          roundRect(ctx, bx, by, bw, bh, 12);
          ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
          ctx.fill();
          ctx.restore();

          ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
          ctx.lineWidth = 1;
          roundRect(ctx, bx + 0.5, by + 0.5, bw - 1, bh - 1, 12);
          ctx.stroke();

          drawBrandLogo(ctx, bx + 10, by + 9, logoS);
          ctx.fillStyle = "#f8fafc";
          ctx.font = `800 ${fontMain}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
          ctx.fillText(label, bx + 18 + logoS, by + 10 + fontMain * 0.95);
          ctx.fillStyle = "#93c5fd";
          ctx.font = `600 ${fontSub}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillText(sub, bx + 18 + logoS, by + bh - 11);
        }
      } else {
        // CleanShot X / Shots.so style authentic browser device frame!
        const padX = Math.max(36, Math.round(iw * 0.032));
        const padTop = Math.max(32, Math.round(iw * 0.028));
        const barH = Math.max(38, Math.round(iw * 0.028));
        const footH = showLogoBar ? Math.max(66, Math.round(iw * 0.048)) : Math.round(padTop * 0.9);
        const W = iw + padX * 2;
        const H = padTop + barH + ih + footH;

        canvas.width = W;
        canvas.height = H;

        // Subtle clean studio backdrop
        const bgGrad = ctx.createLinearGradient(0, 0, W, H);
        if (backdrop === "studio-dark") {
          bgGrad.addColorStop(0, "#0b1120");
          bgGrad.addColorStop(1, "#172033");
        } else if (backdrop === "clean-white") {
          bgGrad.addColorStop(0, "#ffffff");
          bgGrad.addColorStop(1, "#f8fafc");
        } else {
          bgGrad.addColorStop(0, "#eef2f7");
          bgGrad.addColorStop(0.5, "#e7edf6");
          bgGrad.addColorStop(1, "#dde5f0");
        }
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        const wx = padX;
        const wy = padTop;
        const ww = iw;
        const wh = barH + ih;

        // Realistic window elevation shadow
        ctx.save();
        ctx.shadowColor = backdrop === "studio-dark" ? "rgba(0,0,0,0.55)" : "rgba(15,23,42,0.16)";
        ctx.shadowBlur = 36;
        ctx.shadowOffsetY = 16;
        roundRect(ctx, wx, wy, ww, wh, 14);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.restore();

        // Clipped browser window with real screenshot inside
        ctx.save();
        roundRect(ctx, wx, wy, ww, wh, 14);
        ctx.clip();

        // Browser chrome top strip
        ctx.fillStyle = backdrop === "studio-dark" ? "#1e293b" : "#f8fafc";
        ctx.fillRect(wx, wy, ww, barH);
        ctx.fillStyle = backdrop === "studio-dark" ? "#334155" : "#e2e8f0";
        ctx.fillRect(wx, wy + barH - 1, ww, 1);

        const dotR = Math.max(5, Math.round(barH * 0.14));
        ["#ff5f56", "#ffbd2e", "#27c93f"].forEach((hex, di) => {
          ctx.beginPath();
          ctx.arc(wx + 20 + di * (dotR * 3.1), wy + barH / 2, dotR, 0, Math.PI * 2);
          ctx.fillStyle = hex;
          ctx.fill();
        });

        // Centered authentic URL pill
        const pillW = Math.min(ww * 0.56, Math.max(280, urlBarLabel.length * 8 + 44));
        const pillH = Math.round(barH * 0.62);
        const pillX = wx + (ww - pillW) / 2;
        const pillY = wy + (barH - pillH) / 2;
        roundRect(ctx, pillX, pillY, pillW, pillH, 7);
        ctx.fillStyle = backdrop === "studio-dark" ? "#0f172a" : "#ffffff";
        ctx.fill();
        ctx.strokeStyle = backdrop === "studio-dark" ? "#334155" : "#e2e8f0";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = backdrop === "studio-dark" ? "#cbd5e1" : "#475569";
        ctx.font = `600 ${Math.max(12, Math.round(barH * 0.32))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(urlBarLabel.slice(0, 76), wx + ww / 2, wy + barH / 2 + 0.5);
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";

        // Draw actual real screenshot pixel-for-pixel
        const imgTop = wy + barH;
        ctx.drawImage(img, wx, imgTop, iw, ih);
        imageBoundsRef.current = { x: wx, y: imgTop, w: iw, h: ih, cw: W, ch: H };

        // Paint frosted-glass mosaic redactions strictly on the real screenshot
        for (const b of blurs) {
          applyFrostedMosaic(ctx, img, img.naturalWidth, img.naturalHeight, wx, imgTop, iw, ih, b);
        }

        // Subtle window hairline border
        ctx.strokeStyle = backdrop === "studio-dark" ? "rgba(148,163,184,0.22)" : "rgba(15,23,42,0.08)";
        ctx.lineWidth = 1.5;
        roundRect(ctx, wx + 0.75, wy + 0.75, ww - 1.5, wh - 1.5, 14);
        ctx.stroke();
        ctx.restore();

        // Slim, refined bottom attribution strip with RelayPrice RP Logo
        if (showLogoBar) {
          const fy = wy + wh + Math.round((footH - 36) / 2);
          drawBrandLogo(ctx, wx, fy, 36);
          ctx.fillStyle = backdrop === "studio-dark" ? "#f8fafc" : "#0f172a";
          ctx.font = `800 15px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
          ctx.fillText(caption.trim() || "RelayPrice 实机验真 · relay-price-v2.pages.dev", wx + 48, fy + 16);
          ctx.fillStyle = backdrop === "studio-dark" ? "#94a3b8" : "#64748b";
          ctx.font = `600 12px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillText(`relay-price-v2.pages.dev  ·  agentied.work  ·  实机截屏 ${dateStr}`, wx + 48, fy + 34);
        }
      }
    }

    // Active drag selection preview over real screenshot
    if (dragStart && dragNow) {
      const b = imageBoundsRef.current;
      const rx = b.x + Math.min(dragStart.x, dragNow.x) * b.w;
      const ry = b.y + Math.min(dragStart.y, dragNow.y) * b.h;
      const rw = Math.abs(dragNow.x - dragStart.x) * b.w;
      const rh = Math.abs(dragNow.y - dragStart.y) * b.h;
      ctx.save();
      ctx.fillStyle = "rgba(37, 99, 235, 0.18)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }
  }, [style, backdrop, badgePos, showLogoBar, caption, urlBarLabel, blurs, stitchBlurs, dragStart, dragNow, slots, imgTick]);

  useEffect(() => {
    if (!realShowcase) return;
    const t = window.setTimeout(() => drawCanvas(), 30);
    return () => window.clearTimeout(t);
  }, [realShowcase, drawCanvas]);

  if (!realShowcase) return null;

  const hasPreview = style === "multi-stitch" ? slots.some((s) => Boolean(s.src)) : Boolean(mainSrc);
  const activeBlurs = style === "multi-stitch" ? stitchBlurs : blurs;
  const setActiveBlurs = style === "multi-stitch" ? setStitchBlurs : setBlurs;

  const handleCaptureClick = async (slotIdx?: number) => {
    setCapturing(true);
    setStatusMsg(null);
    // Let the modal temporarily hide so current-tab screen capture grabs the unobstructed real page behind it
    await new Promise((r) => setTimeout(r, 80));
    const snap = await captureRealScreen(slotIdx === undefined);
    setCapturing(false);
    if (!snap) {
      setStatusMsg("未获取到画面（也可以用 Win+Shift+S / 微信截图后直接按 Ctrl+V 粘贴到这里）");
      return;
    }
    if (slotIdx !== undefined) {
      loadSlotImage(slotIdx, snap);
      setStatusMsg(`已截取 ${slots[slotIdx]?.name || "窗口"} 的真实画面`);
    } else {
      loadMainImage(snap);
      setStatusMsg("已捕获最新实机画面，可在图上拖动鼠标对钱包/Key 打毛玻璃马赛克");
    }
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        if (style === "multi-stitch") {
          loadSlotImage(activeSlotIdx, reader.result);
        } else {
          loadMainImage(reader.result);
        }
      }
    };
    reader.readAsDataURL(f);
    e.target.value = "";
  };

  const getNormPt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget;
    const rect = c.getBoundingClientRect();
    const b = imageBoundsRef.current;
    const cx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * b.cw;
    const cy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * b.ch;
    return {
      x: Math.min(1, Math.max(0, (cx - b.x) / Math.max(1, b.w))),
      y: Math.min(1, Math.max(0, (cy - b.y) / Math.max(1, b.h))),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!hasPreview) return;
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
      if (w > 0.015 && h > 0.015) {
        setActiveBlurs((prev) => [...prev, { id: `m-${Date.now()}`, x, y, w, h }]);
      }
    }
    setDragStart(null);
    setDragNow(null);
  };

  const handleDownload = () => {
    drawCanvas();
    const canvas = canvasRef.current;
    if (!canvas || !hasPreview) return;
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const a = document.createElement("a");
    a.download = `relayprice-showcase-${day}.png`;
    a.href = canvas.toDataURL("image/png");
    a.click();
  };

  const handleCopyImg = async () => {
    drawCanvas();
    const canvas = canvasRef.current;
    if (!canvas || !hasPreview) return;
    try {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
      if (!blob || !navigator.clipboard || typeof ClipboardItem === "undefined") {
        throw new Error("当前浏览器不支持直接复制图片，请点「下载原分辨率 PNG」");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopiedImg(true);
      setTimeout(() => setCopiedImg(false), 2000);
    } catch (e: unknown) {
      setStatusMsg(e instanceof Error ? e.message : "复制失败，请点下载 PNG");
    }
  };

  const handleCopyText = async () => {
    const list = sites.length > 0 ? sites.map((s) => `${s.name} (https://${s.domain})`).join("、") : "精选 AI 中转站";
    const text = [
      caption.trim() || `实机同屏体验：${list}`,
      "实测截图已通过 RelayPrice 实时比价与多窗测速验证（含 30 天稳定性与真 Key 延迟）：",
      "https://relay-price-v2.pages.dev/stations",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTxt(true);
      setTimeout(() => setCopiedTxt(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className={`fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-3 transition-opacity ${
        capturing ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
      onClick={() => appStore.closeRealShowcase()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="实机展示截图工坊"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-full max-w-[1220px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-xs font-black text-white">
              RP
            </span>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                实机展示截图工坊 · 真实画面 + RelayPrice Logo 水印
              </h3>
              <p className="text-[11px] text-slate-500">
                直接截取真实运行的窗口/屏幕或 Ctrl+V 贴真图，保留 100% 真实界面，支持毛玻璃打码遮钱包与 Key
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => appStore.closeRealShowcase()}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Split: Left Real Screenshot Preview + Right Clean Controls */}
        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[1fr_320px]">
          {/* Left Canvas / Drop Stage */}
          <div className="flex min-h-0 flex-col overflow-y-auto bg-slate-100 p-4 dark:bg-slate-950">
            {statusMsg && (
              <div className="mb-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                {statusMsg}
              </div>
            )}

            {/* Multi-Window Real Stitch Slot Bar */}
            {style === "multi-stitch" && (
              <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {slots.map((s, idx) => (
                  <div
                    key={s.domain + idx}
                    onClick={() => setActiveSlotIdx(idx)}
                    className={`cursor-pointer rounded-xl border p-2 text-xs transition-colors ${
                      activeSlotIdx === idx
                        ? "border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40"
                        : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-bold text-slate-900 dark:text-white">{s.name}</span>
                      {s.src && <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveSlotIdx(idx);
                          void handleCaptureClick(idx);
                        }}
                        className="flex-1 rounded-md bg-blue-600 px-1.5 py-1 text-[10.5px] font-bold text-white hover:bg-blue-700"
                      >
                        {s.src ? "重抓" : "抓窗口"}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveSlotIdx(idx);
                          fileRef.current?.click();
                        }}
                        className="rounded-md border border-slate-200 px-1.5 py-1 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                      >
                        选图
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!hasPreview ? (
              <div className="flex flex-1 min-h-[380px] flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed border-slate-300 bg-white/80 p-6 sm:p-8 text-center dark:border-slate-700 dark:bg-slate-900/60">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/60">
                  <Camera className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    {style === "multi-stitch"
                      ? "多窗拼图模式 · 3 步完成实机拼接与打码"
                      : "3 步生成带 RP Logo 的干净实机截图"}
                  </h4>
                  <p className="text-xs text-slate-500">
                    {style === "multi-stitch"
                      ? "先点击上方站点槽位抓窗，或点下方按钮直接开始："
                      : "仅保留你的真实界面画面，不伪造任何数据："}
                  </p>
                </div>

                <ol className="grid w-full max-w-2xl grid-cols-1 gap-2 text-left text-xs sm:grid-cols-3">
                  <li className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                    <div className="font-extrabold text-blue-600 dark:text-blue-400">① 抓取或粘贴真图</div>
                    <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
                      点下方蓝色按钮截取你屏幕上的真实窗口（或直接 Ctrl+V 粘贴截图）
                    </p>
                  </li>
                  <li className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                    <div className="font-extrabold text-amber-600 dark:text-amber-400">② 鼠标涂抹打码</div>
                    <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
                      鼠标涂抹遮住邮箱/Key，毛玻璃不可逆遮挡保护隐私
                    </p>
                  </li>
                  <li className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                    <div className="font-extrabold text-emerald-600 dark:text-emerald-400">③ 一键导出分享</div>
                    <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
                      自动套干净边框与 RP Logo，一键下载或复制分享
                    </p>
                  </li>
                </ol>

                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={capturing}
                    onClick={() => handleCaptureClick(style === "multi-stitch" ? activeSlotIdx : undefined)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {capturing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
                    {capturing ? "请在弹窗选择画面…" : "截取屏幕/窗口"}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Upload className="h-3.5 w-3.5" /> 从本地选真图
                  </button>
                  <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                    <ClipboardPaste className="h-3.5 w-3.5" /> 支持 <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">Ctrl+V</kbd>
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300">
                    <EyeOff className="h-3.5 w-3.5 text-blue-600" />
                    在截图上按住鼠标左键拖动，即可对邮箱/余额/Key 涂抹毛玻璃马赛克（已打码 {activeBlurs.length} 处）
                  </span>
                  {activeBlurs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveBlurs([])}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:underline"
                    >
                      <RotateCcw className="h-3 w-3" /> 撤回全部打码
                    </button>
                  )}
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-900/5 shadow-md dark:border-slate-800">
                  <canvas
                    ref={canvasRef}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={handleMouseUp}
                    className="block w-full select-none cursor-crosshair"
                  />
                </div>
              </div>
            )}
            <input ref={fileRef} type="file" accept="image/*" onChange={handleUploadFile} className="hidden" />
          </div>

          {/* Right Controls Sidebar */}
          <aside className="flex flex-col justify-between gap-4 overflow-y-auto border-t border-slate-200 bg-white p-4 lg:border-t-0 lg:border-l dark:border-slate-800 dark:bg-slate-900">
            <div className="space-y-4">
              {/* Showcase Style Switcher */}
              <div>
                <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200">实机呈现样式</div>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[11px] font-bold">
                  {(
                    [
                      ["frame", "实机画框", Monitor],
                      ["raw-badge", "原图+角标", Layers],
                      ["multi-stitch", "多窗拼图", Grid2x2],
                    ] as const
                  ).map(([id, lbl, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setStyle(id)}
                      className={`inline-flex flex-col items-center gap-1 rounded-xl border py-2 transition-colors ${
                        style === id
                          ? "border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                          : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Backdrop OR Corner Position */}
              {style === "raw-badge" ? (
                <div>
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">Logo 角标位置</div>
                  <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[11px] font-semibold">
                    {(
                      [
                        ["br", "右下角"],
                        ["tr", "右上角"],
                        ["bl", "左下角"],
                      ] as const
                    ).map(([pos, lbl]) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => setBadgePos(pos)}
                        className={`rounded-lg border py-1.5 ${
                          badgePos === pos
                            ? "border-blue-600 bg-blue-600 text-white"
                            : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div>
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">实机底色</div>
                  <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[11px] font-semibold">
                    {(
                      [
                        ["studio-light", "极简浅灰"],
                        ["studio-dark", "深空暗调"],
                        ["clean-white", "纯白底"],
                      ] as const
                    ).map(([tone, lbl]) => (
                      <button
                        key={tone}
                        type="button"
                        onClick={() => setBackdrop(tone)}
                        className={`rounded-lg border py-1.5 ${
                          backdrop === tone
                            ? "border-blue-600 bg-blue-600 text-white"
                            : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick Re-capture & Upload */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={capturing}
                  onClick={() => handleCaptureClick(style === "multi-stitch" ? activeSlotIdx : undefined)}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-blue-200 bg-blue-50 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <Camera className="h-3.5 w-3.5" /> {hasPreview ? "重截画面" : "截取画面"}
                </button>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Upload className="h-3.5 w-3.5" /> 选本地真图
                </button>
              </div>

              {/* Brand Logo & Caption */}
              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={showLogoBar}
                    onChange={(e) => setShowLogoBar(e.target.checked)}
                    className="accent-blue-600"
                  />
                  附带 RelayPrice Logo 与比价网址水印
                </label>
                {showLogoBar && (
                  <input
                    type="text"
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="底部一行实测说明（留空用默认品牌标）"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                )}
              </div>

              {activeBlurs.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {activeBlurs.map((b, i) => (
                    <span
                      key={b.id}
                      className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      马赛克 #{i + 1}
                      <button
                        type="button"
                        onClick={() => setActiveBlurs((prev) => prev.filter((x) => x.id !== b.id))}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Export Actions */}
            <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <button
                type="button"
                disabled={!hasPreview}
                onClick={handleDownload}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-xs font-extrabold text-white shadow-xs hover:bg-blue-700 disabled:opacity-45"
              >
                <Download className="h-4 w-4" /> 下载原分辨率实机截图 (PNG)
              </button>
              <button
                type="button"
                disabled={!hasPreview}
                onClick={handleCopyImg}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-45 dark:bg-slate-100 dark:text-slate-900"
              >
                {copiedImg ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedImg ? "已复制实机截图到剪贴板" : "复制实机截图（直接贴微信/群）"}
              </button>
              <button
                type="button"
                onClick={handleCopyText}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedTxt ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <FileText className="h-3.5 w-3.5" />}
                {copiedTxt ? "已复制推荐文案" : "复制配套实测推荐文案"}
              </button>
              <div className="flex items-center justify-center gap-1 text-[10.5px] text-slate-400">
                <Sparkles className="h-3 w-3 text-blue-500" /> 纯本机真实画面处理，绝不上传原图
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
