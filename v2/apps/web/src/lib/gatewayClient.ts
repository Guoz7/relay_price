const API_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) || "/api/v1").replace(/\/+$/, "");
const GATEWAY_BASE = `${API_BASE}/gateway`;
const AUTH_TOKEN_LS_KEY = "rc_v2_auth_token";

export class GatewayApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "gateway_error") {
    super(message);
    this.name = "GatewayApiError";
    this.status = status;
    this.code = code;
  }
}

export type GatewayModelFamily =
  | "DeepSeek"
  | "Claude"
  | "GPT"
  | "Gemini"
  | "Qwen"
  | "GLM"
  | "Kimi"
  | "MiniMax"
  | "Grok"
  | "Doubao"
  | "Llama"
  | "Mistral"
  | "Other";

export type GatewayModelSupplyStatus = "available" | "recruiting";

export type GatewayRoutingProfile = "balanced" | "verified" | "economy" | "stable" | "fast";

export type GatewayOverallStatus = "healthy" | "degraded";

export interface GatewayFreeCampaign {
  id: string;
  modelId: string;
  modelDisplayName: string;
  dailyCalls: number;
  dailyTokens: number;
  remainingPercent: number;
  resetNote: string;
  endsAt: string;
}

export interface GatewayApiEndpoint {
  id: string;
  label: string;
  baseUrl: string;
  rootUrl: string;
  recommended?: boolean;
}

export interface GatewayModelLongContextTier {
  thresholdTokens: number;
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  cacheWriteCnyPerM: number | null;
}

export type GatewayModelHeartbeatBucket = "ok" | "slow" | "fail";

export interface GatewayModelTelemetry {
  calls24h: number;
  successRate24hPct: number | null;
  avgTtftMs24h: number | null;
  cacheHitRate7dPct: number | null;
  recentBuckets: GatewayModelHeartbeatBucket[];
  activeRouteCount: number;
}

export interface GatewayModelMarketBenchmark {
  stationCount: number;
  medianMonthlyCny: number | null;
  selfMonthlyCny: number | null;
  savingsVsMedianPct: number | null;
}

export interface GatewayMarketSummary {
  totalIndexedStations: number;
  pricedStations: number;
  verifiedStations: number;
  flaggedStations: number;
  anomalyQuotes: number;
}

export interface GatewayCatalogModel {
  id: string;
  displayName: string;
  family: GatewayModelFamily;
  supplyStatus?: GatewayModelSupplyStatus;
  recruitNote?: string | null;
  protocols: string[];
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  cacheWriteCnyPerM?: number | null;
  officialInputCnyPerM: number | null;
  officialOutputCnyPerM?: number | null;
  longContextTier?: GatewayModelLongContextTier | null;
  contextWindow: number;
  description: string;
  sortOrder: number;
  telemetry?: GatewayModelTelemetry | null;
  marketBenchmark?: GatewayModelMarketBenchmark | null;
}

export type GatewayOnlinePayChannel = "alipay" | "wxpay";
export type GatewayPayChannel = "alipay" | "wxpay" | "card";
export type GatewayPayOrderStatus = "pending" | "paid" | "expired" | "failed" | "closed";

export interface GatewayRechargeNotice {
  supportQq?: string;
  cardShopUrl?: string | null;
  onlinePayAvailable?: boolean;
  channels?: GatewayOnlinePayChannel[];
  presetsCny?: number[];
  minCny?: number;
  maxCny?: number;
}

export interface GatewayCatalogResponse {
  ok: true;
  brandName: string;
  baseUrl: string;
  anthropicBaseUrl: string;
  billingUnit: "CNY";
  multiChannelActive?: boolean;
  marketSummary?: GatewayMarketSummary | null;
  models: GatewayCatalogModel[];
  rechargeNotice?: GatewayRechargeNotice;
  freeCampaign?: GatewayFreeCampaign | null;
  apiEndpoints?: GatewayApiEndpoint[];
}

export interface GatewayFreeQuotaCampaign {
  id: string;
  modelId: string;
  modelDisplayName: string;
  dailyCalls: number;
  dailyTokens: number;
  remainingPercent: number;
  endsAt: string;
  resetNote?: string;
}

