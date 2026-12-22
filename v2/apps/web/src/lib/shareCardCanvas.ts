/**
 * Blank-canvas PNG share card renderers (1200×630).
 *
 * Strictly renders sanitized public data onto a fresh canvas — NEVER screenshots DOM,
 * password vaults, balances, API keys, or user desktop surfaces.
 */

export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 630;

const FONT_SANS =
  'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

export type SiteHealthSourceTag = "公开监测" | "站长送测" | "社区观察" | "实付已核";

export interface SiteHealthShareCardInput {
  displayName: string;
  /** Masked domain or opaque public token label ONLY — never a secret or unmasked private host. */
  safeHostLabel: string;
  uptime30d: number | null;
  peakUptime?: number | null;
  modelCount: number | null;
  sourceTag: SiteHealthSourceTag;
  snapshotDate: string;
  publicUrl: string;
}

export interface VerifyResultShareCardInput {
  siteLabel: string;
  model: string;
  protocol: string;
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number | null;
  ttftMs?: number | null;
  toolOk?: boolean | null;
  cacheHit?: boolean | null;
  checkedAt: string;
}

export interface PriceCompareShareCardRow {
  siteLabel: string;
  unitPriceText: string;
  uptimeText: string;
  note?: string | null;
}

export interface PriceCompareShareCardInput {
  title: string;
  rows: ReadonlyArray<PriceCompareShareCardRow>;
  snapshotDate: string;
}

export type CopyClipboardResult = { ok: true } | { ok: false; reason: string };

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function drawBrandLogo(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
): void {
  ctx.save();
  roundRect(ctx, x, y, size, size, size * 0.24);
  ctx.fillStyle = "#0f172a";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 ${Math.round(size * 0.46)}px ${FONT_SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("RP", x + size / 2, y + size / 2 + 0.5);
  ctx.restore();
}

/**
 * Copies a rendered canvas PNG to the system clipboard with strictly honest status reporting.
 * Never claims success when ClipboardItem or clipboard permissions fail.
 */
export async function copyCanvasToClipboard(canvas: HTMLCanvasElement): Promise<CopyClipboardResult> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return { ok: false, reason: "当前浏览器不支持直接复制图片，请点击「下载 PNG」" };
  }

  let blob: Blob | null = null;
  try {
    blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/png");
    });
  } catch {
    blob = null;
  }
  if (!blob) {
    return { ok: false, reason: "图片编码失败，请点击「下载 PNG」" };
  }

  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return { ok: true };
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") {
      return { ok: false, reason: "浏览器拒绝了剪贴板写入权限，请点击「下载 PNG」" };
    }
    return { ok: false, reason: "复制图片失败，请改用「下载 PNG」保存" };
  }
}

/**
 * Triggers a clean browser PNG download for a blank-canvas share card.
 */
export function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string): boolean {
  const safeBase = filename
    .replace(/\.png$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const finalName = `${safeBase || "relayprice-card"}.png`;

  try {
    if (typeof canvas.toBlob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.download = finalName;
        a.href = url;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/png");
      return true;
    }
    const a = document.createElement("a");
    a.download = finalName;
    a.href = canvas.toDataURL("image/png");
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}

function cleanText(raw: string | null | undefined, maxLen = 96): string {
  if (!raw || typeof raw !== "string") return "";
  const stripped = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(stripped).slice(0, maxLen).join("");
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${chars.slice(0, mid).join("")}…`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${chars.slice(0, lo).join("")}…` : "…";
}

function prepareCanvas(targetCanvas?: HTMLCanvasElement | null): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = targetCanvas ?? document.createElement("canvas");
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = SHARE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context is unavailable");
  }
  ctx.clearRect(0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT);
  return { canvas, ctx };
}

function drawCardShell(ctx: CanvasRenderingContext2D, accentColor: string): void {
  // Crisp pure-white flat editorial canvas with hairline outer border and top semantic bar.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT);

  ctx.fillStyle = accentColor;
  ctx.fillRect(0, 0, SHARE_CARD_WIDTH, 6);

  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, SHARE_CARD_WIDTH - 2, SHARE_CARD_HEIGHT - 2);
}

