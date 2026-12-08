import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { fmtMoney, fmtRank, fmtSecZh, type SiteDetailResponse } from "@relay/shared";
import { fetchSiteDetail } from "../lib/api";
import { appStore, useAppStore, type VaultEntry } from "../lib/store";

type PosterTheme = "dark-pro" | "clean-light" | "promo-royal";

interface ThemePalette {
  bgTop: string;
  bgBottom: string;
  cardBg: string;
  cardBorder: string;
  headerBg: string;
  headerAccent: string;
  titleColor: string;
  subColor: string;
  mutedColor: string;
  textPrimary: string;
  textSecondary: string;
  priceColor: string;
  pillBg: string;
  pillText: string;
  okBg: string;
  okText: string;
  footerBg: string;
  footerBorder: string;
}

const PALETTES: Record<PosterTheme, ThemePalette> = {
  "dark-pro": {
    bgTop: "#0b1120",
    bgBottom: "#0f172a",
    cardBg: "#131c31",
    cardBorder: "#24324d",
    headerBg: "#0f172a",
    headerAccent: "#3b82f6",
    titleColor: "#f8fafc",
    subColor: "#94a3b8",
    mutedColor: "#64748b",
    textPrimary: "#f1f5f9",
    textSecondary: "#cbd5e1",
    priceColor: "#fb7185",
    pillBg: "#1e293b",
    pillText: "#93c5fd",
    okBg: "#064e3b",
    okText: "#6ee7b7",
    footerBg: "#090f1d",
    footerBorder: "#1e293b",
  },
  "clean-light": {
    bgTop: "#f8fafc",
    bgBottom: "#f1f5f9",
    cardBg: "#ffffff",
    cardBorder: "#e2e8f0",
    headerBg: "#ffffff",
    headerAccent: "#2563eb",
    titleColor: "#0f172a",
    subColor: "#475569",
    mutedColor: "#94a3b8",
    textPrimary: "#0f172a",
    textSecondary: "#475569",
    priceColor: "#e11d48",
    pillBg: "#eff6ff",
    pillText: "#1d4ed8",
    okBg: "#ecfdf5",
    okText: "#047857",
    footerBg: "#ffffff",
    footerBorder: "#e2e8f0",
  },
  "promo-royal": {
    bgTop: "#111834",
    bgBottom: "#1e1b4b",
    cardBg: "#1a2244",
    cardBorder: "#3730a3",
    headerBg: "#1e1b4b",
    headerAccent: "#818cf8",
    titleColor: "#ffffff",
    subColor: "#c7d2fe",
    mutedColor: "#818cf8",
    textPrimary: "#f8fafc",
    textSecondary: "#e0e7ff",
    priceColor: "#fda4af",
    pillBg: "#312e81",
    pillText: "#c7d2fe",
    okBg: "#065f46",
    okText: "#a7f3d0",
    footerBg: "#0e132b",
    footerBorder: "#312e81",
  },
};

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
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
  // Subtle top highlight sheen
  roundRect(ctx, x + 2, y + 2, size - 4, size * 0.45, size * 0.2);
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  ctx.fill();
  // Crisp RP monogram
  ctx.fillStyle = "#ffffff";
  ctx.font = `900 ${Math.round(size * 0.48)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("RP", x + size / 2, y + size / 2 + 1);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bg: string,
  fg: string,
  fontSize = 12,
): number {
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 16;
  const h = fontSize + 10;
  roundRect(ctx, x, y, w, h, 6);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.fillText(text, x + 8, y + fontSize + 2);
  return w;
}

function trunc(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 2 && ctx.measureText(s + "…").width > maxW) {
    s = s.slice(0, -1);
  }
  return s + "…";
}

export function PromoPosterModal() {
  const { promoPoster, vault } = useAppStore();
  const [theme, setTheme] = useState<PosterTheme>("dark-pro");
  const [headline, setHeadline] = useState("实测靠谱 AI 中转站横向对比与推荐");
  const [subtitle, setSubtitle] = useState("30 天连续稳定性监测 · 主力模型实付月费 · 协议栈与真实延迟一目了然");
  const [recommender, setRecommender] = useState("");
  const [showHeartbeat, setShowHeartbeat] = useState(true);
  const [showKeyBench, setShowKeyBench] = useState(true);
  const [showProtocols, setShowProtocols] = useState(true);
  const [copiedImg, setCopiedImg] = useState(false);
  const [copiedTxt, setCopiedTxt] = useState(false);
  const [copyErr, setCopyErr] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const sites = promoPoster?.sites ?? [];

  useEffect(() => {
    if (!promoPoster) return;
    if (promoPoster.title) setHeadline(promoPoster.title);
    else setHeadline(`实测靠谱的 ${promoPoster.sites.length} 家 AI 中转站横向对比`);
    if (promoPoster.subtitle) setSubtitle(promoPoster.subtitle);
    else setSubtitle("30 天连续在线率监测 · 主力模型实付对比 · 线路与协议栈公开可查");
  }, [promoPoster]);

  const detailQueries = useQueries({
    queries: sites.map((s) => ({
      queryKey: ["site-detail", s.domain],
      queryFn: () => fetchSiteDetail(s.domain),
      enabled: Boolean(promoPoster),
      staleTime: 120_000,
    })),
  });

  const isLoading = detailQueries.some((q) => q.isLoading);
  const vaultMap = useMemo(() => new Map(vault.map((v) => [v.domain, v])), [vault]);

  const cardItems = useMemo(
    () =>
      sites.map((s, idx) => ({
        domain: s.domain,
        name: detailQueries[idx]?.data?.station?.name || s.name || s.domain,
        detail: detailQueries[idx]?.data as SiteDetailResponse | undefined,
        vaultEntry: vaultMap.get(s.domain) as VaultEntry | undefined,
      })),
    [sites, detailQueries, vaultMap],
  );

  const drawPoster = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || cardItems.length === 0) return;

    const pal = PALETTES[theme];
    const W = 1280;
    const cols = cardItems.length === 1 ? 1 : 2;
    const rows = Math.ceil(cardItems.length / cols);
    const padX = 48;
    const headerH = 176;
    const cardGap = 24;
    const cardW = Math.floor((W - padX * 2 - cardGap * (cols - 1)) / cols);
    const cardH = showKeyBench ? 344 : 306;
    const footerH = 104;
    const H = headerH + rows * cardH + (rows - 1) * cardGap + footerH + 36;

    const dpr = 2;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = "100%";
    canvas.style.height = "auto";

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background gradient
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, pal.bgTop);
    bgGrad.addColorStop(1, pal.bgBottom);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle decorative top glow for dark/royal themes
    if (theme !== "clean-light") {
      const glow = ctx.createRadialGradient(W * 0.18, 0, 20, W * 0.18, 0, 520);
      glow.addColorStop(0, theme === "promo-royal" ? "rgba(99,102,241,0.28)" : "rgba(59,130,246,0.22)");
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, 420);
    }

    // 2. Top Brand Header with RelayPrice Logo
    drawBrandLogo(ctx, padX, 34, 52);

    ctx.fillStyle = pal.titleColor;
    ctx.font = `900 22px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText("RelayPrice", padX + 66, 56);

    // Brand tagline pill
    drawPill(ctx, padX + 190, 37, "AI 中转比价与稳定性监测 · 全网收录 22,320+ 站", pal.pillBg, pal.pillText, 12);

    ctx.fillStyle = pal.mutedColor;
    ctx.font = `600 13px system-ui, -apple-system, "PingFang SC", sans-serif`;
    const dateStr = new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
    ctx.fillText(`10 源交叉实测 · 数据快照 ${dateStr}`, padX + 66, 80);

    // Right-side brand site pill in header
    const originPill = "relay-price-v2.pages.dev";
    ctx.font = `700 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const ow = ctx.measureText(originPill).width + 28;
    roundRect(ctx, W - padX - ow, 38, ow, 32, 16);
    ctx.fillStyle = pal.pillBg;
    ctx.fill();
    ctx.fillStyle = pal.pillText;
    ctx.fillText(originPill, W - padX - ow + 14, 59);

    // Main Headline & Subtitle
    ctx.fillStyle = pal.titleColor;
    ctx.font = `900 30px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText(trunc(ctx, headline.trim() || "AI 中转站横向实测对比", W - padX * 2), padX, 128);

    ctx.fillStyle = pal.subColor;
    ctx.font = `500 15px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    const subLine = recommender.trim() ? `${subtitle.trim()}  ·  ${recommender.trim()}` : subtitle.trim();
    ctx.fillText(trunc(ctx, subLine, W - padX * 2), padX, 156);

    // 3. Render Station Comparison / Promo Cards
    cardItems.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = padX + col * (cardW + cardGap);
      const y = headerH + 14 + row * (cardH + cardGap);

      // Card container
      roundRect(ctx, x, y, cardW, cardH, 18);
      ctx.fillStyle = pal.cardBg;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pal.cardBorder;
      ctx.stroke();

      const st = item.detail?.station;
      const quotes = item.detail?.flagshipQuotes ?? [];
      const dp = (st?.deepProfile || {}) as Record<string, any>;
      const inf = dp.infra || {};
      const cap = dp.capabilities || {};
      const verifs = item.detail?.verifications ?? [];

      // Rank badge + Monogram
      const rankNum = `#${idx + 1}`;
      roundRect(ctx, x + 20, y + 20, 44, 44, 12);
      const mgGrad = ctx.createLinearGradient(x + 20, y + 20, x + 64, y + 64);
      mgGrad.addColorStop(0, "#2563eb");
      mgGrad.addColorStop(1, "#0ea5e9");
      ctx.fillStyle = mgGrad;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = `900 18px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(rankNum, x + 42, y + 43);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";

      // Station Name & Domain
      ctx.fillStyle = pal.textPrimary;
      ctx.font = `800 20px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.fillText(trunc(ctx, item.name, cardW - 210), x + 76, y + 40);

      ctx.fillStyle = pal.mutedColor;
      ctx.font = `600 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillText(trunc(ctx, item.domain, cardW - 210), x + 76, y + 60);

      // Grade + Score Pill on top right
      if (st) {
        const gradeBg =
          st.grade === "A" ? "#059669" : st.grade === "B" ? "#2563eb" : st.grade === "C" ? "#d97706" : "#64748b";
        const gTxt = `${st.grade} 级 · ${Math.round(st.score)} 分`;
        ctx.font = `800 13px system-ui, sans-serif`;
        const gw = ctx.measureText(gTxt).width + 20;
        roundRect(ctx, x + cardW - gw - 20, y + 22, gw, 28, 8);
        ctx.fillStyle = gradeBg;
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(gTxt, x + cardW - gw - 10, y + 40);
      }

      // Row 2: Stability + Traffic + Model Count Strip
      let curY = y + 84;
      const upStr = st?.uptime30d != null ? `30天在线 ${st.uptime30d.toFixed(1)}%` : "实时巡检中";
      const latStr = st?.medianMs != null ? `响应 ${fmtSecZh(st.medianMs)}` : "";
      const rankStr = st?.trafficRank ? `全球热度 ${fmtRank(st.trafficRank)}` : "";
      const modStr = st?.modelCount ? `${st.modelCount} 款模型` : "";

      let px = x + 20;
      px += drawPill(ctx, px, curY, upStr, pal.okBg, pal.okText, 12) + 8;
      if (latStr) px += drawPill(ctx, px, curY, latStr, pal.pillBg, pal.pillText, 12) + 8;
      if (modStr) px += drawPill(ctx, px, curY, modStr, pal.pillBg, pal.textSecondary, 12) + 8;
      if (rankStr && px < x + cardW - 120) {
        drawPill(ctx, px, curY, rankStr, pal.pillBg, pal.pillText, 12);
      }

      // 30-day visual heartbeat capsules
      curY += 34;
      if (showHeartbeat) {
        const strip = (st?.hbStrip || "............").slice(-12).padStart(12, ".");
        ctx.fillStyle = pal.mutedColor;
        ctx.font = `600 11.5px system-ui, "PingFang SC", sans-serif`;
        ctx.fillText("近12次心跳", x + 20, curY + 11);
        for (let i = 0; i < 12; i++) {
          const ch = strip[i];
          const bx = x + 94 + i * 16;
          roundRect(ctx, bx, curY + 1, 11, 13, 3);
          ctx.fillStyle =
            ch === "o" || ch === "1" || ch === "G" || ch === "+"
              ? "#10b981"
              : ch === "l"
                ? "#38bdf8"
                : ch === "s" || ch === "w" || ch === "Y" || ch === "~"
                  ? "#f59e0b"
                  : ch === "e" || ch === "x" || ch === "0" || ch === "R"
                    ? "#f43f5e"
                    : theme === "clean-light"
                      ? "#e2e8f0"
                      : "#334155";
          ctx.fill();
        }
        if (verifs.length > 0) {
          const vTxt = `${verifs.length} 源交叉实测`;
          ctx.font = `700 11.5px system-ui, "PingFang SC", sans-serif`;
          ctx.fillStyle = pal.okText;
          ctx.fillText(vTxt, x + 298, curY + 11);
        }
        curY += 26;
      }

      // Protocol & Network Infra strip
      if (showProtocols) {
        let ptx = x + 20;
        const chips: string[] = [];
        if (inf.cdn) chips.push(`${inf.cdn}${inf.countryLabel ? `·${inf.countryLabel}` : ""}`);
        if (cap.responsesApi) chips.push("Codex Responses");
        if (cap.anthropicApi) chips.push("Claude原生");
        if (cap.geminiApi) chips.push("Gemini原生");
        if (cap.corsEnabled) chips.push("CORS直连");
        if (st?.topupPrice != null) chips.push(`充值 ¥${Number(st.topupPrice.toFixed(2))}=$1`);
        for (const ch of chips.slice(0, 4)) {
          ctx.font = `600 11px system-ui, "PingFang SC", sans-serif`;
          const cw = ctx.measureText(ch).width + 14;
          if (ptx + cw > x + cardW - 20) break;
          roundRect(ctx, ptx, curY, cw, 20, 5);
          ctx.fillStyle = theme === "clean-light" ? "#f1f5f9" : "rgba(148,163,184,0.14)";
          ctx.fill();
          ctx.fillStyle = pal.textSecondary;
          ctx.fillText(ch, ptx + 7, curY + 14);
          ptx += cw + 6;
        }
        curY += 28;
      }

      // Flagship Prices Box (3 rows max)
      const priceBoxH = 98;
      roundRect(ctx, x + 20, curY, cardW - 40, priceBoxH, 12);
      ctx.fillStyle = theme === "clean-light" ? "#f8fafc" : "rgba(15,23,42,0.55)";
      ctx.fill();

      const topQuotes = quotes.slice(0, 3);
      if (topQuotes.length > 0) {
        topQuotes.forEach((q, qi) => {
          const qy = curY + 26 + qi * 28;
          ctx.fillStyle = pal.textPrimary;
          ctx.font = `700 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillText(trunc(ctx, q.displayName || q.canonical, 210), x + 34, qy);

          ctx.fillStyle = pal.mutedColor;
          ctx.font = `600 12px ui-monospace, SFMono-Regular, Menlo, monospace`;
          const ioStr =
            q.inputCny != null && q.outputCny != null ? `${fmtMoney(q.inputCny)} / ${fmtMoney(q.outputCny)}` : "";
          ctx.fillText(ioStr, x + 260, qy);

          ctx.fillStyle = pal.priceColor;
          ctx.font = `800 14px system-ui, sans-serif`;
          ctx.textAlign = "right";
          ctx.fillText(`${fmtMoney(q.monthlyCny)}/月`, x + cardW - 34, qy);
          ctx.textAlign = "left";
        });
      } else {
        ctx.fillStyle = pal.mutedColor;
        ctx.font = `600 13px system-ui, "PingFang SC", sans-serif`;
        ctx.fillText("登录见价网关 / 详见站内模型广场实时报价", x + 36, curY + 54);
      }

      curY += priceBoxH + 12;

      // User's Own Live Key Test Result Strip (Privacy-safe: ZERO API keys ever printed!)
      if (showKeyBench) {
        const lt = item.vaultEntry?.lastTest;
        roundRect(ctx, x + 20, curY, cardW - 40, 36, 10);
        if (lt && lt.ok) {
          ctx.fillStyle = pal.okBg;
          ctx.fill();
          ctx.fillStyle = pal.okText;
          ctx.font = `700 12.5px system-ui, "PingFang SC", sans-serif`;
          ctx.fillText(
            trunc(
              ctx,
              `✅ 本机实测通过 · ${fmtSecZh(lt.elapsedMs)} · 模型 ${lt.returnedModel || lt.model}`,
              cardW - 64,
            ),
            x + 32,
            curY + 23,
          );
        } else if (lt && !lt.ok) {
          ctx.fillStyle = theme === "clean-light" ? "#fff1f2" : "rgba(225,29,72,0.22)";
          ctx.fill();
          ctx.fillStyle = theme === "clean-light" ? "#be123c" : "#fda4af";
          ctx.font = `700 12.5px system-ui, "PingFang SC", sans-serif`;
          ctx.fillText(
            trunc(ctx, `⚠ 本机实测异常 (HTTP ${lt.httpStatus || "超时"}) · 建议小额试水`, cardW - 64),
            x + 32,
            curY + 23,
          );
        } else {
          ctx.fillStyle = theme === "clean-light" ? "#f1f5f9" : "rgba(148,163,184,0.1)";
          ctx.fill();
          ctx.fillStyle = pal.mutedColor;
          ctx.font = `600 12px system-ui, "PingFang SC", sans-serif`;
          ctx.fillText(
            `站内直达：https://${item.domain}  ·  支持在 RelayPrice 免费测 Key 验真`,
            x + 32,
            curY + 22,
          );
        }
      }
    });

    // 4. Branded Watermark Footer with RelayPrice Logo & Auto-Redaction Notice
    const fy = H - footerH;
    ctx.fillStyle = pal.footerBg;
    ctx.fillRect(0, fy, W, footerH);
    ctx.fillStyle = pal.footerBorder;
    ctx.fillRect(0, fy, W, 1.5);

    drawBrandLogo(ctx, padX, fy + 26, 48);
    ctx.fillStyle = pal.titleColor;
    ctx.font = `800 17px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText("由 RelayPrice 实时比价库生成 · 查全网 22,320+ 中转站底价与 30 天稳定性", padX + 62, fy + 46);

    ctx.fillStyle = pal.subColor;
    ctx.font = `600 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText("官网：https://agentied.work    ·    实时库：https://relay-price-v2.pages.dev/stations", padX + 62, fy + 70);

    // Privacy Redaction Badge on Bottom-Right
    const privTxt = "🔒 已自动脱敏 · 不含任何 API Key 与钱包余额";
    ctx.font = `700 12px system-ui, "PingFang SC", sans-serif`;
    const pw = ctx.measureText(privTxt).width + 24;
    roundRect(ctx, W - padX - pw, fy + 34, pw, 34, 17);
    ctx.fillStyle = pal.okBg;
    ctx.fill();
    ctx.fillStyle = pal.okText;
    ctx.fillText(privTxt, W - padX - pw + 12, fy + 55);
  }, [cardItems, theme, headline, subtitle, recommender, showHeartbeat, showKeyBench, showProtocols]);

  useEffect(() => {
    if (!promoPoster) return;
    const t = window.setTimeout(() => drawPoster(), 60);
    return () => window.clearTimeout(t);
  }, [promoPoster, drawPoster]);

  if (!promoPoster) return null;

  const handleDownload = () => {
    drawPoster();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    a.download = `relayprice-promo-${day}.png`;
    a.href = url;
    a.click();
  };

  const handleCopyImage = async () => {
    drawPoster();
    setCopyErr(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("海报渲染失败");
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
        throw new Error("当前浏览器不支持直接复制图片，请点「下载 PNG 海报」");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopiedImg(true);
      setTimeout(() => setCopiedImg(false), 2200);
    } catch (err) {
      setCopyErr(err instanceof Error ? err.message : "复制图片失败，请直接下载 PNG");
    }
  };

  const handleCopyPromoCopy = async () => {
    const lines = [
      `【${headline.trim()}】`,
      subtitle.trim(),
      "",
      ...cardItems.map((it, idx) => {
        const st = it.detail?.station;
        const q0 = it.detail?.flagshipQuotes?.[0];
        const lt = it.vaultEntry?.lastTest;
        const parts = [
          `${idx + 1}. ${it.name}（https://${it.domain}）`,
          st?.uptime30d != null ? `30天在线 ${st.uptime30d.toFixed(1)}%` : null,
          st?.medianMs != null ? `中位响应 ${fmtSecZh(st.medianMs)}` : null,
          q0 ? `${q0.displayName} 约 ${fmtMoney(q0.monthlyCny)}/月` : null,
          lt?.ok ? `本机实测通过 ${fmtSecZh(lt.elapsedMs)}` : null,
        ].filter(Boolean);
        return parts.join(" · ");
      }),
      "",
      ...(recommender.trim() ? [recommender.trim(), ""] : []),
      "📊 完整 22,320+ 中转站实时比价 & 免费测 Key 验真：https://relay-price-v2.pages.dev/stations （RelayPrice / agentied.work）",
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedTxt(true);
      setTimeout(() => setCopiedTxt(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-3 backdrop-blur-xs"
      onClick={() => appStore.closePromoPoster()}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-xs font-black text-white shadow-xs">
              RP
            </span>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                一键生成带 RelayPrice Logo 的横评宣传海报（{cardItems.length} 家站点）
              </h3>
              <p className="text-[11px] text-slate-500">
                2× 高清 PNG · 自动带官方比价水印与隐私脱敏保护（绝不泄露你的 API Key 与余额）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => appStore.closePromoPoster()}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Left Live Canvas Preview + Right Controls */}
        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[1fr_320px]">
          <div className="overflow-y-auto bg-slate-100 p-4 dark:bg-slate-950">
            {isLoading && (
              <div className="mb-2 inline-flex items-center gap-1.5 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在拉取最新 30 天稳定性与旗舰价格…
              </div>
            )}
            <div className="overflow-hidden rounded-xl border border-slate-200/80 shadow-lg dark:border-slate-800">
              <canvas ref={canvasRef} className="block w-full" />
            </div>
          </div>

          <aside className="flex flex-col justify-between gap-4 overflow-y-auto border-t border-slate-200 bg-white p-4 lg:border-t-0 lg:border-l dark:border-slate-800 dark:bg-slate-900">
            <div className="space-y-4">
              <div>
                <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200">海报风格模板</div>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[11px] font-bold">
                  {(
                    [
                      ["dark-pro", "深色极客"],
                      ["clean-light", "清爽白底"],
                      ["promo-royal", "联推宣传"],
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTheme(id)}
                      className={`rounded-lg border py-1.5 ${
                        theme === id
                          ? "border-blue-600 bg-blue-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div>
                  <label className="text-[11px] font-bold text-slate-500">海报主标题</label>
                  <input
                    type="text"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                    maxLength={40}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-500">副标题 / 测评亮点</label>
                  <input
                    type="text"
                    value={subtitle}
                    onChange={(e) => setSubtitle(e.target.value)}
                    maxLength={60}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-500">推荐人署名 / 宣传备注（可选）</label>
                  <input
                    type="text"
                    value={recommender}
                    onChange={(e) => setRecommender(e.target.value)}
                    maxLength={40}
                    placeholder="如：@你的ID 实测推荐 · 欢迎按需自测"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="text-[11px] font-bold text-slate-500">展示维度开关</div>
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={showHeartbeat} onChange={(e) => setShowHeartbeat(e.target.checked)} className="rounded" />
                  <span>展示近 12 次心跳胶囊与多源实测</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={showProtocols} onChange={(e) => setShowProtocols(e.target.checked)} className="rounded" />
                  <span>展示线路归属与协议栈（Responses/Claude）</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={showKeyBench} onChange={(e) => setShowKeyBench(e.target.checked)} className="rounded" />
                  <span>展示本机 Key 实测速度（已脱敏）</span>
                </label>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-[11px] leading-relaxed text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                <div className="flex items-center gap-1 font-bold">
                  <ShieldCheck className="h-3.5 w-3.5" /> 隐私安全与品牌水印保护
                </div>
                <p className="mt-0.5">
                  海报纯浏览器本机绘制，自动隐藏你的 API Key 与余额，并自带 RelayPrice Logo 与比价网址，可直接发微信群、小红书、X 或 Linux.do！
                </p>
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              {copyErr && <p className="text-[11px] font-semibold text-rose-600">{copyErr}</p>}
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 py-2.5 text-xs font-extrabold text-white shadow-sm hover:from-blue-700 hover:to-indigo-700"
              >
                <Download className="h-4 w-4" /> 一键下载 2× 高清 PNG 海报
              </button>
              <button
                type="button"
                onClick={handleCopyImage}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-900 py-2 text-xs font-bold text-white hover:bg-slate-800 dark:border-slate-700 dark:bg-slate-100 dark:text-slate-900"
              >
                {copiedImg ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <ImageIcon className="h-3.5 w-3.5" />}
                {copiedImg ? "已复制图片！直接 Ctrl+V 发送" : "复制海报图片到剪贴板"}
              </button>
              <button
                type="button"
                onClick={handleCopyPromoCopy}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedTxt ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <FileText className="h-3.5 w-3.5" />}
                {copiedTxt ? "已复制宣传对比文案" : "复制配套宣传对比文案（含网址）"}
              </button>
              <div className="flex items-center justify-center gap-1 pt-0.5 text-[10.5px] text-slate-400">
                <Sparkles className="h-3 w-3 text-amber-500" /> 支持先点「并发测全部 Key」再出图，自带实测成绩
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