export interface GatewayFreeQuotaResponse {
  ok: true;
  bjDay: string;
  campaign: GatewayFreeQuotaCampaign | null;
  dailyCallsUsed: number;
  dailyCallsRemaining: number;
  dailyAttemptsUsed: number;
  dailyAttemptsLimit: number;
  dailyTokensUsed: number;
  dailyTokensLimit: number;
  bonusTokensRemaining: number;
  hasActiveKey: boolean;
}

export interface GatewayStatusResponse {
  ok: true;
  overall: GatewayOverallStatus;
  updatedAt: string;
  successRate24hPct: number | null;
  avgTtftMs24h: number | null;
  activeModelCount: number;
  endpoints: GatewayApiEndpoint[];
}

export interface GatewayStatusProbeResult {
  status: GatewayStatusResponse;
  rttMs: number;
}

export interface GatewayPaymentOrder {
  orderNo: string;
  amountCny: number;
  payAmountFen: number;
  channel: GatewayPayChannel;
  status: GatewayPayOrderStatus;
  payUrl: string | null;
  qrCode: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface CreateGatewayPayOrderInput {
  amountCny: number;
  channel: GatewayOnlinePayChannel;
}

export interface CreateGatewayPayOrderResponse {
  ok: true;
  order: GatewayPaymentOrder;
}

export interface GatewayPayOrdersResponse {
  ok: true;
  orders: GatewayPaymentOrder[];
}

export interface GatewayPayOrderDetailResponse {
  ok: true;
  order: GatewayPaymentOrder;
  walletBalanceCny: number;
}

export interface CloseGatewayPayOrderResponse {
  ok: true;
  order: GatewayPaymentOrder;
}

export interface GatewayWallet {
  balanceMicro: number;
  balanceCny: number;
  usedMicro: number;
  usedCny: number;
  totalRechargedMicro: number;
  totalRechargedCny: number;
  requestCount: number;
  status: "active" | "frozen";
}

export interface GatewayAccountResponse {
  ok: true;
  username: string;
  wallet: GatewayWallet;
}

export interface GatewayRedeemResponse {
  ok: true;
  creditedCny: number;
  balanceCny: number;
  codeHint: string;
}

export interface GatewayKeyItem {
  id: number;
  name: string;
  keyPrefix: string;
  status: "active" | "disabled";
  unlimitedQuota: boolean;
  quotaLimitCny: number;
  usedCny: number;
  allowedModels: string[] | null;
  routingProfile?: GatewayRoutingProfile;
  maxPriceMultiplier?: number | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface GatewayKeysResponse {
  ok: true;
  keys: GatewayKeyItem[];
}

export interface CreateGatewayKeyInput {
  name: string;
  unlimitedQuota: boolean;
  quotaLimitCny?: number;
  allowedModels?: string[] | null;
  routingProfile?: GatewayRoutingProfile;
  maxPriceMultiplier?: number | null;
}

export interface CreateGatewayKeyResponse {
  ok: true;
  apiKey: string;
  key: GatewayKeyItem;
}

export interface UpdateGatewayKeyInput {
  status?: "active" | "disabled";
  name?: string;
  unlimitedQuota?: boolean;
  quotaLimitCny?: number;
  routingProfile?: GatewayRoutingProfile;
  maxPriceMultiplier?: number | null;
}

export interface UpdateGatewayKeyResponse {
  ok: true;
  key: GatewayKeyItem;
}

export interface DeleteGatewayKeyResponse {
  ok: true;
  id: number;
}

export interface GatewayUsageLog {
  id: number;
  requestId: string;
  keyId: number | null;
  modelId: string;
  endpoint: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  isFreeTrial?: boolean;
  costCny: number;
  latencyMs: number;
  httpStatus: number;
  errorCode: string | null;
  createdAt: string;
}

export interface GatewayLedgerItem {
  id: number;
  kind: string;
  deltaCny: number;
  balanceAfterCny: number;
  refId: string | null;
  note: string | null;
  createdAt: string;
}

export interface GatewayUsageResponse {
  ok: true;
  logs: GatewayUsageLog[];
  ledger: GatewayLedgerItem[];
}

interface RawGatewayEnvelope {
  ok?: unknown;
  error?: unknown;
  message?: unknown;
}

let sessionPingInflight: Promise<void> | null = null;

async function ensureEdgeSession(): Promise<void> {
  if (!sessionPingInflight) {
    sessionPingInflight = fetch(`${API_BASE}/session/ping`, {
      method: "GET",
      credentials: "same-origin",
      headers: { "X-RP-Client": "web-v2" },
    })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        sessionPingInflight = null;
      });
  }
  return sessionPingInflight;
}