function drawHairline(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.save();
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x1, y1 + 0.5);
  ctx.lineTo(x2, y2 + 0.5);
  ctx.stroke();
  ctx.restore();
}

function drawVerticalHairline(ctx: CanvasRenderingContext2D, x: number, y1: number, y2: number): void {
  ctx.save();
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 0.5, y1);
  ctx.lineTo(x + 0.5, y2);
  ctx.stroke();
  ctx.restore();
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  rightX: number,
  centerY: number,
  palette: { bg: string; border: string; fg: string },
): number {
  ctx.save();
  ctx.font = `600 16px ${FONT_SANS}`;
  const textW = ctx.measureText(text).width;
  const padX = 14;
  const w = Math.ceil(textW + padX * 2);
  const h = 32;
  const x = rightX - w;
  const y = centerY - h / 2;

  roundRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = palette.bg;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + w / 2, centerY + 0.5);
  ctx.restore();
  return x;
}

function drawCardHeader(
  ctx: CanvasRenderingContext2D,
  sectionTitle: string,
  badgeText: string,
  badgePalette: { bg: string; border: string; fg: string },
  dateText: string,
): void {
  const padX = 64;
  drawBrandLogo(ctx, padX, 46, 38);

  ctx.fillStyle = "#0f172a";
  ctx.font = `700 21px ${FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("中转雷达", padX + 52, 65);

  drawVerticalHairline(ctx, padX + 150, 52, 78);

  ctx.fillStyle = "#64748b";
  ctx.font = `500 18px ${FONT_SANS}`;
  ctx.fillText(sectionTitle, padX + 168, 65);

  const rightEdge = SHARE_CARD_WIDTH - padX;
  let pillRight = rightEdge;
  const safeDate = cleanText(dateText, 32);
  if (safeDate) {
    ctx.fillStyle = "#64748b";
    ctx.font = `500 16px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(safeDate, rightEdge, 65);
    pillRight = rightEdge - ctx.measureText(safeDate).width - 18;
  }

  if (badgeText) {
    drawPill(ctx, badgeText, pillRight, 65, badgePalette);
  }

  drawHairline(ctx, padX, 110, SHARE_CARD_WIDTH - padX, 110);
}

