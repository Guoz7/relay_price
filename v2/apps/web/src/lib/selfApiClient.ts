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

export interface DirectRechargeChannel {
  id: string;
  kind:
    | "trial_group"
    | "card_shop"
    | "online_epay"
    | "subscription_wallet"
    | "corporate_invoice"
    | string;
  label: string;
  summary: string;
  url?: string;
  copyValue?: string;
  action?: "enterprise_inquiry" | string;
  badge?: string;
  priority?: number;
  enabled?: boolean;
}

export interface DirectProviderSummary {
  slug: string;
  name: string;
  domain: string;
  origin: string;
  baseUrl: string;
  adapter: "new-api-rc45" | "new-api-cookie" | "one-api" | string;
  isSelfOperated: boolean;
  status: "active" | "pilot" | "paused" | string;
  quotaPerCny: number;
  registerUrl: string;
  walletUrl: string;
  qqGroup: string;
  rechargeChannels: DirectRechargeChannel[];
}

export interface SelfApiProvidersResponse {
  ok: true;
  defaultProvider: string | null;
  providers: DirectProviderSummary[];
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
  providerId?: string;
  providerName?: string;
  isSelfOperated?: boolean;
  adapter?: string;
  upstreamReachable?: boolean;
  partial?: boolean;
  turnstileSiteKey?: string;
  passwordLoginEnabled?: boolean;
  passwordLoginEncryptionEnabled?: boolean;
  rechargeChannels?: DirectRechargeChannel[];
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
  ratio: number | null;
  desc: string;
}

export interface SelfApiAccountResponse {
  ok: true;
  authenticated: boolean;
  user: SelfApiUser | null;
  groups: SelfApiAccountGroup[];
  sessionExpired?: boolean;
  providerId?: string;
  authMode?: string;
}

export interface SelfApiLoginResponse {
  ok: true;
  user: SelfApiUser;
  authMode?: string;
  providerId?: string;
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
  canReveal?: boolean;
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
  total?: number;
}