function readMainAuthToken(explicit?: string | null): string | null {
  if (typeof explicit === "string") {
    const trimmed = explicit.trim();
    return trimmed || null;
  }
  if (explicit === null) return null;
  try {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(AUTH_TOKEN_LS_KEY) : null;
    return stored && stored.trim() ? stored.trim() : null;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fallbackErrorMessage(code: string, status: number): string {
  if (code === "unauthorized" || code === "unauthenticated" || code === "invalid_token" || status === 401) {
    return "登录状态已失效，请重新登录中转雷达账号";
  }
  if (code === "wallet_frozen") {
    return "当前余额账户已冻结，请联系客服处理";
  }
  if (code === "invalid_code" || code === "code_not_found") {
    return "充值码无效，请核对后重试";
  }
  if (code === "code_already_used" || code === "code_redeemed") {
    return "该充值码已被使用";
  }
  if (code === "code_expired") {
    return "该充值码已过期";
  }
  if (code === "key_limit_reached") {
    return "API 密钥数量已达上限，请先删除不用的密钥";
  }
  if (code === "key_not_found") {
    return "该密钥不存在或已被删除";
  }
  if (code === "payment_not_configured") {
    return "微信 / 支付宝收款通道接入中，请先使用充值码或联系客服充值";
  }
  if (code === "invalid_amount" || code === "amount_out_of_range") {
    return "充值金额超出允许范围，请重新输入";
  }
  if (code === "invalid_channel" || code === "channel_unavailable") {
    return "当前所选支付方式暂不可用，请切换其他方式";
  }
  if (code === "order_not_found") {
    return "未找到该充值订单";
  }
  if (code === "order_already_paid") {
    return "该订单已完成支付并到账";
  }
  if (code === "order_expired") {
    return "该充值订单已过期，请重新发起充值";
  }
  if (code === "order_closed" || code === "order_not_pending" || code === "order_not_closable") {
    return "该订单当前状态无法执行此操作";
  }
  if (code === "too_many_pending_orders") {
    return "待支付订单过多，请先完成或取消已有待支付订单";
  }
  if (code === "payment_gateway_error" || code === "payment_create_failed") {
    return "下单失败，请稍后重试";
  }
  if (code === "free_quota_exhausted") {
    return "今日免费试跑额度已用完，北京时间次日 0 点重置，或充值后继续调用";
  }
  if (code === "price_guard_triggered") {
    return "当前模型单价超出该密钥设置的限价保护倍数，可调高倍数或调整路线偏好";
  }
  if (code === "rate_limited" || status === 429) {
    return "操作过于频繁，请稍后再试";
  }
  if (status === 504) {
    return "请求超时，请稍后重试";
  }
  if (status >= 500) {
    return `服务暂时不可用 (${status})，请稍后重试`;
  }
  return `请求失败 (${status})`;
}

async function gatewayRequest<T extends { ok: true }>(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    noStore?: boolean;
    authToken?: string | null;
    includeAuth?: boolean;
  },
  retried = false,
): Promise<T> {
  const method = options?.method ?? "GET";
  const headers = new Headers({
    Accept: "application/json",
    "X-RP-Client": "web-v2",
  });

  if (options?.includeAuth !== false) {
    const token = readMainAuthToken(options?.authToken);
    if (token) {
      headers.set("X-RP-Auth", token);
    }
  }

  let serializedBody: string | undefined;
  if (options?.body !== undefined) {
    headers.set("Content-Type", "application/json");
    serializedBody = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(`${GATEWAY_BASE}${path}`, {
      method,
      credentials: "same-origin",
      cache: options?.noStore ? "no-store" : undefined,
      headers,
      body: serializedBody,
    });
  } catch (networkErr) {
    // Only auto-retry idempotent GET requests once on transient network hiccup.
    if (!retried && method === "GET") {
      await new Promise((r) => setTimeout(r, 280));
      return gatewayRequest<T>(path, options, true);
    }
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || "");
    const friendly =
      /failed to fetch|load failed|networkerror|network request failed/i.test(rawMsg)
        ? "网络连接暂时中断，请检查网络后重试"
        : rawMsg || "网络请求失败，请稍后重试";
    throw new GatewayApiError(friendly, 0, "network_error");
  }

  const raw = await res.json().catch(() => null);
  const data = isPlainObject(raw) ? (raw as T & RawGatewayEnvelope) : null;

  if (
    !retried &&
    res.status === 403 &&
    data &&
    (data.error === "session_required" || data.error === "session_expired")
  ) {
    await ensureEdgeSession();
    return gatewayRequest<T>(path, options, true);
  }

  if (!res.ok || !data || data.ok !== true) {
    const code =
      (data && typeof data.error === "string" && data.error.trim()) ||
      (!res.ok ? `http_${res.status}` : "invalid_response");
    const rawMessage =
      data && typeof data.message === "string" && data.message.trim() ? data.message.trim() : "";
    const message =
      rawMessage ||
      (code === "invalid_response" ? "服务返回格式异常，请稍后重试" : fallbackErrorMessage(code, res.status));
    throw new GatewayApiError(message, res.status, code);
  }

  return data as T;
}