function drawCardFooter(ctx: CanvasRenderingContext2D, leftText: string, rightText?: string): void {
  const padX = 64;
  drawHairline(ctx, padX, 552, SHARE_CARD_WIDTH - padX, 552);

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = "#64748b";
  ctx.font = `500 16px ${FONT_SANS}`;
  ctx.fillText(leftText, padX, 588);

  if (rightText) {
    ctx.textAlign = "right";
    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 15px ${FONT_MONO}`;
    ctx.fillText(fitText(ctx, rightText, 380), SHARE_CARD_WIDTH - padX, 588);
  }
}

function resolveUptimeColor(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return "#64748b";
  if (rate >= 95) return "#059669";
  if (rate >= 85) return "#d97706";
  return "#e11d48";
}

function resolveSourceTagStyle(tag: SiteHealthSourceTag): {
  bg: string;
  border: string;
  fg: string;
  accent: string;
} {
  switch (tag) {
    case "实付已核":
      return { bg: "#ecfdf5", border: "#a7f3d0", fg: "#047857", accent: "#10b981" };
    case "站长送测":
      return { bg: "#eff6ff", border: "#bfdbfe", fg: "#1d4ed8", accent: "#2563eb" };
    case "社区观察":
      return { bg: "#fffbeb", border: "#fde68a", fg: "#b45309", accent: "#d97706" };
    case "公开监测":
    default:
      return { bg: "#f8fafc", border: "#cbd5e1", fg: "#334155", accent: "#334155" };
  }
}

function formatPctDisplay(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "待采样";
  const clamped = Math.max(0, Math.min(100, val));
  return `${clamped >= 99.95 ? "100" : Math.round(clamped)}%`;
}

function formatPublicUrlDisplay(rawUrl: string): string {
  const cleaned = cleanText(rawUrl, 120);
  if (!cleaned) return "agentied.work";
  if (cleaned.startsWith("/")) return `agentied.work${cleaned}`;
  return cleaned.replace(/^https?:\/\//i, "");
}

/**
 * 1. Blank-canvas Site Health Share Card (1200×630).
 */
export function renderSiteHealthShareCard(
  input: SiteHealthShareCardInput,
  targetCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const { canvas, ctx } = prepareCanvas(targetCanvas);
  const padX = 64;
  const contentW = SHARE_CARD_WIDTH - padX * 2;

  const sourcePalette = resolveSourceTagStyle(input.sourceTag);
  const topAccent =
    input.sourceTag === "站长送测"
      ? "#2563eb"
      : input.uptime30d != null && Number.isFinite(input.uptime30d)
        ? resolveUptimeColor(input.uptime30d)
        : sourcePalette.accent;

  drawCardShell(ctx, topAccent);
  drawCardHeader(ctx, "站点健康档案", input.sourceTag, sourcePalette, input.snapshotDate);

  // Station identity block
  const safeName = cleanText(input.displayName, 48) || "未命名站点";
  const safeHost = cleanText(input.safeHostLabel, 64) || "已脱敏站点";

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 44px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, safeName, contentW), padX, 186);

  ctx.fillStyle = "#64748b";
  ctx.font = `500 22px ${FONT_MONO}`;
  ctx.fillText(fitText(ctx, safeHost, contentW), padX, 228);

  // 3-column hairline KPI strip
  const kpiTop = 268;
  const kpiBottom = 456;
  drawHairline(ctx, padX, kpiTop, SHARE_CARD_WIDTH - padX, kpiTop);
  drawHairline(ctx, padX, kpiBottom, SHARE_CARD_WIDTH - padX, kpiBottom);

  const colW = Math.floor(contentW / 3);
  const kpis = [
    {
      label: "30 天可达率",
      value: formatPctDisplay(input.uptime30d),
      color: resolveUptimeColor(input.uptime30d),
      sub: input.uptime30d != null && Number.isFinite(input.uptime30d) ? "公开持续巡检" : "持续采样中",
    },
    {
      label: "晚高峰可达（20–24点）",
      value: formatPctDisplay(input.peakUptime),
      color: resolveUptimeColor(input.peakUptime),
      sub: input.peakUptime != null && Number.isFinite(input.peakUptime) ? "北京时间晚间窗口" : "暂缺晚高峰样本",
    },
    {
      label: "公开收录模型",
      value:
        input.modelCount != null && Number.isFinite(input.modelCount) && input.modelCount > 0
          ? `${Math.round(input.modelCount)} 款`
          : "待核对",
      color: "#0f172a",
      sub: "以站点实时目录为准",
    },
  ] as const;

  kpis.forEach((kpi, idx) => {
    const colX = padX + idx * colW;
    if (idx > 0) {
      drawVerticalHairline(ctx, colX, kpiTop + 20, kpiBottom - 20);
    }
    const textX = idx === 0 ? colX : colX + 32;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    ctx.fillStyle = "#64748b";
    ctx.font = `500 17px ${FONT_SANS}`;
    ctx.fillText(kpi.label, textX, kpiTop + 44);

    ctx.fillStyle = kpi.color;
    ctx.font = `700 54px ${FONT_MONO}`;
    ctx.fillText(fitText(ctx, kpi.value, colW - 44), textX, kpiTop + 116);

    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 15px ${FONT_SANS}`;
    ctx.fillText(kpi.sub, textX, kpiTop + 156);
  });

  // Public archive link strip
  const publicUrlDisplay = formatPublicUrlDisplay(input.publicUrl);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#64748b";
  ctx.font = `600 16px ${FONT_SANS}`;
  ctx.fillText("独立档案", padX, 504);

  ctx.fillStyle = "#1e293b";
  ctx.font = `500 18px ${FONT_MONO}`;
  ctx.fillText(fitText(ctx, publicUrlDisplay, contentW - 104), padX + 92, 504);

  drawCardFooter(
    ctx,
    "快照仅供参考 · 不含未核实承诺 · agentied.work",
    cleanText(input.snapshotDate, 32),
  );

  return canvas;
}

/**
 * 2. Blank-canvas Disposable Verify Result Share Card (1200×630).
 */
