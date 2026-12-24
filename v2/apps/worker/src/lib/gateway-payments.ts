import { type Env, timingSafeEqual } from "../env.js";
import { isSafePublicHttpsOrigin } from "./direct-providers.js";
import {
  type ApiWallet,
  ensureWallet,
  microToCny,
  normalizeSafeUpstreamBaseUrl,
  normalizeUsername,
  randomHex,
  toHex,
} from "./gateway-store.js";

export type PaymentProvider = "epay" | "custom_webhook";
export type EpayMode = "submit" | "mapi";
export type OnlinePayChannel = "alipay" | "wxpay";
export type PaymentOrderChannel = OnlinePayChannel | "card";
export type PaymentOrderStatus = "pending" | "paid" | "expired" | "failed" | "closed";

export const DEFAULT_PAY_MIN_CNY = 1;
export const DEFAULT_PAY_MAX_CNY = 10_000;
export const DEFAULT_PAY_PRESETS_CNY: readonly number[] = [10, 30, 50, 100, 500];
export const MAX_PENDING_ORDERS_PER_USER = 10;
export const CUSTOM_WEBHOOK_MAX_SKEW_SEC = 300;
export const ORDER_NO_RE = /^[A-Za-z0-9_-]{8,64}$/;

const VALID_ONLINE_CHANNELS = new Set<OnlinePayChannel>(["alipay", "wxpay"]);
const VALID_ORDER_STATUSES = new Set<PaymentOrderStatus>([
  "pending",
  "paid",
  "expired",
  "failed",
  "closed",
]);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;
const CLIENT_IP_RE = /^[0-9a-fA-F.:]{3,45}$/;
const textEnc = new TextEncoder();

export interface ResolvedPaymentConfig {
  provider: PaymentProvider;
  epayMode: EpayMode;
  epayConfigured: boolean;
  epayBaseUrl: string | null;
  epayPidSet: boolean;
  epayKeySet: boolean;
  customWebhookConfigured: boolean;
  webhookSecretSet: boolean;
  enabled: boolean;
  onlinePayAvailable: boolean;
  channels: OnlinePayChannel[];
  minCny: number;
  maxCny: number;
  presetsCny: number[];
  cardShopUrl: string | null;
}

export interface PaymentOrderPublicItem {
  orderNo: string;
  username: string;
  amountMicro: number;
  amountCny: number;
  payAmountFen: number;
  channel: PaymentOrderChannel;
  provider: string;
  status: PaymentOrderStatus;
  tradeNo: string | null;
  payUrl: string | null;
  qrCode: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPaymentSummary {
  config: ResolvedPaymentConfig;
  stats: {
    totalOrders: number;
    paidOrders: number;
    pendingOrders: number;
    expiredOrders: number;
    failedOrders: number;
    closedOrders: number;
    totalPaidMicro: number;
    totalPaidCny: number;
    paid24hOrders: number;
    paid24hMicro: number;
    paid24hCny: number;
  };
}

interface PaymentOrderDbRow {
  order_no: string;
  username: string;
  amount_micro: number;
  pay_amount_fen: number;
  channel: string;
  provider: string;
  status: string;
  trade_no: string | null;
  pay_url: string | null;
  qr_code: string | null;
  client_ip_hash: string | null;
  paid_at: string | null;
  expires_at: string;
  meta_json: string;
  created_at: string;
  updated_at: string;
}

// ================= PURE-TS RFC 1321 MD5 =================

const MD5_K = new Uint32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
  0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
  0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
  0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
  0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
  0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
  0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
  0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
  0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

const MD5_S = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

function wordToLittleEndianHex(word: number): string {
  let out = "";
  for (let i = 0; i < 4; i++) {
    out += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Pure TypeScript RFC 1321 MD5 returning lowercase 32-char hex.
 * Deterministic across Cloudflare Workers and Node/Vitest without non-standard Web Crypto MD5.
 */
export function md5Hex(utf8String: string): string {
  const input = textEnc.encode(utf8String);
  const origLen = input.length;
  const paddedLen = (((origLen + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[origLen] = 0x80;

  const view = new DataView(buf.buffer);
  const bitLenLow = (origLen << 3) >>> 0;
  const bitLenHigh = (origLen >>> 29) >>> 0;
  view.setUint32(paddedLen - 8, bitLenLow, true);
  view.setUint32(paddedLen - 4, bitLenHigh, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const m = new Int32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      m[j] = view.getInt32(offset + j * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }

      const temp = d;
      d = c;
      c = b;
      const shift = MD5_S[i]!;
      const sum = (a + f + (MD5_K[i]! | 0) + m[g]!) | 0;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
      a = temp;
    }

    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  return (
    wordToLittleEndianHex(a0 >>> 0) +
    wordToLittleEndianHex(b0 >>> 0) +
    wordToLittleEndianHex(c0 >>> 0) +
    wordToLittleEndianHex(d0 >>> 0)
  );
}

// ================= CANONICAL EPAY & CUSTOM WEBHOOK SIGNING =================

export function signEpayParams(params: Record<string, string>, key: string): string {
  const keys = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && typeof params[k] === "string" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = keys.map((k) => `${k}=${params[k]}`).join("&");
  return md5Hex(`${payload}${key}`);
}

export async function verifyEpaySignature(
  params: Record<string, string>,
  key: string,
): Promise<boolean> {
  const cleanKey = (key || "").trim();
  if (!cleanKey) return false;
  const signType = (params.sign_type || "").trim();
  if (signType && signType.toUpperCase() !== "MD5") {
    return false;
  }
  const provided = (params.sign || "").trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(provided)) {
    return false;
  }
  const expected = signEpayParams(params, cleanKey);
  return timingSafeEqual(provided, expected);
}

export async function computeCustomPayWebhookSignature(
  timestampSec: string | number,
  rawBody: string,
  secret: string,
): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    textEnc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    textEnc.encode(`${String(timestampSec)}.${rawBody}`),
  );
  return toHex(new Uint8Array(sig));
}

export async function verifyCustomPayWebhookSignature(input: {
  timestampHeader: string | null | undefined;
  signatureHeader: string | null | undefined;
  rawBody: string;
  secret: string;
  nowSec?: number;
  maxSkewSec?: number;
}): Promise<
  | { ok: true; timestampSec: number }
  | {
      ok: false;
      error:
        | "webhook_not_configured"
        | "invalid_timestamp"
        | "timestamp_expired"
        | "invalid_signature";
    }
> {
  const cleanSecret = (input.secret || "").trim();
  if (!cleanSecret) {
    return { ok: false, error: "webhook_not_configured" };
  }

  const tsStr = (input.timestampHeader || "").trim();
  if (!/^\d{9,12}$/.test(tsStr)) {
    return { ok: false, error: "invalid_timestamp" };
  }
  const ts = Number(tsStr);
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    return { ok: false, error: "invalid_timestamp" };
  }

  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const maxSkewSec = input.maxSkewSec ?? CUSTOM_WEBHOOK_MAX_SKEW_SEC;
  if (Math.abs(nowSec - ts) > maxSkewSec) {
    return { ok: false, error: "timestamp_expired" };
  }

  const rawSig = (input.signatureHeader || "").trim();
  const normalizedSig = rawSig.toLowerCase().startsWith("sha256=")
    ? rawSig.slice(7).trim().toLowerCase()
    : rawSig.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedSig)) {
    return { ok: false, error: "invalid_signature" };
  }