/**
 * Copies text to clipboard and honestly reports success/failure.
 * Always scrubs and removes any temporary textarea element in finally.
 */
export async function copyTextHonestly(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below when Clipboard API is unavailable or blocked.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.value = "";
    textarea.remove();
  }
}

const VALID_ROUTING_PROFILES = new Set<GatewayRoutingProfile>([
  "balanced",
  "verified",
  "economy",
  "stable",
  "fast",
]);

export function normalizeRoutingProfile(raw: unknown): GatewayRoutingProfile {
  if (typeof raw === "string") {
    const trimmed = raw.trim().toLowerCase() as GatewayRoutingProfile;
    if (VALID_ROUTING_PROFILES.has(trimmed)) return trimmed;
  }
  return "balanced";
}

function toFiniteNumberOrNull(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

function toNonNegativeNumber(raw: unknown, fallback = 0): number {
  const n = toFiniteNumberOrNull(raw);
  return n != null && n >= 0 ? n : fallback;
}

function toPositiveNumberOrNull(raw: unknown): number | null {
  const n = toFiniteNumberOrNull(raw);
  return n != null && n > 0 ? n : null;
}

function parseGatewayEndpoint(raw: unknown): GatewayApiEndpoint | null {
  if (!isPlainObject(raw)) return null;
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const rootUrl = typeof raw.rootUrl === "string" ? raw.rootUrl.trim() : "";
  if (!baseUrl && !rootUrl) return null;
  const id =
    (typeof raw.id === "string" && raw.id.trim()) ||
    baseUrl ||
    rootUrl;
  const label =
    (typeof raw.label === "string" && raw.label.trim()) ||
    "主线路";
  return {
    id,
    label,
    baseUrl: baseUrl || `${rootUrl.replace(/\/+$/, "")}/v1`,
    rootUrl: rootUrl || baseUrl.replace(/\/v1\/?$/i, "").replace(/\/+$/, ""),
    recommended: raw.recommended === true ? true : undefined,
  };
}

function parseGatewayEndpointList(raw: unknown): GatewayApiEndpoint[] {
  if (!Array.isArray(raw)) return [];
  const list: GatewayApiEndpoint[] = [];
  for (const item of raw) {
    const parsed = parseGatewayEndpoint(item);
    if (parsed) list.push(parsed);
  }
  return list;
}

function parseGatewayFreeCampaign(raw: unknown): GatewayFreeCampaign | null {
  if (!isPlainObject(raw)) return null;
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  const dailyCalls = toNonNegativeNumber(raw.dailyCalls, 0);
  if (!modelId || dailyCalls <= 0) return null;
  return {
    id: (typeof raw.id === "string" && raw.id.trim()) || modelId,
    modelId,
    modelDisplayName:
      (typeof raw.modelDisplayName === "string" && raw.modelDisplayName.trim()) || modelId,
    dailyCalls: Math.floor(dailyCalls),
    dailyTokens: Math.floor(toNonNegativeNumber(raw.dailyTokens, 0)),
    remainingPercent: Math.max(0, Math.min(100, toNonNegativeNumber(raw.remainingPercent, 0))),
    resetNote:
      (typeof raw.resetNote === "string" && raw.resetNote.trim()) || "北京时间 0 点重置",
    endsAt: typeof raw.endsAt === "string" ? raw.endsAt.trim() : "",
  };
}

function normalizeGatewayCatalogModel(raw: GatewayCatalogModel): GatewayCatalogModel {
  return {
    ...raw,
    cacheReadCnyPerM: toFiniteNumberOrNull(raw.cacheReadCnyPerM),
    cacheWriteCnyPerM: toFiniteNumberOrNull(raw.cacheWriteCnyPerM),
    officialInputCnyPerM: toFiniteNumberOrNull(raw.officialInputCnyPerM),
    officialOutputCnyPerM: toFiniteNumberOrNull(raw.officialOutputCnyPerM),
  };
}

function normalizeGatewayKeyItem(raw: GatewayKeyItem): GatewayKeyItem {
  return {
    ...raw,
    routingProfile: normalizeRoutingProfile(raw.routingProfile),
    maxPriceMultiplier: toPositiveNumberOrNull(raw.maxPriceMultiplier),
  };
}

function normalizeGatewayUsageLog(raw: GatewayUsageLog): GatewayUsageLog {
  return {
    ...raw,
    isFreeTrial: raw.isFreeTrial === true,
    cacheWriteTokens: toNonNegativeNumber(raw.cacheWriteTokens, 0),
  };
}

function normalizeGatewayStatusResponse(
  raw: Partial<GatewayStatusResponse> | Record<string, unknown>,
): GatewayStatusResponse {
  const overall: GatewayOverallStatus =
    raw.overall === "degraded" ? "degraded" : "healthy";
  const rate = toFiniteNumberOrNull(raw.successRate24hPct);
  const ttft = toFiniteNumberOrNull(raw.avgTtftMs24h);
  return {
    ok: true,
    overall,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.trim() : "",
    successRate24hPct: rate != null && rate >= 0 ? Math.min(100, rate) : null,
    avgTtftMs24h: ttft != null && ttft > 0 ? ttft : null,
    activeModelCount: Math.floor(toNonNegativeNumber(raw.activeModelCount, 0)),
    endpoints: parseGatewayEndpointList(raw.endpoints),
  };
}

function normalizeGatewayFreeQuotaResponse(raw: GatewayFreeQuotaResponse): GatewayFreeQuotaResponse {
  const parsedCampaign = parseGatewayFreeCampaign(raw.campaign);
  return {
    ok: true,
    bjDay: typeof raw.bjDay === "string" ? raw.bjDay.trim() : "",
    campaign: parsedCampaign
      ? {
          id: parsedCampaign.id,
          modelId: parsedCampaign.modelId,
          modelDisplayName: parsedCampaign.modelDisplayName,
          dailyCalls: parsedCampaign.dailyCalls,
          dailyTokens: parsedCampaign.dailyTokens,
          remainingPercent: parsedCampaign.remainingPercent,
          endsAt: parsedCampaign.endsAt,
          resetNote: parsedCampaign.resetNote,
        }
      : null,
    dailyCallsUsed: Math.floor(toNonNegativeNumber(raw.dailyCallsUsed, 0)),
    dailyCallsRemaining: Math.floor(toNonNegativeNumber(raw.dailyCallsRemaining, 0)),
    dailyAttemptsUsed: Math.floor(toNonNegativeNumber(raw.dailyAttemptsUsed, 0)),
    dailyAttemptsLimit: Math.floor(toNonNegativeNumber(raw.dailyAttemptsLimit, 0)),
    dailyTokensUsed: Math.floor(toNonNegativeNumber(raw.dailyTokensUsed, 0)),
    dailyTokensLimit: Math.floor(toNonNegativeNumber(raw.dailyTokensLimit, 0)),
    bonusTokensRemaining: Math.floor(toNonNegativeNumber(raw.bonusTokensRemaining, 0)),
    hasActiveKey: raw.hasActiveKey === true,
  };
}

export async function fetchGatewayCatalog(): Promise<GatewayCatalogResponse> {
  const res = await gatewayRequest<GatewayCatalogResponse>("/catalog", {
    includeAuth: false,
  });
  const endpoints = parseGatewayEndpointList(res.apiEndpoints);
  return {
    ...res,
    multiChannelActive: res.multiChannelActive === true,
    models: Array.isArray(res.models) ? res.models.map(normalizeGatewayCatalogModel) : [],
    freeCampaign: parseGatewayFreeCampaign(res.freeCampaign),
    apiEndpoints: endpoints.length > 0 ? endpoints : undefined,
  };
}

export async function fetchGatewayFreeQuota(
  authToken?: string | null,
): Promise<GatewayFreeQuotaResponse> {
  const res = await gatewayRequest<GatewayFreeQuotaResponse>("/free-quota", {
    noStore: true,
    authToken,
  });
  return normalizeGatewayFreeQuotaResponse(res);
}

export async function fetchGatewayStatus(): Promise<GatewayStatusResponse> {
  const res = await gatewayRequest<GatewayStatusResponse>("/status", {
    includeAuth: false,
    noStore: true,
  });
  return normalizeGatewayStatusResponse(res);
}

/**
 * Executes a fresh uncached GET /api/v1/gateway/status and measures real browser RTT in ms.
 */
export async function probeGatewayStatus(retried = false): Promise<GatewayStatusProbeResult> {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  let res: Response;
  try {
    res = await fetch(`${GATEWAY_BASE}/status`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "X-RP-Client": "web-v2",
      },
    });
  } catch (networkErr) {
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || "");
    const friendly =
      /failed to fetch|load failed|networkerror|network request failed/i.test(rawMsg)
        ? "网络连接暂时中断，请检查网络后重试"
        : rawMsg || "测速请求失败，请稍后重试";
    throw new GatewayApiError(friendly, 0, "network_error");
  }
  const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
  const raw = await res.json().catch(() => null);
  const data = isPlainObject(raw) ? raw : null;

  if (
    !retried &&
    res.status === 403 &&
    data &&
    (data.error === "session_required" || data.error === "session_expired")
  ) {
    await ensureEdgeSession();
    return probeGatewayStatus(true);
  }

  if (!res.ok || !data || data.ok !== true) {
    const code =
      (data && typeof data.error === "string" && data.error.trim()) ||
      (!res.ok ? `http_${res.status}` : "invalid_response");
    const rawMessage =
      data && typeof data.message === "string" && data.message.trim() ? data.message.trim() : "";
    const message =
      rawMessage ||
      (code === "invalid_response" ? "状态接口返回格式异常" : fallbackErrorMessage(code, res.status));
    throw new GatewayApiError(message, res.status, code);
  }

  return {
    status: normalizeGatewayStatusResponse(data),
    rttMs: Math.max(1, Math.round(elapsed)),
  };
}

