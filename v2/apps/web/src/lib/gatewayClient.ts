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

export type GatewayModelFamily = "DeepSeek" | "Claude" | "GPT" | "Gemini" | "Other";

export interface GatewayCatalogModel {
  id: string;
  displayName: string;
  family: GatewayModelFamily;
  protocols: string[];
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  officialInputCnyPerM: number | null;
  contextWindow: number;
  description: string;
  sortOrder: number;
}

export interface GatewayRechargeNotice {
  supportQq: string;
  cardShopUrl: string | null;
  onlinePayAvailable: boolean;
}

export interface GatewayCatalogResponse {
  ok: true;
  brandName: string;
  baseUrl: string;
  anthropicBaseUrl: string;
  billingUnit: "CNY";
  models: GatewayCatalogModel[];
  rechargeNotice: GatewayRechargeNotice;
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

export function fetchGatewayCatalog(): Promise<GatewayCatalogResponse> {
  return gatewayRequest<GatewayCatalogResponse>("/catalog", {
    includeAuth: false,
  });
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

export function fetchGatewayKeys(authToken?: string | null): Promise<GatewayKeysResponse> {
  return gatewayRequest<GatewayKeysResponse>("/keys", {
    noStore: true,
    authToken,
  });
}

export function createGatewayKey(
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
  return gatewayRequest<CreateGatewayKeyResponse>("/keys", {
    method: "POST",
    body,
    noStore: true,
    authToken,
  });
}

export function updateGatewayKey(
  id: number,
  input: UpdateGatewayKeyInput,
  authToken?: string | null,
): Promise<UpdateGatewayKeyResponse> {
  return gatewayRequest<UpdateGatewayKeyResponse>(`/keys/${encodeURIComponent(String(id))}`, {
    method: "PATCH",
    body: input,
    noStore: true,
    authToken,
  });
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

export function fetchGatewayUsage(authToken?: string | null): Promise<GatewayUsageResponse> {
  return gatewayRequest<GatewayUsageResponse>("/usage", {
    noStore: true,
    authToken,
  });
}