  const expected = await computeCustomPayWebhookSignature(tsStr, input.rawBody, cleanSecret);
  if (!(await timingSafeEqual(normalizedSig, expected))) {
    return { ok: false, error: "invalid_signature" };
  }

  return { ok: true, timestampSec: ts };
}

// ================= SAFE URL & INPUT SANITIZERS =================

export function sanitizeSafePublicHttpsUrl(raw: unknown, maxLen = 2048): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (!/^https:\/\//i.test(trimmed)) return null;
  if (trimmed.includes("\\")) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (parsed.username || parsed.password) return null;
  if (!isSafePublicHttpsOrigin(parsed.origin)) return null;
  return parsed.toString();
}

export function sanitizePaymentQrCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (/^https:\/\//i.test(trimmed)) {
    return sanitizeSafePublicHttpsUrl(trimmed, 512);
  }
  if (/^(?:weixin|alipays):\/\//i.test(trimmed)) {
    if (/[<>'"`\\]/.test(trimmed)) return null;
    return trimmed;
  }
  return null;
}

export function parseYuanStringToFen(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [wholeStr, fracStr = ""] = trimmed.split(".");
  const whole = Number(wholeStr);
  const frac = Number(fracStr.padEnd(2, "0"));
  const fen = whole * 100 + frac;
  return Number.isSafeInteger(fen) && fen > 0 ? fen : null;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CONTROL_CHAR_GLOBAL_RE, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function sanitizeTradeNo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

function buildOnlinePayLedgerNote(
  channel: string,
  isManual: boolean,
  customNote?: string,
): string {
  const base =
    channel === "alipay"
      ? "在线充值 · 支付宝"
      : channel === "wxpay"
        ? "在线充值 · 微信支付"
        : channel === "card"
          ? "在线充值 · 卡密"
          : "在线充值";
  if (isManual) {
    const clean = sanitizeText(customNote, 120);
    if (clean) {
      return `${base}（${clean}）`;
    }
  }
  return base;
}

function sanitizeClientIpForEpay(raw: string | undefined): string {
  const trimmed = (raw || "").trim();
  if (CLIENT_IP_RE.test(trimmed)) return trimmed;
  return "127.0.0.1";
}

function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || typeof raw !== "string") return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatUtcCompactTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}`
  );
}

export function generatePaymentOrderNo(now = new Date()): string {
  return `RP${formatUtcCompactTimestamp(now)}${randomHex(6).toUpperCase()}`;
}

// ================= RUNTIME CONFIG READER =================

function parseClampedCny(raw: string | undefined, fallback: number, min: number, max: number): number {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return Math.round(clamped * 100) / 100;
}

function parsePresetsCny(raw: string | undefined, minCny: number, maxCny: number): number[] {
  const fallback = DEFAULT_PAY_PRESETS_CNY.filter((v) => v >= minCny && v <= maxCny);
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return fallback.length > 0 ? fallback : [minCny];
  }
  const seen = new Set<number>();
  const parsed: number[] = [];
  for (const part of trimmed.split(",")) {
    const t = part.trim();
    if (!t) continue;
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) continue;
    const rounded = Math.round(n * 100) / 100;
    if (rounded < minCny || rounded > maxCny) continue;
    if (!seen.has(rounded)) {
      seen.add(rounded);
      parsed.push(rounded);
    }
    if (parsed.length >= 10) break;
  }
  if (parsed.length > 0) return parsed;
  return fallback.length > 0 ? fallback : [minCny];
}

/**
 * Resolves sanitized payment gateway configuration from Worker `Env`.
 * NEVER returns raw secrets (`PAY_EPAY_KEY`, `PAY_WEBHOOK_SECRET`, or raw `PAY_EPAY_PID`).
 */
export function resolvePaymentConfig(env: Env): ResolvedPaymentConfig {
  const rawProvider = (env.PAY_PROVIDER || "").trim().toLowerCase();
  const provider: PaymentProvider =
    rawProvider === "custom_webhook" ? "custom_webhook" : "epay";

  const rawMode = (env.PAY_EPAY_MODE || "").trim().toLowerCase();
  const epayMode: EpayMode = rawMode === "mapi" ? "mapi" : "submit";

  const epayBaseUrl = normalizeSafeUpstreamBaseUrl(env.PAY_EPAY_URL);
  const pid = (env.PAY_EPAY_PID || "").trim();
  const key = (env.PAY_EPAY_KEY || "").trim();
  const epayPidSet = Boolean(pid && !CONTROL_CHAR_RE.test(pid) && pid.length <= 128);
  const epayKeySet = Boolean(key && !CONTROL_CHAR_RE.test(key) && key.length <= 256);

  const epayConfigured = Boolean(epayBaseUrl && epayPidSet && epayKeySet);

  const webhookSecret = (env.PAY_WEBHOOK_SECRET || "").trim();
  const webhookSecretSet = Boolean(webhookSecret && !CONTROL_CHAR_RE.test(webhookSecret));
  const customWebhookConfigured = Boolean(webhookSecretSet && provider === "custom_webhook");

  let channels: OnlinePayChannel[] = [];
  if (epayConfigured) {
    const rawChannels = (env.PAY_CHANNELS || "").trim();
    if (!rawChannels) {
      channels = ["alipay", "wxpay"];
    } else {
      const seen = new Set<OnlinePayChannel>();
      for (const token of rawChannels.split(",")) {
        const ch = token.trim().toLowerCase() as OnlinePayChannel;
        if (VALID_ONLINE_CHANNELS.has(ch) && !seen.has(ch)) {
          seen.add(ch);
          channels.push(ch);
        }
      }
    }
  }

  const onlinePayAvailable = epayConfigured && channels.length > 0;
  const enabled = onlinePayAvailable;

  const minCny = parseClampedCny(env.PAY_MIN_CNY, DEFAULT_PAY_MIN_CNY, 1, 1000);
  const maxCny = parseClampedCny(env.PAY_MAX_CNY, DEFAULT_PAY_MAX_CNY, minCny, 100_000);
  const presetsCny = parsePresetsCny(env.PAY_PRESETS_CNY, minCny, maxCny);
  const cardShopUrl = sanitizeSafePublicHttpsUrl(env.PAY_CARD_SHOP_URL, 512);

  return {
    provider,
    epayMode,
    epayConfigured,
    epayBaseUrl,
    epayPidSet,
    epayKeySet,
    customWebhookConfigured,
    webhookSecretSet,
    enabled,
    onlinePayAvailable,
    channels,
    minCny,
    maxCny,
    presetsCny,
    cardShopUrl,
  };
}

// ================= ROW MAPPERS =================

function normalizeOrderStatus(raw: string): PaymentOrderStatus {
  return VALID_ORDER_STATUSES.has(raw as PaymentOrderStatus)
    ? (raw as PaymentOrderStatus)
    : "pending";
}

function normalizeOrderChannel(raw: string): PaymentOrderChannel {
  if (raw === "alipay" || raw === "wxpay" || raw === "card") return raw;
  return "alipay";
}

function mapPaymentOrderRow(row: PaymentOrderDbRow, nowMs = Date.now()): PaymentOrderPublicItem {
  const amountMicro = Math.max(0, Math.trunc(Number(row.amount_micro) || 0));
  const payAmountFen = Math.max(0, Math.trunc(Number(row.pay_amount_fen) || 0));
  let status = normalizeOrderStatus(row.status);
  if (status === "pending") {
    const expMs = parseSqliteUtcMs(row.expires_at);
    if (expMs > 0 && expMs <= nowMs) {
      status = "expired";
    }
  }
  return {
    orderNo: row.order_no,
    username: row.username,
    amountMicro,
    amountCny: microToCny(amountMicro),
    payAmountFen,
    channel: normalizeOrderChannel(row.channel),
    provider: row.provider || "epay",
    status,
    tradeNo: row.trade_no ?? null,
    payUrl: row.pay_url ?? null,
    qrCode: row.qr_code ?? null,
    paidAt: row.paid_at ?? null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ================= ORDER LIFECYCLE =================

export async function createUserPaymentOrder(
  db: D1Database,
  env: Env,
  username: string,
  rawBody: unknown,
  opts: { publicOrigin: string; clientIpHash?: string; clientIp?: string },
): Promise<
  | { ok: true; order: PaymentOrderPublicItem }
  | { ok: false; error: string; message: string; status: 400 | 403 | 409 | 429 | 502 | 503 }
> {
  const cfg = resolvePaymentConfig(env);
  if (!cfg.enabled || !cfg.epayBaseUrl) {
    return {
      ok: false,
      error: "payment_not_configured",
      message: "在线支付渠道正在接入中，暂请使用充值码或联系客服充值",
      status: 503,
    };
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const body = rawBody as Record<string, unknown>;

  const rawChannel = typeof body.channel === "string" ? body.channel.trim().toLowerCase() : "";
  if (
    !VALID_ONLINE_CHANNELS.has(rawChannel as OnlinePayChannel) ||
    !cfg.channels.includes(rawChannel as OnlinePayChannel)
  ) {
    return {
      ok: false,
      error: "invalid_channel",
      message: "所选支付方式暂不可用，请切换其他支付方式",
      status: 400,
    };
  }
  const channel = rawChannel as OnlinePayChannel;

  const rawAmount = body.amountCny;
  let payAmountFen: number | null = null;
  if (typeof rawAmount === "string") {
    payAmountFen = parseYuanStringToFen(rawAmount);
  } else if (typeof rawAmount === "number") {
    if (
      Number.isFinite(rawAmount) &&
      rawAmount > 0 &&
      Math.round(rawAmount * 100) / 100 === rawAmount
    ) {
      const fen = Math.round(rawAmount * 100);
      if (Number.isSafeInteger(fen) && fen > 0) {
        payAmountFen = fen;
      }
    }
  }

  const minFen = Math.round(cfg.minCny * 100);
  const maxFen = Math.round(cfg.maxCny * 100);
  if (payAmountFen === null || payAmountFen < minFen || payAmountFen > maxFen) {
    return {
      ok: false,
      error: "invalid_amount",
      message: `充值金额需在 ¥${cfg.minCny} ~ ¥${cfg.maxCny} 之间，最多保留两位小数`,
      status: 400,
    };
  }

  const amountMicro = payAmountFen * 10_000;
  if (amountMicro <= 0) {
    return { ok: false, error: "invalid_amount", message: "充值金额无效", status: 400 };
  }

  const uname = normalizeUsername(username);
  const wallet = await ensureWallet(db, uname);
  if (wallet.status === "frozen") {
    return {
      ok: false,
      error: "wallet_frozen",
      message: "账号钱包已被冻结，暂无法发起在线充值",
      status: 403,
    };
  }

  const pendingRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM api_payment_orders
       WHERE username = ?
         AND status = 'pending'
         AND datetime(expires_at) > datetime('now')`,
    )
    .bind(uname)
    .first<{ cnt: number }>();

  if ((Number(pendingRow?.cnt) || 0) >= MAX_PENDING_ORDERS_PER_USER) {
    return {
      ok: false,
      error: "too_many_pending_orders",
      message: "待支付订单过多，请先完成或关闭现有订单后再试",
      status: 429,
    };
  }

  const orderNo = generatePaymentOrderNo();
  const clientIpHash = opts.clientIpHash ? opts.clientIpHash.slice(0, 64) : null;
  const initialMeta = JSON.stringify({ mode: cfg.epayMode });

  await db
    .prepare(
      `INSERT INTO api_payment_orders (
         order_no, username, amount_micro, pay_amount_fen, channel, provider,
         status, client_ip_hash, expires_at, meta_json
       ) VALUES (?, ?, ?, ?, ?, 'epay', 'pending', ?, datetime('now', '+30 minutes'), ?)`,
    )
    .bind(orderNo, uname, amountMicro, payAmountFen, channel, clientIpHash, initialMeta)
    .run();

  const pid = (env.PAY_EPAY_PID || "").trim();
  const key = (env.PAY_EPAY_KEY || "").trim();
  const publicOrigin = opts.publicOrigin.replace(/\/+$/, "");
  const moneyStr = (payAmountFen / 100).toFixed(2);
  const notifyUrl = `${publicOrigin}/api/v1/gateway/pay/notify/epay`;
  const returnUrl = `${publicOrigin}/api?pay_order=${encodeURIComponent(orderNo)}`;
  const productName = "中转雷达 API 充值";

  let payUrl: string | null = null;
  let qrCode: string | null = null;
  let tradeNo: string | null = null;

  const markOrderFailed = async (reason: string) => {
    try {
      await db
        .prepare(
          `UPDATE api_payment_orders
           SET status = 'failed',
               meta_json = ?,
               updated_at = datetime('now')
           WHERE order_no = ? AND status = 'pending'`,
        )
        .bind(JSON.stringify({ mode: cfg.epayMode, failReason: reason }), orderNo)
        .run();
    } catch {
      // best-effort status transition
    }
  };

  if (cfg.epayMode === "submit") {
    const signParams: Record<string, string> = {
      pid,
      type: channel,
      out_trade_no: orderNo,
      notify_url: notifyUrl,
      return_url: returnUrl,
      name: productName,
      money: moneyStr,
    };
    const sign = signEpayParams(signParams, key);
    const qs = new URLSearchParams({
      ...signParams,
      sign,
      sign_type: "MD5",
    });
    payUrl = `${cfg.epayBaseUrl}/submit.php?${qs.toString()}`;
  } else {
    const signParams: Record<string, string> = {
      pid,
      type: channel,
      out_trade_no: orderNo,
      notify_url: notifyUrl,
      return_url: returnUrl,
      name: productName,
      money: moneyStr,
      clientip: sanitizeClientIpForEpay(opts.clientIp),
      device: "pc",
    };
    const sign = signEpayParams(signParams, key);
    const form = new URLSearchParams({
      ...signParams,
      sign,
      sign_type: "MD5",
    });

    let mapiData: Record<string, unknown> | null = null;
    try {
      const res = await fetch(`${cfg.epayBaseUrl}/mapi.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!res.ok) {
        await markOrderFailed(`http_${res.status}`);
        return {
          ok: false,
          error: "payment_gateway_error",
          message: "支付网关暂时不可用，请稍后重试或使用充值码",
          status: 502,
        };
      }
      const parsed = (await res.json()) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        await markOrderFailed("invalid_json");
        return {
          ok: false,
          error: "payment_gateway_error",
          message: "支付网关返回格式异常，请稍后重试",
          status: 502,
        };
      }
      mapiData = parsed as Record<string, unknown>;
    } catch {
      await markOrderFailed("network_error");
      return {
        ok: false,
        error: "payment_gateway_error",
        message: "支付网关连接超时或异常，请稍后重试",
        status: 502,
      };
    }

    const code = mapiData.code;
    if (code !== 1 && code !== "1") {
      await markOrderFailed("gateway_rejected");
      return {
        ok: false,
        error: "payment_gateway_error",
        message: "支付网关下单失败，请稍后重试或联系客服",
        status: 502,
      };
    }

    const rawPayUrl = mapiData.payurl;
    if (rawPayUrl !== undefined && rawPayUrl !== null && String(rawPayUrl).trim() !== "") {
      const safePayUrl = sanitizeSafePublicHttpsUrl(rawPayUrl, 2048);
      if (!safePayUrl) {
        await markOrderFailed("unsafe_pay_url");
        return {
          ok: false,
          error: "payment_gateway_error",
          message: "支付网关返回不安全的跳转链接，已拦截",
          status: 502,
        };
      }
      payUrl = safePayUrl;
    }

    const rawQrCode = mapiData.qrcode;
    if (rawQrCode !== undefined && rawQrCode !== null && String(rawQrCode).trim() !== "") {
      const safeQr = sanitizePaymentQrCode(rawQrCode);
      if (!safeQr) {
        await markOrderFailed("unsafe_qr_code");
        return {
          ok: false,
          error: "payment_gateway_error",
          message: "支付网关返回异常二维码数据，已拦截",
          status: 502,
        };
      }
      qrCode = safeQr;
    }

    if (!payUrl && !qrCode) {
      await markOrderFailed("missing_checkout_target");
      return {
        ok: false,
        error: "payment_gateway_error",
        message: "支付网关未返回有效的支付链接或二维码",
        status: 502,
      };
    }

    tradeNo = sanitizeTradeNo(mapiData.trade_no);
  }

  try {
    await db
      .prepare(
        `UPDATE api_payment_orders
         SET pay_url = ?,
             qr_code = ?,
             trade_no = COALESCE(?, trade_no),
             updated_at = datetime('now')
         WHERE order_no = ?`,
      )
      .bind(payUrl, qrCode, tradeNo, orderNo)
      .run();
  } catch {
    await markOrderFailed("order_update_failed");
    return {
      ok: false,
      error: "payment_gateway_error",
      message: "创建支付订单状态保存失败，请重试",
      status: 502,
    };
  }

  const saved = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE order_no = ?
       LIMIT 1`,
    )
    .bind(orderNo)
    .first<PaymentOrderDbRow>();

  if (!saved) {
    return {
      ok: false,
      error: "payment_gateway_error",
      message: "支付订单读取失败",
      status: 502,
    };
  }

  return { ok: true, order: mapPaymentOrderRow(saved) };
}

// ================= ATOMIC IDEMPOTENT SETTLEMENT =================

export async function settlePaymentOrderAtomically(
  db: D1Database,
  input: {
    orderNo: string;
    provider: string;
    tradeNo: string;
    expectedPayAmountFen: number;
    note?: string;
  },
): Promise<
  | {
      ok: true;
      alreadyPaid: boolean;
      order: PaymentOrderPublicItem;
      wallet: ApiWallet;
    }
  | { ok: false; error: string; message: string; status: 400 | 404 | 409 }
> {
  const orderNo = (input.orderNo || "").trim();
  if (!orderNo || !ORDER_NO_RE.test(orderNo)) {
    return { ok: false, error: "order_not_found", message: "订单不存在", status: 404 };
  }

  const expectedFen = Math.trunc(Number(input.expectedPayAmountFen));
  if (!Number.isSafeInteger(expectedFen) || expectedFen <= 0) {
    return { ok: false, error: "amount_mismatch", message: "支付金额无效", status: 400 };
  }

  const normalizedProvider = (input.provider || "").trim().toLowerCase();
  const isManual = normalizedProvider === "manual";
  const cleanTradeNo = sanitizeTradeNo(input.tradeNo);

  if (!isManual && !cleanTradeNo) {
    return { ok: false, error: "invalid_trade_no", message: "支付流水号无效", status: 400 };
  }

  const existing = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE order_no = ?
       LIMIT 1`,
    )
    .bind(orderNo)
    .first<PaymentOrderDbRow>();

  if (!existing) {
    return { ok: false, error: "order_not_found", message: "订单不存在", status: 404 };
  }

  if (!isManual && existing.provider !== normalizedProvider) {
    return {
      ok: false,
      error: "provider_mismatch",
      message: "支付渠道与订单不匹配",
      status: 409,
    };
  }

  if (Math.trunc(Number(existing.pay_amount_fen)) !== expectedFen) {
    return { ok: false, error: "amount_mismatch", message: "实付金额与订单金额不一致", status: 400 };
  }

  if (!isManual && existing.trade_no && existing.trade_no !== cleanTradeNo) {
    return {
      ok: false,
      error: "trade_no_mismatch",
      message: "支付流水号与原订单不匹配",
      status: 409,
    };
  }

  if (existing.status === "paid") {
    const wallet = await ensureWallet(db, existing.username);
    return { ok: true, alreadyPaid: true, order: mapPaymentOrderRow(existing), wallet };
  }

  if (existing.status === "closed" || existing.status === "failed") {
    return {
      ok: false,
      error: "order_not_payable",
      message: "该订单已关闭或已失效，无法入账",
      status: 409,
    };
  }

  const amountMicro = Math.trunc(Number(existing.amount_micro));
  const ledgerNote = buildOnlinePayLedgerNote(existing.channel, isManual, input.note);
  const claimId = randomHex(8);

  // Single-transaction atomic settlement: mark order paid + ensure wallet + credit wallet + insert ledger
  // inside ONE db.batch() so a crash between marking 'paid' and crediting wallet is impossible.
  const claimOrderStmt = isManual
    ? db
        .prepare(
          `UPDATE api_payment_orders
           SET status = 'paid',
               trade_no = COALESCE(trade_no, ?),
               paid_at = datetime('now'),
               meta_json = json_set(
                 CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END,
                 '$.claim',
                 ?
               ),
               updated_at = datetime('now')
           WHERE order_no = ?
             AND status IN ('pending', 'expired')
             AND pay_amount_fen = ?`,
        )
        .bind(cleanTradeNo, claimId, orderNo, expectedFen)
    : db
        .prepare(
          `UPDATE api_payment_orders
           SET status = 'paid',
               trade_no = COALESCE(trade_no, ?),
               paid_at = datetime('now'),
               meta_json = json_set(
                 CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END,
                 '$.claim',
                 ?
               ),
               updated_at = datetime('now')
           WHERE order_no = ?
             AND provider = ?
             AND status IN ('pending', 'expired')
             AND pay_amount_fen = ?
             AND (trade_no IS NULL OR trade_no = ?)`,
        )
        .bind(cleanTradeNo, claimId, orderNo, normalizedProvider, expectedFen, cleanTradeNo);

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch([
      claimOrderStmt,
      db
        .prepare(
          `INSERT OR IGNORE INTO api_wallets (username)
           SELECT ?
           WHERE EXISTS (
             SELECT 1 FROM api_payment_orders
             WHERE order_no = ? AND status = 'paid' AND json_extract(meta_json, '$.claim') = ?
           )`,
        )
        .bind(existing.username, orderNo, claimId),
      db
        .prepare(
          `UPDATE api_wallets
           SET balance_micro = balance_micro + ?,
               total_recharged_micro = total_recharged_micro + ?,
               updated_at = datetime('now')
           WHERE username = ?
             AND EXISTS (
               SELECT 1 FROM api_payment_orders
               WHERE order_no = ? AND status = 'paid' AND json_extract(meta_json, '$.claim') = ?
             )`,
        )
        .bind(amountMicro, amountMicro, existing.username, orderNo, claimId),
      db
        .prepare(
          `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
           SELECT ?, 'online_pay', ?, balance_micro, ?, ?
           FROM api_wallets
           WHERE username = ?
             AND EXISTS (
               SELECT 1 FROM api_payment_orders
               WHERE order_no = ? AND status = 'paid' AND json_extract(meta_json, '$.claim') = ?
             )`,
        )
        .bind(existing.username, amountMicro, orderNo, ledgerNote, existing.username, orderNo, claimId),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? "");
    if (/UNIQUE constraint failed/i.test(msg) && /api_payment_orders|trade_no/i.test(msg)) {
      return {
        ok: false,
        error: "trade_no_conflict",
        message: "支付流水号已被其他订单使用",
        status: 409,
      };
    }
    throw err;
  }

  const claimChanges = Number(batchResults[0]?.meta?.changes ?? 0);
  if (claimChanges !== 1) {
    const latest = await db
      .prepare(
        `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
                status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
                expires_at, meta_json, created_at, updated_at
         FROM api_payment_orders
         WHERE order_no = ?
         LIMIT 1`,
      )
      .bind(orderNo)
      .first<PaymentOrderDbRow>();

    if (
      latest &&
      latest.status === "paid" &&
      Math.trunc(Number(latest.pay_amount_fen)) === expectedFen &&
      (isManual ||
        (latest.provider === normalizedProvider &&
          (!latest.trade_no || latest.trade_no === cleanTradeNo)))
    ) {
      const wallet = await ensureWallet(db, latest.username);
      return { ok: true, alreadyPaid: true, order: mapPaymentOrderRow(latest), wallet };
    }
    return {
      ok: false,
      error: "order_state_conflict",
      message: "订单状态发生并发变更，无法入账",
      status: 409,
    };
  }

  const [updatedRow, wallet] = await Promise.all([
    db
      .prepare(
        `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
                status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
                expires_at, meta_json, created_at, updated_at
         FROM api_payment_orders
         WHERE order_no = ?
         LIMIT 1`,
      )
      .bind(orderNo)
      .first<PaymentOrderDbRow>(),
    ensureWallet(db, existing.username),
  ]);

  return {
    ok: true,
    alreadyPaid: false,
    order: mapPaymentOrderRow(
      updatedRow ?? {
        ...existing,
        status: "paid",
        trade_no: cleanTradeNo ?? existing.trade_no,
      },
    ),
    wallet,
  };
}

// ================= QUERIES & CLOSE =================

export async function listUserPaymentOrders(
  db: D1Database,
  username: string,
  limit = 20,
): Promise<PaymentOrderPublicItem[]> {
  const uname = normalizeUsername(username);
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const res = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE username = ?
       ORDER BY created_at DESC, order_no DESC
       LIMIT ?`,
    )
    .bind(uname, safeLimit)
    .all<PaymentOrderDbRow>();

  const nowMs = Date.now();
  return (res.results ?? []).map((row) => mapPaymentOrderRow(row, nowMs));
}