export function fetchGatewayAccount(authToken?: string | null): Promise<GatewayAccountResponse> {
  return gatewayRequest<GatewayAccountResponse>("/account", {
    noStore: true,
    authToken,
  });
}

export function redeemGatewayCode(
  code: string,
  authToken?: string | null,
): Promise<GatewayRedeemResponse> {
  return gatewayRequest<GatewayRedeemResponse>("/redeem", {
    method: "POST",
    body: { code: code.trim() },
    noStore: true,
    authToken,
  });
}

export async function fetchGatewayKeys(authToken?: string | null): Promise<GatewayKeysResponse> {
  const res = await gatewayRequest<GatewayKeysResponse>("/keys", {
    noStore: true,
    authToken,
  });
  return {
    ok: true,
    keys: Array.isArray(res.keys) ? res.keys.map(normalizeGatewayKeyItem) : [],
  };
}

export async function createGatewayKey(
  input: CreateGatewayKeyInput,
  authToken?: string | null,
): Promise<CreateGatewayKeyResponse> {
  const body: CreateGatewayKeyInput = {
    name: input.name.trim(),
    unlimitedQuota: input.unlimitedQuota,
  };
  if (!input.unlimitedQuota && input.quotaLimitCny != null) {
    body.quotaLimitCny = input.quotaLimitCny;
  }
  if (input.allowedModels !== undefined) {
    body.allowedModels = input.allowedModels;
  }
  if (input.routingProfile !== undefined) {
    body.routingProfile = input.routingProfile;
  }
  if (input.maxPriceMultiplier !== undefined) {
    body.maxPriceMultiplier = input.maxPriceMultiplier;
  }
  const res = await gatewayRequest<CreateGatewayKeyResponse>("/keys", {
    method: "POST",
    body,
    noStore: true,
    authToken,
  });
  return {
    ...res,
    key: normalizeGatewayKeyItem(res.key),
  };
}