export interface RevealSelfApiTokenResponse {
  ok: true;
  id: number;
  key: string;
  maskedKey: string;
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
  createdPendingConfirm?: boolean;
  listReadScopeDenied?: boolean;
  tokens: SelfApiToken[];
  total?: number;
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

function normalizeProviderParam(provider?: string): string | undefined {
  const slug = (provider || "").trim();
  if (!slug || slug === "agentied") return undefined;
  return slug;
}

function withProviderQuery(path: string, provider?: string): string {
  const slug = normalizeProviderParam(provider);
  if (!slug) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}provider=${encodeURIComponent(slug)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fallbackErrorMessage(code: string, status: number): string {
  if (code === "session_expired" || code === "unauthorized" || code === "unauthenticated" || status === 401) {
    return "登录状态已失效，请重新登录";
  }
  if (code === "invalid_credentials") {
    return "用户名或密码不正确";
  }
  if (code === "turnstile_required") {
    return "请先完成人机验证再登录，或改用访问令牌直连";
  }
  if (code === "two_factor_required") {
    return "该账号已开启二步验证，请改用「访问令牌直连」";
  }
  if (code === "password_encryption_required") {
    return "该站已启用加密登录，请改用「访问令牌直连」";
  }
  if (code === "session_limit_reached") {
    return "该账号活跃会话已达上限，请先清理旧会话或改用访问令牌直连";
  }
  if (code === "access_token_scope_denied") {
    return "当前访问令牌缺少对应权限，请在站内重新授权后生成";
  }
  if (code === "upstream_rate_limited" || status === 429) {
    return "请求过于频繁，请稍后重试";
  }
  if (code === "provider_registry_unavailable") {
    return "渠道服务暂时不可用，请稍后重试";
  }
  if (code === "provider_not_found" || code === "provider_paused") {
    return "当前供应商暂不可用，请切换其他渠道重试";
  }
  if (code === "upstream_timeout" || status === 504) {
    return "连接网关超时，请稍后重试";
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

  const raw = await res.json().catch(() => null);
  const data = isPlainObject(raw) ? (raw as T & RawEnvelope) : null;

  if (!res.ok || !data || data.ok !== true) {
    const code =
      (data && typeof data.error === "string" && data.error.trim()) ||
      (!res.ok ? `http_${res.status}` : "invalid_response");
    const rawMessage =
      data && typeof data.message === "string" && data.message.trim() ? data.message.trim() : "";
    const message =
      rawMessage ||
      (code === "invalid_response" ? "服务返回格式异常，请稍后重试" : fallbackErrorMessage(code, res.status));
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

export function fetchSelfApiProviders(): Promise<SelfApiProvidersResponse> {
  return selfApiRequest<SelfApiProvidersResponse>("/providers");
}

export function fetchSelfApiLiveStatus(provider?: string): Promise<SelfApiLiveStatusResponse> {
  return selfApiRequest<SelfApiLiveStatusResponse>(withProviderQuery("/live-status", provider));
}

export function fetchSelfApiAccount(provider?: string): Promise<SelfApiAccountResponse> {
  return selfApiRequest<SelfApiAccountResponse>(withProviderQuery("/account", provider), { noStore: true });
}

export function loginSelfApi(
  username: string,
  password: string,
  opts?: { turnstileToken?: string; provider?: string },
): Promise<SelfApiLoginResponse> {
  const providerSlug = normalizeProviderParam(opts?.provider);
  const body: Record<string, unknown> = {
    username: username.trim(),
    password,
  };
  if (opts?.turnstileToken?.trim()) {
    body.turnstileToken = opts.turnstileToken.trim();
  }
  if (providerSlug) {
    body.provider = providerSlug;
  }
  return selfApiRequest<SelfApiLoginResponse>(withProviderQuery("/login", opts?.provider), {
    method: "POST",
    body,
    noStore: true,
  });
}

export function loginSelfApiWithToken(
  accessToken: string,
  opts?: { userId?: number; provider?: string },
): Promise<SelfApiLoginResponse> {
  const providerSlug = normalizeProviderParam(opts?.provider);
  const body: Record<string, unknown> = {
    accessToken: accessToken.trim(),
  };
  if (opts?.userId != null && Number.isFinite(opts.userId) && opts.userId > 0) {
    body.userId = Math.floor(opts.userId);
  }
  if (providerSlug) {
    body.provider = providerSlug;
  }
  return selfApiRequest<SelfApiLoginResponse>(withProviderQuery("/login-token", opts?.provider), {
    method: "POST",
    body,
    noStore: true,
  });
}

export function logoutSelfApi(provider?: string): Promise<SelfApiLogoutResponse> {
  const providerSlug = normalizeProviderParam(provider);
  return selfApiRequest<SelfApiLogoutResponse>(withProviderQuery("/logout", provider), {
    method: "POST",
    body: providerSlug ? { provider: providerSlug } : undefined,
    noStore: true,
  });
}

export function redeemSelfApiCode(key: string, provider?: string): Promise<SelfApiRedeemResponse> {
  const providerSlug = normalizeProviderParam(provider);
  const body: Record<string, unknown> = { key: key.trim() };
  if (providerSlug) body.provider = providerSlug;
  return selfApiRequest<SelfApiRedeemResponse>(withProviderQuery("/topup/redeem", provider), {
    method: "POST",
    body,
    noStore: true,
  });
}

export function fetchSelfApiTokens(provider?: string): Promise<SelfApiTokensResponse> {
  return selfApiRequest<SelfApiTokensResponse>(withProviderQuery("/tokens", provider), { noStore: true });
}

export function revealSelfApiToken(
  id: number,
  provider?: string,
): Promise<RevealSelfApiTokenResponse> {
  const providerSlug = normalizeProviderParam(provider);
  return selfApiRequest<RevealSelfApiTokenResponse>(
    withProviderQuery(`/tokens/${encodeURIComponent(String(id))}/reveal`, provider),
    {
      method: "POST",
      body: providerSlug ? { provider: providerSlug } : undefined,
      noStore: true,
    },
  );
}

export function createSelfApiToken(
  input: CreateSelfApiTokenInput,
  provider?: string,
): Promise<CreateSelfApiTokenResponse> {
  const providerSlug = normalizeProviderParam(provider);
  const body: Record<string, unknown> = { ...input };
  if (providerSlug) body.provider = providerSlug;
  return selfApiRequest<CreateSelfApiTokenResponse>(withProviderQuery("/tokens", provider), {
    method: "POST",
    body,
    noStore: true,
  });
}

export function updateSelfApiTokenStatus(
  id: number,
  status: 1 | 2,
  provider?: string,
): Promise<UpdateSelfApiTokenStatusResponse> {
  const providerSlug = normalizeProviderParam(provider);
  const body: Record<string, unknown> = { status };
  if (providerSlug) body.provider = providerSlug;
  return selfApiRequest<UpdateSelfApiTokenStatusResponse>(
    withProviderQuery(`/tokens/${encodeURIComponent(String(id))}/status`, provider),
    {
      method: "PUT",
      body,
      noStore: true,
    },
  );
}

export function deleteSelfApiToken(id: number, provider?: string): Promise<DeleteSelfApiTokenResponse> {
  return selfApiRequest<DeleteSelfApiTokenResponse>(
    withProviderQuery(`/tokens/${encodeURIComponent(String(id))}`, provider),
    {
      method: "DELETE",
      noStore: true,
    },
  );
}