export async function getUserPaymentOrder(
  db: D1Database,
  username: string,
  orderNo: string,
): Promise<PaymentOrderPublicItem | null> {
  const uname = normalizeUsername(username);
  const cleanOrderNo = orderNo.trim();
  if (!cleanOrderNo || !ORDER_NO_RE.test(cleanOrderNo)) return null;

  const row = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE order_no = ? AND username = ?
       LIMIT 1`,
    )
    .bind(cleanOrderNo, uname)
    .first<PaymentOrderDbRow>();

  return row ? mapPaymentOrderRow(row) : null;
}

export async function getPaymentOrderByNo(
  db: D1Database,
  orderNo: string,
): Promise<PaymentOrderPublicItem | null> {
  const cleanOrderNo = orderNo.trim();
  if (!cleanOrderNo || !ORDER_NO_RE.test(cleanOrderNo)) return null;

  const row = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE order_no = ?
       LIMIT 1`,
    )
    .bind(cleanOrderNo)
    .first<PaymentOrderDbRow>();

  return row ? mapPaymentOrderRow(row) : null;
}

export async function closeUserPaymentOrder(
  db: D1Database,
  username: string,
  orderNo: string,
): Promise<
  | { ok: true; order: PaymentOrderPublicItem }
  | { ok: false; error: string; message: string; status: 404 | 409 }