export async function updateGatewayKey(
  id: number,
  input: UpdateGatewayKeyInput,
  authToken?: string | null,
): Promise<UpdateGatewayKeyResponse> {
  const res = await gatewayRequest<UpdateGatewayKeyResponse>(`/keys/${encodeURIComponent(String(id))}`, {
    method: "PATCH",
    body: input,
    noStore: true,
    authToken,
  });
  return {
    ...res,
    key: normalizeGatewayKeyItem(res.key),
  };
}

export function deleteGatewayKey(
  id: number,
  authToken?: string | null,
): Promise<DeleteGatewayKeyResponse> {
  return gatewayRequest<DeleteGatewayKeyResponse>(`/keys/${encodeURIComponent(String(id))}`, {
    method: "DELETE",
    noStore: true,
    authToken,
  });
}

/**
 * Pure non-secret session scope tag derived synchronously during render so
 * switching accounts (A -> B) isolates React Query keys and ephemeral UI on frame 0.
 */
export function tokenScopeTag(token: string | null): string {
  if (!token) return "anon";
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((ch + i * 31) & 0xff), 0x85ebca6b) >>> 0;
  }
  return `s_${h1.toString(36)}_${h2.toString(36)}`;
}

/**
 * Strictly validates external URLs to https:// with no embedded credentials.
 */