export function renderVerifyResultShareCard(
  input: VerifyResultShareCardInput,
  targetCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const { canvas, ctx } = prepareCanvas(targetCanvas);
  const padX = 64;
  const contentW = SHARE_CARD_WIDTH - padX * 2;

  const statusAccent = input.ok ? "#10b981" : "#e11d48";
  const statusPalette = input.ok
    ? { bg: "#ecfdf5", border: "#a7f3d0", fg: "#047857" }
    : { bg: "#fff1f2", border: "#fecdd3", fg: "#be123c" };

  drawCardShell(ctx, statusAccent);
  drawCardHeader(
    ctx,
    "单次实测结果",
    input.ok ? "连通通过" : "请求异常",
    statusPalette,
    input.checkedAt,
  );

  const safeSite = cleanText(input.siteLabel, 52) || "目标站点";
  const safeModel = cleanText(input.model, 64) || "未指定模型";
  const safeProto = cleanText(input.protocol, 24) || "openai";
  const protoLabel =
    safeProto.toLowerCase() === "anthropic"
      ? "Anthropic 协议"
      : safeProto.toLowerCase() === "openai"
        ? "OpenAI 协议"
        : safeProto;

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 40px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, safeSite, contentW), padX, 184);

  ctx.fillStyle = "#334155";
  ctx.font = `600 22px ${FONT_MONO}`;
  const modelDisplay = fitText(ctx, safeModel, contentW - 220);
  ctx.fillText(modelDisplay, padX, 228);

  const modelW = ctx.measureText(modelDisplay).width;
  drawPill(ctx, protoLabel, Math.min(SHARE_CARD_WIDTH - padX, padX + modelW + 178), 220, {
    bg: "#f8fafc",
    border: "#cbd5e1",
    fg: "#475569",
  });

  // 5-column hairline metric strip
  const stripTop = 274;
  const stripBottom = 468;
  drawHairline(ctx, padX, stripTop, SHARE_CARD_WIDTH - padX, stripTop);
  drawHairline(ctx, padX, stripBottom, SHARE_CARD_WIDTH - padX, stripBottom);

  const formatBoolCell = (val: boolean | null | undefined, yesText: string, noText: string) => {
    if (val === true) return { text: yesText, color: "#059669" };
    if (val === false) return { text: noText, color: "#e11d48" };
    return { text: "未测", color: "#94a3b8" };
  };

  const toolCell = formatBoolCell(input.toolOk, "通过", "未通过");
  const cacheCell = formatBoolCell(input.cacheHit, "命中", "未命中");

  const metrics = [
    {
      label: "HTTP 状态",
      value: input.httpStatus != null && input.httpStatus > 0 ? String(input.httpStatus) : "无响应",
      color: input.ok ? "#059669" : "#e11d48",
    },
    {
      label: "总耗时",
      value: input.elapsedMs != null && Number.isFinite(input.elapsedMs) ? `${Math.round(input.elapsedMs)}ms` : "—",
      color: "#0f172a",
    },
    {
      label: "首字延迟 TTFT",
      value: input.ttftMs != null && Number.isFinite(input.ttftMs) ? `${Math.round(input.ttftMs)}ms` : "未测",
      color: input.ttftMs != null ? "#0f172a" : "#94a3b8",
    },
    {
      label: "工具调用",
      value: toolCell.text,
      color: toolCell.color,
    },
    {
      label: "缓存命中",
      value: cacheCell.text,
      color: cacheCell.color,
    },
  ] as const;

  const colW = Math.floor(contentW / metrics.length);
  metrics.forEach((m, idx) => {
    const colX = padX + idx * colW;
    if (idx > 0) {
      drawVerticalHairline(ctx, colX, stripTop + 22, stripBottom - 22);
    }
    const textX = idx === 0 ? colX : colX + 24;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    ctx.fillStyle = "#64748b";
    ctx.font = `500 16px ${FONT_SANS}`;
    ctx.fillText(m.label, textX, stripTop + 52);

    ctx.fillStyle = m.color;
    ctx.font = `700 34px ${FONT_MONO}`;
    ctx.fillText(fitText(ctx, m.value, colW - 32), textX, stripTop + 124);
  });

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#64748b";
  ctx.font = `500 16px ${FONT_SANS}`;
  ctx.fillText("实测时间", padX, 510);

  ctx.fillStyle = "#1e293b";
  ctx.font = `500 17px ${FONT_MONO}`;
  ctx.fillText(cleanText(input.checkedAt, 48) || "—", padX + 92, 510);

  drawCardFooter(ctx, "脱敏单次实测快照 · 不含 Key 与余额 · agentied.work");

  return canvas;
}