> {
  const uname = normalizeUsername(username);
  const cleanOrderNo = orderNo.trim();
  if (!cleanOrderNo || !ORDER_NO_RE.test(cleanOrderNo)) {
    return { ok: false, error: "order_not_found", message: "未找到该充值订单", status: 404 };
  }

  const existing = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       WHERE order_no = ? AND username = ?
       LIMIT 1`,
    )
    .bind(cleanOrderNo, uname)
    .first<PaymentOrderDbRow>();

  if (!existing) {
    return { ok: false, error: "order_not_found", message: "未找到该充值订单", status: 404 };
  }

  if (existing.status !== "pending") {
    return {
      ok: false,
      error: "order_not_closable",
      message: "仅待支付订单可以关闭",
      status: 409,
    };
  }

  const expMs = parseSqliteUtcMs(existing.expires_at);
  if (expMs > 0 && expMs <= Date.now()) {
    return {
      ok: false,
      error: "order_not_closable",
      message: "订单已过期，无法关闭",
      status: 409,
    };
  }

  const res = await db
    .prepare(
      `UPDATE api_payment_orders
       SET status = 'closed',
           updated_at = datetime('now')
       WHERE order_no = ?
         AND username = ?
         AND status = 'pending'
         AND datetime(expires_at) > datetime('now')`,
    )
    .bind(cleanOrderNo, uname)
    .run();

  if (Number(res.meta?.changes ?? 0) !== 1) {
    return {
      ok: false,
      error: "order_not_closable",
      message: "订单状态已变化，无法关闭",
      status: 409,
    };
  }

  const updated = await getUserPaymentOrder(db, uname, cleanOrderNo);
  return {
    ok: true,
    order: updated ?? mapPaymentOrderRow({ ...existing, status: "closed" }),
  };
}

export async function listAdminPaymentOrders(
  db: D1Database,
  opts?: { status?: string; username?: string; limit?: number },
): Promise<PaymentOrderPublicItem[]> {
  const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 50)));
  const where: string[] = [];
  const params: unknown[] = [];

  const rawStatus = (opts?.status || "").trim().toLowerCase();
  if (rawStatus === "pending") {
    where.push("status = 'pending' AND datetime(expires_at) > datetime('now')");
  } else if (rawStatus === "expired") {
    where.push("(status = 'expired' OR (status = 'pending' AND datetime(expires_at) <= datetime('now')))");
  } else if (rawStatus && VALID_ORDER_STATUSES.has(rawStatus as PaymentOrderStatus)) {
    where.push("status = ?");
    params.push(rawStatus);
  }

  const rawUsername = (opts?.username || "").trim().toLowerCase();
  if (rawUsername) {
    where.push("username = ?");
    params.push(rawUsername);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await db
    .prepare(
      `SELECT order_no, username, amount_micro, pay_amount_fen, channel, provider,
              status, trade_no, pay_url, qr_code, client_ip_hash, paid_at,
              expires_at, meta_json, created_at, updated_at
       FROM api_payment_orders
       ${whereSql}
       ORDER BY created_at DESC, order_no DESC
       LIMIT ?`,
    )
    .bind(...params, limit)
    .all<PaymentOrderDbRow>();

  const nowMs = Date.now();
  return (res.results ?? []).map((row) => mapPaymentOrderRow(row, nowMs));
}

export async function getAdminPaymentSummary(
  db: D1Database,
  env: Env,
): Promise<AdminPaymentSummary> {
  const config = resolvePaymentConfig(env);
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS total_orders,
         SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid_orders,
         SUM(CASE WHEN status = 'pending' AND datetime(expires_at) > datetime('now') THEN 1 ELSE 0 END) AS pending_orders,
         SUM(CASE WHEN status = 'expired' OR (status = 'pending' AND datetime(expires_at) <= datetime('now')) THEN 1 ELSE 0 END) AS expired_orders,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_orders,
         SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_orders,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_micro ELSE 0 END), 0) AS total_paid_micro,
         SUM(CASE WHEN status = 'paid' AND paid_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) AS paid_24h_orders,
         COALESCE(SUM(CASE WHEN status = 'paid' AND paid_at >= datetime('now', '-24 hours') THEN amount_micro ELSE 0 END), 0) AS paid_24h_micro
       FROM api_payment_orders`,
    )
    .first<{
      total_orders: number;
      paid_orders: number;
      pending_orders: number;
      expired_orders: number;
      failed_orders: number;
      closed_orders: number;
      total_paid_micro: number;
      paid_24h_orders: number;
      paid_24h_micro: number;
    }>();

  const totalPaidMicro = Math.max(0, Math.trunc(Number(row?.total_paid_micro) || 0));
  const paid24hMicro = Math.max(0, Math.trunc(Number(row?.paid_24h_micro) || 0));

  return {
    config,
    stats: {
      totalOrders: Math.max(0, Math.trunc(Number(row?.total_orders) || 0)),
      paidOrders: Math.max(0, Math.trunc(Number(row?.paid_orders) || 0)),
      pendingOrders: Math.max(0, Math.trunc(Number(row?.pending_orders) || 0)),
      expiredOrders: Math.max(0, Math.trunc(Number(row?.expired_orders) || 0)),
      failedOrders: Math.max(0, Math.trunc(Number(row?.failed_orders) || 0)),
      closedOrders: Math.max(0, Math.trunc(Number(row?.closed_orders) || 0)),
      totalPaidMicro,
      totalPaidCny: microToCny(totalPaidMicro),
      paid24hOrders: Math.max(0, Math.trunc(Number(row?.paid_24h_orders) || 0)),
      paid24hMicro,
      paid24hCny: microToCny(paid24hMicro),
    },
  };
}