export function safeHttpsUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const SQLITE_UTC_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

/**
 * Parses API timestamps safely, normalizing bare SQLite UTC strings
 * ("YYYY-MM-DD HH:MM:SS[.fff]") to explicit UTC ISO strings before Date parsing.
 */
export function parseGatewayTimestamp(raw: string | null | undefined): Date | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  const normalized = SQLITE_UTC_RE.test(trimmed) ? `${trimmed.replace(" ", "T")}Z` : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function fetchGatewayUsage(authToken?: string | null): Promise<GatewayUsageResponse> {
  const res = await gatewayRequest<GatewayUsageResponse>("/usage", {
    noStore: true,
    authToken,
  });
  return {
    ok: true,
    logs: Array.isArray(res.logs) ? res.logs.map(normalizeGatewayUsageLog) : [],
    ledger: Array.isArray(res.ledger) ? res.ledger : [],
  };
}

export function createGatewayPayOrder(
  input: CreateGatewayPayOrderInput,
  authToken?: string | null,
): Promise<CreateGatewayPayOrderResponse> {
  return gatewayRequest<CreateGatewayPayOrderResponse>("/pay/orders", {
    method: "POST",
    body: {
      amountCny: input.amountCny,
      channel: input.channel,
    },
    noStore: true,
    authToken,
  });
}

export function fetchGatewayPayOrders(
  authToken?: string | null,
  limit = 20,
): Promise<GatewayPayOrdersResponse> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit))) : 20;
  return gatewayRequest<GatewayPayOrdersResponse>(
    `/pay/orders?limit=${encodeURIComponent(String(safeLimit))}`,
    {
      noStore: true,
      authToken,
    },
  );
}

export function fetchGatewayPayOrder(
  orderNo: string,
  authToken?: string | null,
): Promise<GatewayPayOrderDetailResponse> {
  return gatewayRequest<GatewayPayOrderDetailResponse>(
    `/pay/orders/${encodeURIComponent(orderNo.trim())}`,
    {
      noStore: true,
      authToken,
    },
  );
}

export function closeGatewayPayOrder(
  orderNo: string,
  authToken?: string | null,
): Promise<CloseGatewayPayOrderResponse> {
  return gatewayRequest<CloseGatewayPayOrderResponse>(
    `/pay/orders/${encodeURIComponent(orderNo.trim())}/close`,
    {
      method: "POST",
      noStore: true,
      authToken,
    },
  );
}