/**
 * 3. Blank-canvas Public Price-Compare Snapshot Card (1200×630).
 */
export function renderPriceCompareShareCard(
  input: PriceCompareShareCardInput,
  targetCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const { canvas, ctx } = prepareCanvas(targetCanvas);
  const padX = 64;
  const contentW = SHARE_CARD_WIDTH - padX * 2;

  drawCardShell(ctx, "#0f172a");
  drawCardHeader(
    ctx,
    "公开比价快照",
    "公开报价",
    { bg: "#f8fafc", border: "#cbd5e1", fg: "#334155" },
    input.snapshotDate,
  );

  const safeTitle = cleanText(input.title, 64) || "模型公开单价对比";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 34px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, safeTitle, contentW), padX, 174);

  // Table header
  const tableTop = 204;
  const headerH = 40;
  const rowH = 58;
  const visibleRows = input.rows.slice(0, 5);

  const colSiteX = padX;
  const colPriceX = padX + 350;
  const colUptimeX = padX + 670;
  const colNoteX = padX + 835;

  drawHairline(ctx, padX, tableTop, SHARE_CARD_WIDTH - padX, tableTop);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(padX, tableTop + 1, contentW, headerH - 1);
  drawHairline(ctx, padX, tableTop + headerH, SHARE_CARD_WIDTH - padX, tableTop + headerH);

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = "#64748b";
  ctx.font = `600 15px ${FONT_SANS}`;
  const headerMidY = tableTop + headerH / 2;
  ctx.fillText("站点", colSiteX + 8, headerMidY);
  ctx.fillText("公开单价", colPriceX, headerMidY);
  ctx.fillText("30 天可达", colUptimeX, headerMidY);
  ctx.fillText("说明", colNoteX, headerMidY);

  if (visibleRows.length === 0) {
    ctx.textAlign = "center";
    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 18px ${FONT_SANS}`;
    ctx.fillText("暂无可展示的公开报价行", SHARE_CARD_WIDTH / 2, tableTop + headerH + 120);
  } else {
    visibleRows.forEach((row, idx) => {
      const yTop = tableTop + headerH + idx * rowH;
      const yMid = yTop + rowH / 2;
      if (idx > 0) {
        drawHairline(ctx, padX, yTop, SHARE_CARD_WIDTH - padX, yTop);
      }

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";

      ctx.fillStyle = "#0f172a";
      ctx.font = `600 18px ${FONT_SANS}`;
      ctx.fillText(fitText(ctx, cleanText(row.siteLabel, 40) || "—", 326), colSiteX + 8, yMid);

      ctx.fillStyle = "#0f172a";
      ctx.font = `700 18px ${FONT_MONO}`;
      ctx.fillText(fitText(ctx, cleanText(row.unitPriceText, 36) || "—", 304), colPriceX, yMid);

      const uptimeStr = cleanText(row.uptimeText, 24) || "—";
      const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(uptimeStr);
      const pctNum = pctMatch ? Number(pctMatch[1]) : null;
      ctx.fillStyle = pctNum != null ? resolveUptimeColor(pctNum) : "#475569";
      ctx.font = `600 17px ${FONT_MONO}`;
      ctx.fillText(fitText(ctx, uptimeStr, 150), colUptimeX, yMid);

      ctx.fillStyle = "#64748b";
      ctx.font = `500 16px ${FONT_SANS}`;
      ctx.fillText(fitText(ctx, cleanText(row.note ?? "", 36) || "—", SHARE_CARD_WIDTH - padX - colNoteX - 8), colNoteX, yMid);
    });
    const tableEndY = tableTop + headerH + visibleRows.length * rowH;
    drawHairline(ctx, padX, tableEndY, SHARE_CARD_WIDTH - padX, tableEndY);
  }

  drawCardFooter(ctx, "公开报价快照 · agentied.work", cleanText(input.snapshotDate, 32));

  return canvas;
}
