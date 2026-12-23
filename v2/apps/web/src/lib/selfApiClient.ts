const API_ROOT = ((import.meta.env.VITE_API_BASE as string | undefined) || "/api/v1").replace(/\/+$/, "");
const SELF_API_BASE = `${API_ROOT}/self-api`;

export class SelfApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "self_api_error") {
    super(message);
    this.name = "SelfApiError";
    this.status = status;
    this.code = code;
  }
}

export interface SelfApiPublicGroup {
  name: string;
  ratio: number;
  description: string;
}

export interface SelfApiAnnouncement {
  id: number | string;
  publishDate: string;
  type: string;
  content: string;
  extra?: string | null;
}

export interface SelfApiLiveStatusResponse {
  ok: true;
  origin: string;
  baseUrl: string;
  fetchedAt: string;
  systemName: string;
  version: string;
  modelCount: number;
  publicGroups: SelfApiPublicGroup[];
  announcements: SelfApiAnnouncement[];
  shopUrl: string;
  qqGroup: string;
  registerUrl: string;
  walletUrl: string;
  registerEnabled: boolean;
  emailVerification: boolean;
  turnstileCheck: boolean;
  quotaPerCny: number;
}

export interface SelfApiUser {
  id: number;
  username: string;
  displayName: string;
  group: string;
  quota: number;
  usedQuota: number;
  quotaCny: number;
  usedCny: number;
  requestCount: number;
  affCode?: string;
}

export interface SelfApiAccountGroup {
  name: string;
  ratio: number;
  desc: string;
}

export interface SelfApiAccountResponse {
  ok: true;
  authenticated: boolean;
  user: SelfApiUser | null;
  groups: SelfApiAccountGroup[];
  sessionExpired?: boolean;
}

export interface SelfApiLoginResponse {
  ok: true;
  user: SelfApiUser;
}

export interface SelfApiLogoutResponse {
  ok: true;
}

export interface SelfApiRedeemResponse {
  ok: true;
  creditedQuota: number;
  creditedCny: number;
  balanceRefreshed?: boolean;
  user: SelfApiUser | null;
}

export interface SelfApiToken {
  id: number;
  name: string;
  key: string;
  maskedKey: string;
  status: number;
  group: string;
  unlimitedQuota: boolean;
  remainQuota: number;
  remainCny: number;
  usedQuota: number;
  usedCny: number;
  expiredTime: number;
  createdTime: number;
  accessedTime: number;
}

export interface SelfApiTokensResponse {
  ok: true;
  tokens: SelfApiToken[];
}

export interface CreateSelfApiTokenInput {
  name: string;
  group?: string;
  unlimitedQuota?: boolean;
  remainCny?: number;
  expiredTime?: number;
}

export interface CreateSelfApiTokenResponse {
  ok: true;
  createdToken: SelfApiToken | null;
  tokens: SelfApiToken[];
}

export interface UpdateSelfApiTokenStatusResponse {
  ok: true;
  id: number;
  status: 1 | 2;
}

export interface DeleteSelfApiTokenResponse {
  ok: true;
  id: number;
}

interface RawEnvelope {
  ok?: boolean;
  error?: string;
  message?: string;
}

function fallbackErrorMessage(code: string, status: number): string {
  if (code === "session_expired" || code === "unauthorized" || code === "unauthenticated" || status === 401) {
    return "登录状态已失效，请重新登录";
  }
  if (code === "invalid_credentials") {
    return "用户名或密码不正确";
  }
  if (code === "upstream_timeout" || status === 504) {
    return "连接自营站超时，请稍后重试";
  }
  if (status >= 500) {
    return `服务暂时不可用 (${status})，请稍后重试`;
  }
  return `请求失败 (${status})`;
}

async function selfApiRequest<T extends { ok: true }>(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    noStore?: boolean;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-RP-Client": "web-v2",
  };
  let serializedBody: string | undefined;
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(`${SELF_API_BASE}${path}`, {
      method: options?.method ?? "GET",
      credentials: "include",
      cache: options?.noStore ? "no-store" : undefined,
      headers,
      body: serializedBody,
    });
  } catch {
    throw new SelfApiError("网络连接暂时中断，请检查网络后重试", 0, "network_error");
  }

  const data = (await res.json().catch(() => null)) as (T & RawEnvelope) | RawEnvelope | null;

  if (!res.ok || !data || data.ok === false) {
    const code =
      (data && typeof data.error === "string" && data.error.trim()) || `http_${res.status}`;
    const rawMessage =
      data && typeof data.message === "string" && data.message.trim() ? data.message.trim() : "";
    const message = rawMessage || fallbackErrorMessage(code, res.status);
    throw new SelfApiError(message, res.status, code);
  }

  return data as T;
}

export function normalizeSelfApiKey(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.includes("*") || trimmed.includes("...") || trimmed.includes("…")) return "";
  if (/^[a-z]{2,4}-/i.test(trimmed)) return trimmed;
  return `sk-${trimmed}`;
}

export function fetchSelfApiLiveStatus(): Promise<SelfApiLiveStatusResponse> {
  return selfApiRequest<SelfApiLiveStatusResponse>("/live-status");
}

export function fetchSelfApiAccount(): Promise<SelfApiAccountResponse> {
  return selfApiRequest<SelfApiAccountResponse>("/account", { noStore: true });
}

export function loginSelfApi(username: string, password: string): Promise<SelfApiLoginResponse> {
  return selfApiRequest<SelfApiLoginResponse>("/login", {
    method: "POST",
    body: { username: username.trim(), password },
    noStore: true,
  });
}

export function logoutSelfApi(): Promise<SelfApiLogoutResponse> {
  return selfApiRequest<SelfApiLogoutResponse>("/logout", {
    method: "POST",
    noStore: true,
  });
}

export function redeemSelfApiCode(key: string): Promise<SelfApiRedeemResponse> {
  return selfApiRequest<SelfApiRedeemResponse>("/topup/redeem", {
    method: "POST",
    body: { key: key.trim() },
    noStore: true,
  });
}

export function fetchSelfApiTokens(): Promise<SelfApiTokensResponse> {
  return selfApiRequest<SelfApiTokensResponse>("/tokens", { noStore: true });
}

export function createSelfApiToken(input: CreateSelfApiTokenInput): Promise<CreateSelfApiTokenResponse> {
  return selfApiRequest<CreateSelfApiTokenResponse>("/tokens", {
    method: "POST",
    body: input,
    noStore: true,
  });
}

export function updateSelfApiTokenStatus(
  id: number,
  status: 1 | 2,
): Promise<UpdateSelfApiTokenStatusResponse> {
  return selfApiRequest<UpdateSelfApiTokenStatusResponse>(`/tokens/${encodeURIComponent(String(id))}/status`, {
    method: "PUT",
    body: { status },
    noStore: true,
  });
}

export function deleteSelfApiToken(id: number): Promise<DeleteSelfApiTokenResponse> {
  return selfApiRequest<DeleteSelfApiTokenResponse>(`/tokens/${encodeURIComponent(String(id))}`, {
    method: "DELETE",
    noStore: true,
  });
}
