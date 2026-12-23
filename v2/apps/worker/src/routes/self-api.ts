import { Hono, type Context } from "hono";
import type { Env } from "../env.js";
import {
  DEFAULT_DIRECT_PROVIDER_SLUG,
  DEFAULT_QUOTA_PER_CNY,
  getProviderShopUrl,
  isSafePublicHttpsOrigin,
  listDirectProviders,
  resetDirectProvidersCacheForTests,
  resolveDirectProvider,
  toDirectProviderPublicSummary,
  type DirectProviderAdapter,
  type DirectProviderConfig,
  type DirectRechargeChannel,
} from "../lib/direct-providers.js";
import { isAllowedOrigin } from "../lib/shield.js";

export const SELF_ORIGIN = "https://agentied.top";
const SELF_SESSION_COOKIE = "rp_self_s";
const SELF_SESSION_TTL_SEC = 7 * 86_400; // 604800 seconds (7 days)
const SELF_KV_PREFIX = "self_s:";
const UPSTREAM_TIMEOUT_MS = 8_000;
const LIVE_STATUS_CACHE_TTL_MS = 60_000;
const LIVE_STATUS_PARTIAL_TTL_MS = 10_000;
const ACCESS_TOKEN_REFRESH_SKEW_SEC = 60;
const MAX_HYDRATE_KEYS = 10;
const MAX_BATCH_HYDRATE_KEYS = 100;
const MAX_TOKEN_NAME_LEN = 50;

const PRIVATE_GROUP_RE = /^(?:自用|gptweek-|p-[0-9a-f]{4}|internal|admin)/i;
const SESSION_TOKEN_RE = /^[0-9a-f]{64}$/i;
const POSITIVE_INT_RE = /^\d{1,12}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const TURNSTILE_ERR_RE = /turnstile|人机验证|人机安全验证/i;

export type SelfApiAuthMode = "rc45_bearer" | "pat" | "cookie";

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
  extra: string;
}

export interface SelfApiLiveStatusPayload {
  ok: true;
  providerId: string;
  providerName: string;
  isSelfOperated: boolean;
  adapter: DirectProviderAdapter;
  origin: string;
  baseUrl: string;
  fetchedAt: string;
  systemName: string;
  version: string;
  modelCount: number;
  publicGroups: SelfApiPublicGroup[];
  announcements: SelfApiAnnouncement[];
  rechargeChannels: DirectRechargeChannel[];
  shopUrl: string;
  qqGroup: string;
  registerUrl: string;
  walletUrl: string;
  registerEnabled: boolean;
  emailVerification: boolean;
  turnstileCheck: boolean;
  turnstileSiteKey: string;
  passwordLoginEnabled: boolean;
  passwordLoginEncryptionEnabled: boolean;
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

interface SelfApiProviderSession {
  authMode: SelfApiAuthMode;
  providerId: string;
  userId: number;
  username: string;
  accessToken?: string;
  accessExpiresAt?: number;
  refreshCookie?: string;
  sessionId?: string;
  upstreamCookie?: string;
  createdAt: string;
  updatedAt?: string;
}

interface SelfApiSessionStoreV2 {
  v: 2;
  sessions: Record<string, SelfApiProviderSession>;
}

interface LoadedSessionStore {
  tokenHash: string;
  store: SelfApiSessionStoreV2;
}

interface UpstreamCallResult {
  status: number;
  ok: boolean;
  headers: Headers;
  json: Record<string, unknown> | null;
}

type RefreshRc45Result =
  | { state: "ok"; session: SelfApiProviderSession }
  | { state: "revoked" }
  | { state: "transient" };

interface AuthenticatedCallResult {
  res: UpstreamCallResult;
  unauthorized: boolean;
  refreshTransient?: boolean;
}

const liveStatusCache = new Map<string, { payload: SelfApiLiveStatusPayload; expiresAt: number }>();
const inflightRefreshes = new Map<string, Promise<RefreshRc45Result>>();

export function resetSelfApiCacheForTests(): void {
  liveStatusCache.clear();
  inflightRefreshes.clear();
  resetDirectProvidersCacheForTests();
}

export function invalidateSelfApiLiveStatusCache(slug?: string): void {
  if (slug) {
    liveStatusCache.delete(slug.trim().toLowerCase());
    return;
  }
  liveStatusCache.clear();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return toHex(new Uint8Array(digest));
}

function effectiveQuotaPerCny(provider: DirectProviderConfig): number {
  return Number.isFinite(provider.quotaPerCny) && provider.quotaPerCny > 0
    ? provider.quotaPerCny
    : DEFAULT_QUOTA_PER_CNY;
}

function quotaToCny(quota: unknown, quotaPerCny = DEFAULT_QUOTA_PER_CNY): number {
  const n = Number(quota);
  if (!Number.isFinite(n)) return 0;
  const divisor = Number.isFinite(quotaPerCny) && quotaPerCny > 0 ? quotaPerCny : DEFAULT_QUOTA_PER_CNY;
  return Number((n / divisor).toFixed(4));
}

function finiteNumber(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeUpstreamMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi, "Bearer ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***")
    .replace(/\bnew_api_refresh=[^;\s]+/gi, "new_api_refresh=***")
    .replace(/\bsession=[^;\s]+/gi, "session=***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

function isLocalDevHttpRequest(req: Request): boolean {
  try {
    const xfProto = (req.headers.get("x-forwarded-proto") || "").trim().toLowerCase();
    if (xfProto === "https") return false;
    const u = new URL(req.url);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

function buildSelfSessionCookie(req: Request, token: string, maxAgeSec: number): string {
  const secure = isLocalDevHttpRequest(req) ? "" : "; Secure";
  return `${SELF_SESSION_COOKIE}=${token}; Path=/api/v1/self-api; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const val = part.slice(idx + 1).trim();
      return val || null;
    }
  }
  return null;
}

function parseCookieHeaderToMap(cookieHeader: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name && val) {
      map.set(name, val);
    }
  }
  return map;
}

function parseSetCookieHeadersToMap(headers: Headers): Map<string, string> {
  const rawList: string[] = [];
  const maybeGetSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof maybeGetSetCookie === "function") {
    const list = maybeGetSetCookie.call(headers);
    if (Array.isArray(list) && list.length > 0) {
      rawList.push(...list);
    }
  }
  if (rawList.length === 0) {
    const single = headers.get("set-cookie");
    if (single) {
      rawList.push(...single.split(/,(?=\s*[^;=,\s]+=)/));
    }
  }

  const map = new Map<string, string>();
  for (const entry of rawList) {
    const segments = entry.split(";");
    const pair = (segments[0] ?? "").trim();
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (!name || !value) continue;

    let isCleared = false;
    for (let i = 1; i < segments.length; i++) {
      const attr = (segments[i] ?? "").trim();
      const mAge = /^max-age\s*=\s*(-?\d+)$/i.exec(attr);
      if (mAge && Number(mAge[1]) <= 0) {
        isCleared = true;
        break;
      }
      const mExp = /^expires\s*=\s*(.+)$/i.exec(attr);
      if (mExp && /1970/i.test(mExp[1] ?? "")) {
        isCleared = true;
        break;
      }
    }
    if (isCleared) continue;

    map.set(name, value);
  }
  return map;
}

function mergeUpstreamCookies(existingHeader: string | undefined, incomingHeaders: Headers): string {
  const merged = parseCookieHeaderToMap(existingHeader);
  for (const [name, value] of parseSetCookieHeadersToMap(incomingHeaders)) {
    merged.set(name, value);
  }
  return Array.from(merged.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function extractUpstreamCookies(headers: Headers): string {
  return mergeUpstreamCookies(undefined, headers);
}

function isTrustedOrigin(origin: string, reqUrl: string, env: Env): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (isAllowedOrigin(origin, env)) return true;
    const reqOrigin = new URL(reqUrl).origin;
    return parsed.origin === reqOrigin;
  } catch {
    return false;
  }
}

function verifySameOriginCsrf(c: Context<{ Bindings: Env }>): boolean {
  const secFetchSite = (c.req.header("sec-fetch-site") || "").trim().toLowerCase();
  const origin = (c.req.header("origin") || "").trim();
  const referer = (c.req.header("referer") || "").trim();

  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "same-site") {
    return false;
  }

  let hasTrustedOrigin = false;
  if (origin) {
    if (!isTrustedOrigin(origin, c.req.url, c.env)) {
      return false;
    }
    hasTrustedOrigin = true;
  }

  let hasTrustedReferer = false;
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (!isTrustedOrigin(refOrigin, c.req.url, c.env)) {
        return false;
      }
      hasTrustedReferer = true;
    } catch {
      return false;
    }
  }

  if (secFetchSite === "same-site") {
    return hasTrustedOrigin || hasTrustedReferer;
  }
  if (secFetchSite === "same-origin") {
    return true;
  }
  return hasTrustedOrigin || hasTrustedReferer;
}

function csrfRejected(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json(
    { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截，请刷新页面后重试" },
    403,
  );
}

function providerNotFound(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json(
    { ok: false, error: "provider_not_found", message: "未找到该直连供应商渠道" },
    404,
  );
}

async function resolveRequestProvider(
  c: Context<{ Bindings: Env }>,
  bodyProvider?: unknown,
): Promise<DirectProviderConfig | null> {
  const fromBody = typeof bodyProvider === "string" ? bodyProvider.trim() : "";
  const fromQuery = (c.req.query("provider") || "").trim();
  const requested = fromBody || fromQuery || DEFAULT_DIRECT_PROVIDER_SLUG;
  return resolveDirectProvider(c.env, requested);
}

function isValidProviderSession(rec: unknown): rec is SelfApiProviderSession {
  if (!isPlainObject(rec)) return false;
  const authMode = rec.authMode;
  if (authMode !== "rc45_bearer" && authMode !== "pat" && authMode !== "cookie") return false;
  if (typeof rec.userId !== "number" || !Number.isInteger(rec.userId) || rec.userId <= 0) return false;
  if (typeof rec.providerId !== "string" || !rec.providerId.trim()) return false;
  if (authMode === "cookie") {
    return typeof rec.upstreamCookie === "string" && rec.upstreamCookie.length > 0;
  }
  return typeof rec.accessToken === "string" && rec.accessToken.length > 0;
}

async function loadSelfSessionStore(c: Context<{ Bindings: Env }>): Promise<LoadedSessionStore | null> {
  const token = readCookie(c.req.header("cookie"), SELF_SESSION_COOKIE);
  if (!token || !SESSION_TOKEN_RE.test(token)) return null;
  if (!c.env.AUTH_KV) return null;
  const tokenHash = await sha256Hex(token);
  try {
    const raw = await c.env.AUTH_KV.get<unknown>(`${SELF_KV_PREFIX}${tokenHash}`, "json");
    if (!isPlainObject(raw)) return null;

    // v2 unified multi-provider store
    if (raw.v === 2 && isPlainObject(raw.sessions)) {
      const sessions: Record<string, SelfApiProviderSession> = {};
      for (const [slug, entry] of Object.entries(raw.sessions)) {
        if (isValidProviderSession(entry)) {
          sessions[slug] = entry;
        }
      }
      if (Object.keys(sessions).length === 0) return null;
      return { tokenHash, store: { v: 2, sessions } };
    }

    // Legacy v1 flat KV session compatibility (maps seamlessly to flagship `agentied`)
    if (
      typeof raw.userId === "number" &&
      Number.isInteger(raw.userId) &&
      raw.userId > 0 &&
      typeof raw.upstreamCookie === "string" &&
      raw.upstreamCookie
    ) {
      return {
        tokenHash,
        store: {
          v: 2,
          sessions: {
            [DEFAULT_DIRECT_PROVIDER_SLUG]: {
              authMode: "cookie",
              providerId: DEFAULT_DIRECT_PROVIDER_SLUG,
              userId: raw.userId,
              username: typeof raw.username === "string" ? raw.username : "",
              upstreamCookie: raw.upstreamCookie,
              createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
            },
          },
        },
      };
    }

    return null;
  } catch {
    return null;
  }
}

async function persistSessionStore(
  env: Env,
  tokenHash: string,
  store: SelfApiSessionStoreV2,
): Promise<void> {
  if (!env.AUTH_KV) {
    throw new Error("session_store_unavailable");
  }
  await env.AUTH_KV.put(`${SELF_KV_PREFIX}${tokenHash}`, JSON.stringify(store), {
    expirationTtl: SELF_SESSION_TTL_SEC,
  });
}

async function saveLoginProviderSession(
  c: Context<{ Bindings: Env }>,
  providerSession: SelfApiProviderSession,
): Promise<boolean> {
  if (!c.env.AUTH_KV) return false;

  const existing = await loadSelfSessionStore(c);
  const nextSessions: Record<string, SelfApiProviderSession> = existing
    ? { ...existing.store.sessions }
    : {};
  nextSessions[providerSession.providerId] = providerSession;

  const nextStore: SelfApiSessionStoreV2 = {
    v: 2,
    sessions: nextSessions,
  };

  // Always rotate the outer session cookie token on login to prevent session fixation
  // while preserving other providers' sessions in the unified store.
  const newToken = randomHex(32);
  const newTokenHash = await sha256Hex(newToken);

  try {
    await persistSessionStore(c.env, newTokenHash, nextStore);
  } catch {
    return false;
  }

  if (existing && existing.tokenHash !== newTokenHash) {
    try {
      await c.env.AUTH_KV.delete(`${SELF_KV_PREFIX}${existing.tokenHash}`);
    } catch {
      // non-fatal cleanup of rotated key
    }
  }

  c.header("Set-Cookie", buildSelfSessionCookie(c.req.raw, newToken, SELF_SESSION_TTL_SEC), {
    append: true,
  });
  return true;
}

async function clearProviderSession(
  c: Context<{ Bindings: Env }>,
  loaded: LoadedSessionStore | null,
  providerSlug: string,
): Promise<void> {
  if (!loaded) {
    c.header("Set-Cookie", buildSelfSessionCookie(c.req.raw, "", 0), { append: true });
    return;
  }

  delete loaded.store.sessions[providerSlug];
  const remainingCount = Object.keys(loaded.store.sessions).length;

  if (remainingCount > 0 && c.env.AUTH_KV) {
    try {
      await persistSessionStore(c.env, loaded.tokenHash, loaded.store);
      return;
    } catch {
      // fall through to full cleanup if write fails
    }
  }

  if (c.env.AUTH_KV) {
    try {
      await c.env.AUTH_KV.delete(`${SELF_KV_PREFIX}${loaded.tokenHash}`);
    } catch {
      // ignore KV delete errors on cleanup
    }
  }
  c.header("Set-Cookie", buildSelfSessionCookie(c.req.raw, "", 0), { append: true });
}

async function upstreamCall(
  provider: DirectProviderConfig,
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    session?: SelfApiProviderSession;
    extraHeaders?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<UpstreamCallResult> {
  if (!path.startsWith("/api/")) {
    throw new Error("invalid_upstream_path");
  }
  if (!isSafePublicHttpsOrigin(provider.origin)) {
    throw new Error("invalid_upstream_origin");
  }
  const url = `${provider.origin}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "RelayPrice-SelfApiConsole/1.0",
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }
  if (options.session) {
    if (options.session.authMode === "rc45_bearer" || options.session.authMode === "pat") {
      if (options.session.accessToken) {
        headers.Authorization = `Bearer ${options.session.accessToken}`;
      }
      if (options.session.userId > 0) {
        headers["New-Api-User"] = String(options.session.userId);
      }
    } else if (options.session.authMode === "cookie") {
      if (options.session.upstreamCookie) {
        headers.Cookie = options.session.upstreamCookie;
      }
      if (options.session.userId > 0) {
        headers["New-Api-User"] = String(options.session.userId);
      }
    }
  }
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers[k] = v;
    }
  }

  const res = await fetch(url, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(options.timeoutMs ?? UPSTREAM_TIMEOUT_MS),
  });
  let json: Record<string, unknown> | null = null;
  try {
    const raw = await res.text();
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    }
  } catch {
    json = null;
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    json,
  };
}

function isAccessTokenScopeDenied(res: UpstreamCallResult): boolean {
  const code = typeof res.json?.code === "string" ? res.json.code.trim().toUpperCase() : "";
  if (code === "ACCESS_TOKEN_SCOPE_DENIED" || code === "ACCESS_TOKEN_ROUTE_UNDECLARED") {
    return true;
  }
  if (res.status === 403 && res.json && res.json.success === false) {
    const msg = String(res.json.message || "").toLowerCase();
    if (msg.includes("lacks the required permission") || msg.includes("scope")) {
      return true;
    }
  }
  return false;
}

function scopeDeniedResponse(
  c: Context<{ Bindings: Env }>,
  scopeKind: "api_key:write" | "api_key:read" | "api_key:reveal" | "wallet:write",
) {
  c.header("Cache-Control", "no-store");
  const message =
    scopeKind === "api_key:write"
      ? "当前访问令牌缺少「创建/管理 API Key」权限（api_key:write），请在目标站勾选对应权限或改用账号密码登录"
      : scopeKind === "api_key:read"
        ? "当前访问令牌缺少「查看 API Key」权限（api_key:read），请在目标站勾选对应权限或改用账号密码登录"
        : scopeKind === "api_key:reveal"
          ? "当前访问令牌缺少「查看完整 API Key」权限（api_key:reveal），请在目标站勾选对应权限或改用账号密码登录"
          : "当前访问令牌缺少「充值兑换」权限（wallet:write），请在目标站勾选对应权限或改用账号密码登录";
  return c.json({ ok: false, error: "access_token_scope_denied", message }, 403);
}

function refreshTransientResponse(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      ok: false,
      error: "upstream_refresh_busy",
      message: "上游登录续期暂时繁忙，请稍后重试",
    },
    503,
  );
}

function isUpstreamUnauthorized(res: UpstreamCallResult): boolean {
  if (isAccessTokenScopeDenied(res)) return false;
  const code = typeof res.json?.code === "string" ? res.json.code.trim().toUpperCase() : "";
  if (
    code === "AUTH_SESSION_REQUIRED" ||
    code === "AUTH_INSUFFICIENT_PRIVILEGE"
  ) {
    return false;
  }
  if (
    res.status === 401 ||
    code === "AUTH_TOKEN_EXPIRED" ||
    code === "AUTH_UNAUTHORIZED" ||
    code === "AUTH_SESSION_REVOKED" ||
    code === "AUTH_USER_DISABLED" ||
    code === "ACCESS_TOKEN_EXPIRED" ||
    code === "ACCESS_TOKEN_LEGACY_RETIRED"
  ) {
    return true;
  }
  if (res.json && res.json.success === false) {
    const msg = String(res.json.message || "").toLowerCase();
    if (
      msg.includes("未登录") ||
      msg.includes("登录已过期") ||
      msg.includes("会话已过期") ||
      msg.includes("令牌无效") ||
      msg.includes("令牌已过期") ||
      msg.includes("unauthorized") ||
      msg.includes("not logged in") ||
      msg.includes("token expired")
    ) {
      return true;
    }
  }
  return false;
}

async function refreshRc45SessionOnce(
  c: Context<{ Bindings: Env }>,
  provider: DirectProviderConfig,
  loaded: LoadedSessionStore,
  failedAccessToken?: string,
): Promise<RefreshRc45Result> {
  const current = loaded.store.sessions[provider.slug];
  if (!current || current.authMode !== "rc45_bearer" || !current.refreshCookie) {
    return { state: "revoked" };
  }
  // If a sibling concurrent call already rotated the token away from the one that failed, reuse it!
  if (failedAccessToken && current.accessToken && current.accessToken !== failedAccessToken) {
    return { state: "ok", session: current };
  }

  const key = `${loaded.tokenHash}:${provider.slug}`;
  const existingPromise = inflightRefreshes.get(key);
  if (existingPromise) {
    return existingPromise;
  }

  const refreshPromise = (async (): Promise<RefreshRc45Result> => {
    try {
      const extraHeaders: Record<string, string> = {
        Cookie: current.refreshCookie!,
        Origin: provider.origin,
        Referer: `${provider.origin}/`,
      };
      if (current.sessionId) {
        extraHeaders["X-Auth-Session"] = current.sessionId;
      }

      const refreshRes = await upstreamCall(provider, "/api/user/auth/refresh", {
        method: "POST",
        extraHeaders,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
      });

      if (!refreshRes.ok || !refreshRes.json || refreshRes.json.success !== true) {
        const code =
          typeof refreshRes.json?.code === "string" ? refreshRes.json.code.trim().toUpperCase() : "";
        if (
          refreshRes.status === 429 ||
          refreshRes.status >= 500 ||
          refreshRes.status === 408 ||
          code === "AUTH_REFRESH_RACE" ||
          code === "AUTH_SESSION_ISSUANCE_LIMIT" ||
          code === "AUTH_INTERNAL_ERROR"
        ) {
          return { state: "transient" };
        }
        if (
          refreshRes.status === 401 ||
          code === "AUTH_SESSION_REVOKED" ||
          code === "AUTH_REFRESH_TOKEN_INVALID" ||
          code === "AUTH_TOKEN_INVALID" ||
          code === "AUTH_UNAUTHORIZED" ||
          code === "AUTH_TOKEN_EXPIRED" ||
          code === "AUTH_USER_DISABLED"
        ) {
          return { state: "revoked" };
        }
        return { state: "transient" };
      }

      const data = isPlainObject(refreshRes.json.data) ? refreshRes.json.data : null;
      const newAccessToken =
        typeof data?.access_token === "string" ? data.access_token.trim() : "";
      if (!newAccessToken) {
        return { state: "transient" };
      }

      const mergedRefreshCookie = mergeUpstreamCookies(current.refreshCookie, refreshRes.headers);
      const rawExp = finiteNumber(data?.access_expires_at, 0);
      const sessionObj = isPlainObject(data?.session) ? data.session : null;
      const newSessionId =
        typeof sessionObj?.sid === "string" && sessionObj.sid.trim()
          ? sessionObj.sid.trim()
          : current.sessionId;

      const updated: SelfApiProviderSession = {
        ...current,
        accessToken: newAccessToken,
        accessExpiresAt: rawExp > 0 ? Math.trunc(rawExp) : current.accessExpiresAt,
        refreshCookie: mergedRefreshCookie || current.refreshCookie,
        sessionId: newSessionId,
        updatedAt: new Date().toISOString(),
      };

      loaded.store.sessions[provider.slug] = updated;
      if (c.env.AUTH_KV) {
        try {
          await persistSessionStore(c.env, loaded.tokenHash, loaded.store);
        } catch {
          // keep refreshed token in memory for the current request even if KV write transiently fails
        }
      }
      return { state: "ok", session: updated };
    } catch {
      return { state: "transient" };
    } finally {
      inflightRefreshes.delete(key);
    }
  })();

  inflightRefreshes.set(key, refreshPromise);
  return refreshPromise;
}

async function authenticatedUpstreamCall(
  c: Context<{ Bindings: Env }>,
  provider: DirectProviderConfig,
  loaded: LoadedSessionStore,
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<AuthenticatedCallResult> {
  let session = loaded.store.sessions[provider.slug];
  if (!session) {
    throw new Error("provider_session_missing");
  }

  let attemptedRefresh = false;
  let proactiveOutcome: RefreshRc45Result | null = null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    session.authMode === "rc45_bearer" &&
    session.refreshCookie &&
    typeof session.accessExpiresAt === "number" &&
    session.accessExpiresAt > 0 &&
    session.accessExpiresAt <= nowSec + ACCESS_TOKEN_REFRESH_SKEW_SEC
  ) {
    attemptedRefresh = true;
    proactiveOutcome = await refreshRc45SessionOnce(c, provider, loaded);
    if (proactiveOutcome.state === "ok") {
      session = proactiveOutcome.session;
    } else if (proactiveOutcome.state === "transient" && session.accessExpiresAt <= nowSec) {
      return {
        res: { status: 503, ok: false, headers: new Headers(), json: null },
        unauthorized: false,
        refreshTransient: true,
      };
    }
  }

  let res = await upstreamCall(provider, path, {
    ...options,
    session,
  });

  if (isUpstreamUnauthorized(res)) {
    if (proactiveOutcome?.state === "transient") {
      return { res, unauthorized: false, refreshTransient: true };
    }
    if (!attemptedRefresh && session.authMode === "rc45_bearer" && session.refreshCookie) {
      const reactiveOutcome = await refreshRc45SessionOnce(c, provider, loaded, session.accessToken);
      if (reactiveOutcome.state === "ok") {
        res = await upstreamCall(provider, path, {
          ...options,
          session: reactiveOutcome.session,
        });
      } else if (reactiveOutcome.state === "transient") {
        return { res, unauthorized: false, refreshTransient: true };
      }
    }
  }

  return {
    res,
    unauthorized: isUpstreamUnauthorized(res),
  };
}

function mapSelfApiUser(raw: Record<string, unknown>, quotaPerCny: number): SelfApiUser {
  const id = Math.trunc(finiteNumber(raw.id, 0));
  const username = typeof raw.username === "string" ? raw.username : "";
  const displayName =
    typeof raw.display_name === "string" && raw.display_name.trim() ? raw.display_name.trim() : username;
  const group = typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : "default";
  const quota = Math.trunc(finiteNumber(raw.quota, 0));
  const usedQuota = Math.trunc(finiteNumber(raw.used_quota, 0));
  const requestCount = Math.trunc(finiteNumber(raw.request_count, 0));
  const affCode =
    typeof raw.aff_code === "string" && raw.aff_code.trim() ? raw.aff_code.trim() : undefined;

  const user: SelfApiUser = {
    id,
    username,
    displayName,
    group,
    quota,
    usedQuota,
    quotaCny: quotaToCny(quota, quotaPerCny),
    usedCny: quotaToCny(usedQuota, quotaPerCny),
    requestCount,
  };
  if (affCode !== undefined) {
    user.affCode = affCode;
  }
  return user;
}

function mapAccountGroups(rawData: unknown): SelfApiAccountGroup[] {
  const out: SelfApiAccountGroup[] = [];
  if (Array.isArray(rawData)) {
    for (const item of rawData) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!name) continue;
      const desc =
        typeof obj.desc === "string"
          ? obj.desc
          : typeof obj.description === "string"
            ? obj.description
            : "";
      out.push({ name, ratio: finiteNumber(obj.ratio, 1), desc });
    }
    return out;
  }
  if (rawData && typeof rawData === "object") {
    for (const [rawName, val] of Object.entries(rawData as Record<string, unknown>)) {
      const name = rawName.trim();
      if (!name) continue;
      if (typeof val === "string") {
        out.push({ name, ratio: 1, desc: val });
      } else if (val && typeof val === "object") {
        const obj = val as Record<string, unknown>;
        const desc =
          typeof obj.desc === "string"
            ? obj.desc
            : typeof obj.description === "string"
              ? obj.description
              : "";
        out.push({ name, ratio: finiteNumber(obj.ratio, 1), desc });
      }
    }
  }
  return out;
}

function mapPublicGroups(pricingJson: Record<string, unknown> | null): SelfApiPublicGroup[] {
  if (!pricingJson) return [];
  const usable = isPlainObject(pricingJson.usable_group) ? pricingJson.usable_group : {};
  const ratios = isPlainObject(pricingJson.group_ratio) ? pricingJson.group_ratio : {};

  const seen = new Set<string>();
  const names: string[] = [];
  for (const key of Object.keys(usable)) {
    const trimmed = key.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      names.push(trimmed);
    }
  }
  for (const key of Object.keys(ratios)) {
    const trimmed = key.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      names.push(trimmed);
    }
  }

  const out: SelfApiPublicGroup[] = [];
  for (const name of names) {
    if (PRIVATE_GROUP_RE.test(name)) continue;
    const rawUsable = usable[name];
    let description = "";
    let entryRatio: unknown = undefined;
    if (typeof rawUsable === "string") {
      description = rawUsable.trim();
    } else if (isPlainObject(rawUsable)) {
      description =
        typeof rawUsable.desc === "string"
          ? rawUsable.desc.trim()
          : typeof rawUsable.description === "string"
            ? rawUsable.description.trim()
            : "";
      entryRatio = rawUsable.ratio;
    }
    const ratio = finiteNumber(ratios[name] ?? entryRatio, 1);
    out.push({ name, ratio, description });
  }
  return out;
}

function mapAnnouncements(statusData: Record<string, unknown> | null): SelfApiAnnouncement[] {
  if (!statusData || !Array.isArray(statusData.announcements)) return [];
  const out: SelfApiAnnouncement[] = [];
  for (let i = 0; i < statusData.announcements.length && out.length < 20; i++) {
    const item = statusData.announcements[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id =
      typeof obj.id === "number" || typeof obj.id === "string" ? obj.id : String(i + 1);
    const publishDate =
      typeof obj.publishDate === "string"
        ? obj.publishDate
        : typeof obj.publish_date === "string"
          ? obj.publish_date
          : "";
    const type = typeof obj.type === "string" && obj.type.trim() ? obj.type.trim() : "info";
    const content = typeof obj.content === "string" ? obj.content : "";
    const extra = typeof obj.extra === "string" ? obj.extra : "";
    out.push({ id, publishDate, type, content, extra });
  }
  return out;
}

function normalizeTokenKey(rawKey: unknown): string {
  if (typeof rawKey !== "string") return "";
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("sk-") ? trimmed : `sk-${trimmed}`;
}

function isKeyMaskedOrEmpty(key: string): boolean {
  return !key || key.includes("*") || key.includes("...") || key.includes("…");
}

function maskTokenKey(normalizedKey: string): string {
  if (!normalizedKey) return "";
  if (isKeyMaskedOrEmpty(normalizedKey)) return normalizedKey;
  if (normalizedKey.length <= 10) {
    return `${normalizedKey.slice(0, 5)}***`;
  }
  return `${normalizedKey.slice(0, 7)}...${normalizedKey.slice(-4)}`;
}

function extractTokenItems(rawData: unknown): Record<string, unknown>[] {
  if (Array.isArray(rawData)) {
    return rawData.filter((x): x is Record<string, unknown> => isPlainObject(x));
  }
  if (isPlainObject(rawData)) {
    const items = rawData.items;
    if (Array.isArray(items)) {
      return items.filter((x): x is Record<string, unknown> => isPlainObject(x));
    }
  }
  return [];
}

function mapSelfApiToken(raw: Record<string, unknown>, quotaPerCny: number): SelfApiToken {
  const key = normalizeTokenKey(raw.key);
  const remainQuota = Math.trunc(finiteNumber(raw.remain_quota, 0));
  const usedQuota = Math.trunc(finiteNumber(raw.used_quota, 0));
  return {
    id: Math.trunc(finiteNumber(raw.id, 0)),
    name: typeof raw.name === "string" ? raw.name : "",
    key,
    maskedKey: maskTokenKey(key),
    status: Math.trunc(finiteNumber(raw.status, 1)),
    group: typeof raw.group === "string" ? raw.group : "",
    unlimitedQuota: Boolean(raw.unlimited_quota),
    remainQuota,
    remainCny: quotaToCny(remainQuota, quotaPerCny),
    usedQuota,
    usedCny: quotaToCny(usedQuota, quotaPerCny),
    expiredTime: Math.trunc(finiteNumber(raw.expired_time, -1)),
    createdTime: Math.trunc(finiteNumber(raw.created_time, 0)),
    accessedTime: Math.trunc(finiteNumber(raw.accessed_time, 0)),
  };
}

/**
 * In New API v1.0.0-rc.45, GET /api/token/ may return masked or empty `key` values,
 * while POST /api/token/batch/keys reveals up to 100 raw usable keys in a single request.
 * Falls back to individual POST /api/token/:id/key calls (capped at 10) only when older
 * New API / One API adapters return 404/405/501 for the batch endpoint.
 */
async function hydrateMaskedTokenKeys(
  c: Context<{ Bindings: Env }>,
  provider: DirectProviderConfig,
  loaded: LoadedSessionStore,
  tokens: SelfApiToken[],
  fallbackLimit = MAX_HYDRATE_KEYS,
): Promise<void> {
  const candidates = tokens
    .filter((t) => t.id > 0 && isKeyMaskedOrEmpty(t.key))
    .slice(0, MAX_BATCH_HYDRATE_KEYS);
  if (candidates.length === 0) return;

  try {
    const { res: batchRes } = await authenticatedUpstreamCall(
      c,
      provider,
      loaded,
      "/api/token/batch/keys",
      {
        method: "POST",
        body: { ids: candidates.map((t) => t.id) },
        timeoutMs: 5_000,
      },
    );

    if (batchRes.ok && batchRes.json && batchRes.json.success !== false) {
      const dataObj = isPlainObject(batchRes.json.data) ? batchRes.json.data : null;
      const keysObj = isPlainObject(dataObj?.keys) ? dataObj.keys : dataObj;
      if (keysObj) {
        for (const token of candidates) {
          const rawKey = keysObj[String(token.id)];
          const fullKey = normalizeTokenKey(rawKey);
          if (fullKey && !isKeyMaskedOrEmpty(fullKey)) {
            token.key = fullKey;
            token.maskedKey = maskTokenKey(fullKey);
          }
        }
      }
      return;
    }

    // Only fall back to per-token reveal on older adapters where /batch/keys is unsupported.
    if (batchRes.status !== 404 && batchRes.status !== 405 && batchRes.status !== 501) {
      return;
    }
  } catch {
    return;
  }

  await Promise.allSettled(
    candidates.slice(0, fallbackLimit).map(async (token) => {
      const { res } = await authenticatedUpstreamCall(c, provider, loaded, `/api/token/${token.id}/key`, {
        method: "POST",
        body: {},
        timeoutMs: 4_500,
      });
      if (!res.ok || !res.json || res.json.success === false) return;
      const dataObj = isPlainObject(res.json.data) ? res.json.data : null;
      const rawKey =
        typeof dataObj?.key === "string"
          ? dataObj.key
          : typeof res.json.key === "string"
            ? res.json.key
            : "";
      const fullKey = normalizeTokenKey(rawKey);
      if (fullKey && !isKeyMaskedOrEmpty(fullKey)) {
        token.key = fullKey;
        token.maskedKey = maskTokenKey(fullKey);
      }
    }),
  );
}

export const selfApiRoutes = new Hono<{ Bindings: Env }>();

// Default every response under /api/v1/self-api/* to no-store unless explicitly overridden (/providers, /live-status).
selfApiRoutes.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) {
    c.header("Cache-Control", "no-store");
  }
});

/**
 * 0. GET /api/v1/self-api/providers
 */
selfApiRoutes.get("/providers", async (c) => {
  const providers = (await listDirectProviders(c.env, { includePaused: false })).map(
    toDirectProviderPublicSummary,
  );
  c.header("Cache-Control", "public, max-age=60");
  return c.json({
    ok: true as const,
    defaultProvider: DEFAULT_DIRECT_PROVIDER_SLUG,
    providers,
  });
});

/**
 * 1. GET /api/v1/self-api/live-status
 */
selfApiRoutes.get("/live-status", async (c) => {
  const provider = await resolveRequestProvider(c);
  if (!provider) {
    return providerNotFound(c);
  }

  const now = Date.now();
  const cached = liveStatusCache.get(provider.slug);
  if (cached && cached.expiresAt > now) {
    c.header("Cache-Control", "public, max-age=60");
    return c.json(cached.payload);
  }

  const [statusSettled, pricingSettled] = await Promise.allSettled([
    upstreamCall(provider, "/api/status", { timeoutMs: UPSTREAM_TIMEOUT_MS }),
    upstreamCall(provider, "/api/pricing", { timeoutMs: UPSTREAM_TIMEOUT_MS }),
  ]);

  const statusRes = statusSettled.status === "fulfilled" ? statusSettled.value : null;
  const pricingRes = pricingSettled.status === "fulfilled" ? pricingSettled.value : null;

  const statusOk = Boolean(statusRes?.ok && statusRes.json && statusRes.json.success !== false);
  const pricingOk = Boolean(pricingRes?.ok && pricingRes.json && pricingRes.json.success !== false);

  const statusData = statusOk && isPlainObject(statusRes?.json?.data) ? statusRes.json.data : null;
  const pricingJson = pricingOk ? (pricingRes?.json ?? null) : null;
  const modelCount = Array.isArray(pricingJson?.data) ? pricingJson.data.length : 0;
  const quotaPerCny = effectiveQuotaPerCny(provider);

  const payload: SelfApiLiveStatusPayload = {
    ok: true,
    providerId: provider.slug,
    providerName: provider.name,
    isSelfOperated: provider.isSelfOperated,
    adapter: provider.adapter,
    origin: provider.origin,
    baseUrl: provider.baseUrl,
    fetchedAt: new Date(now).toISOString(),
    systemName:
      typeof statusData?.system_name === "string" && statusData.system_name.trim()
        ? statusData.system_name.trim()
        : provider.name,
    version: typeof statusData?.version === "string" ? statusData.version.trim() : "",
    modelCount,
    publicGroups: mapPublicGroups(pricingJson),
    announcements: mapAnnouncements(statusData),
    rechargeChannels: provider.rechargeChannels,
    shopUrl: getProviderShopUrl(provider),
    qqGroup: provider.qqGroup,
    registerUrl: provider.registerUrl,
    walletUrl: provider.walletUrl,
    registerEnabled: typeof statusData?.register_enabled === "boolean" ? statusData.register_enabled : true,
    emailVerification:
      typeof statusData?.email_verification === "boolean" ? statusData.email_verification : true,
    turnstileCheck: typeof statusData?.turnstile_check === "boolean" ? statusData.turnstile_check : true,
    turnstileSiteKey:
      typeof statusData?.turnstile_site_key === "string" ? statusData.turnstile_site_key.trim() : "",
    passwordLoginEnabled:
      typeof statusData?.password_login_enabled === "boolean"
        ? statusData.password_login_enabled
        : true,
    passwordLoginEncryptionEnabled:
      typeof statusData?.password_login_encryption_enabled === "boolean"
        ? statusData.password_login_encryption_enabled
        : false,
    quotaPerCny,
  };

  if (statusOk && pricingOk) {
    liveStatusCache.set(provider.slug, { payload, expiresAt: now + LIVE_STATUS_CACHE_TTL_MS });
    c.header("Cache-Control", "public, max-age=60");
  } else if (statusOk || pricingOk) {
    liveStatusCache.set(provider.slug, { payload, expiresAt: now + LIVE_STATUS_PARTIAL_TTL_MS });
    c.header("Cache-Control", "public, max-age=60");
  } else {
    c.header("Cache-Control", "no-store");
  }

  return c.json(payload);
});

/**
 * 2. POST /api/v1/self-api/login
 */
selfApiRoutes.post("/login", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let body: {
    username?: unknown;
    password?: unknown;
    turnstileToken?: unknown;
    provider?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const provider = await resolveRequestProvider(c, body.provider);
  if (!provider) {
    return providerNotFound(c);
  }

  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!username || username.length > 128 || !password || password.length > 256) {
    return c.json({ ok: false, error: "invalid_credentials", message: "请输入有效的用户名和密码" }, 400);
  }

  let turnstileToken = "";
  if (body.turnstileToken !== undefined && body.turnstileToken !== null) {
    if (typeof body.turnstileToken !== "string") {
      return c.json({ ok: false, error: "invalid_turnstile_token", message: "人机验证令牌格式无效" }, 400);
    }
    const trimmed = body.turnstileToken.trim();
    if (trimmed.length > 4096 || CONTROL_CHAR_RE.test(trimmed)) {
      return c.json({ ok: false, error: "invalid_turnstile_token", message: "人机验证令牌格式无效" }, 400);
    }
    turnstileToken = trimmed;
  }

  if (!c.env.AUTH_KV) {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  const loginPath = turnstileToken
    ? `/api/user/login?turnstile=${encodeURIComponent(turnstileToken)}`
    : "/api/user/login";

  let upRes: UpstreamCallResult;
  try {
    upRes = await upstreamCall(provider, loginPath, {
      method: "POST",
      body: { username, password },
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: `暂时无法连接到 ${provider.name}，请稍后重试` },
      502,
    );
  }

  if (!upRes.ok || !upRes.json || upRes.json.success !== true) {
    const rawMsg = typeof upRes.json?.message === "string" ? upRes.json.message : "";
    if (TURNSTILE_ERR_RE.test(rawMsg)) {
      return c.json(
        {
          ok: false,
          error: "turnstile_required",
          message: "请先完成人机安全验证后再登录",
        },
        400,
      );
    }
    const status = upRes.status === 400 ? 400 : 401;
    return c.json(
      {
        ok: false,
        error: "login_failed",
        message: sanitizeUpstreamMessage(upRes.json?.message, "账号或密码不正确"),
      },
      status,
    );
  }

  const rawData = isPlainObject(upRes.json.data) ? upRes.json.data : null;
  if (
    rawData &&
    (rawData.verification_required === true ||
      rawData.require_verification === true ||
      rawData.require_2fa === true)
  ) {
    return c.json(
      {
        ok: false,
        error: "two_factor_required",
        message: "该账号已开启二步验证，请切换「访问令牌直连」或前往独立站登录",
      },
      403,
    );
  }

  const rawCookies = extractUpstreamCookies(upRes.headers);
  const accessToken =
    rawData && typeof rawData.access_token === "string" ? rawData.access_token.trim() : "";
  const rawUser = rawData
    ? isPlainObject(rawData.user)
      ? rawData.user
      : rawData
    : null;
  const userId = rawUser ? Math.trunc(finiteNumber(rawUser.id, 0)) : 0;

  if (!rawData || !rawUser || userId <= 0) {
    return c.json(
      { ok: false, error: "upstream_session_missing", message: "上游未返回有效登录会话，请稍后重试" },
      502,
    );
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);
  const user = mapSelfApiUser(rawUser, quotaPerCny);
  const nowIso = new Date().toISOString();

  let providerSession: SelfApiProviderSession;
  if (accessToken) {
    const rawExp = finiteNumber(rawData.access_expires_at, 0);
    const sessionObj = isPlainObject(rawData.session) ? rawData.session : null;
    const sessionId =
      typeof sessionObj?.sid === "string" && sessionObj.sid.trim()
        ? sessionObj.sid.trim()
        : undefined;

    providerSession = {
      authMode: "rc45_bearer",
      providerId: provider.slug,
      userId,
      username: user.username || username,
      accessToken,
      accessExpiresAt: rawExp > 0 ? Math.trunc(rawExp) : undefined,
      refreshCookie: rawCookies || undefined,
      sessionId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } else if (rawCookies) {
    providerSession = {
      authMode: "cookie",
      providerId: provider.slug,
      userId,
      username: user.username || username,
      upstreamCookie: rawCookies,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } else {
    return c.json(
      { ok: false, error: "upstream_session_missing", message: "上游未返回有效登录会话，请稍后重试" },
      502,
    );
  }

  const saved = await saveLoginProviderSession(c, providerSession);
  if (!saved) {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  return c.json({
    ok: true,
    authMode: providerSession.authMode,
    providerId: provider.slug,
    user,
  });
});

/**
 * 2b. POST /api/v1/self-api/login-token (Personal Access Token / PAT direct auth)
 */
selfApiRoutes.post("/login-token", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let body: { accessToken?: unknown; userId?: unknown; provider?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const provider = await resolveRequestProvider(c, body.provider);
  if (!provider) {
    return providerNotFound(c);
  }

  const accessToken = typeof body.accessToken === "string" ? body.accessToken.trim() : "";
  if (
    accessToken.length < 8 ||
    accessToken.length > 512 ||
    /[\s\u0000-\u001f\u007f]/.test(accessToken)
  ) {
    return c.json(
      { ok: false, error: "invalid_access_token", message: "请输入有效的访问令牌（8–512 位，不含空格）" },
      400,
    );
  }

  let explicitUserId: number | undefined;
  if (body.userId !== undefined && body.userId !== null && body.userId !== "") {
    const rawUid = typeof body.userId === "number" ? String(body.userId) : String(body.userId).trim();
    if (!POSITIVE_INT_RE.test(rawUid) || Number(rawUid) <= 0) {
      return c.json({ ok: false, error: "invalid_user_id", message: "用户 ID 必须为正整数" }, 400);
    }
    explicitUserId = Number(rawUid);
  }

  if (!c.env.AUTH_KV) {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  const extraHeaders: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (explicitUserId !== undefined) {
    extraHeaders["New-Api-User"] = String(explicitUserId);
  }

  let selfRes: UpstreamCallResult;
  try {
    selfRes = await upstreamCall(provider, "/api/user/self", {
      method: "GET",
      extraHeaders,
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: `暂时无法连接到 ${provider.name}，请稍后重试` },
      502,
    );
  }

  if (
    !selfRes.ok ||
    !selfRes.json ||
    selfRes.json.success !== true ||
    !isPlainObject(selfRes.json.data)
  ) {
    return c.json(
      {
        ok: false,
        error: "invalid_access_token",
        message: "访问令牌无效、已过期或缺少基础读取权限",
      },
      401,
    );
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);
  const user = mapSelfApiUser(selfRes.json.data, quotaPerCny);
  if (user.id <= 0) {
    return c.json(
      {
        ok: false,
        error: "invalid_access_token",
        message: "访问令牌无效、已过期或缺少基础读取权限",
      },
      401,
    );
  }

  const nowIso = new Date().toISOString();
  const providerSession: SelfApiProviderSession = {
    authMode: "pat",
    providerId: provider.slug,
    userId: user.id,
    username: user.username,
    accessToken,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const saved = await saveLoginProviderSession(c, providerSession);
  if (!saved) {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  return c.json({
    ok: true,
    authMode: "pat" as const,
    providerId: provider.slug,
    user,
  });
});

/**
 * 3. POST /api/v1/self-api/logout
 */
selfApiRoutes.post("/logout", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let bodyProvider: unknown;
  try {
    const rawText = await c.req.text();
    if (rawText.trim()) {
      const parsed: unknown = JSON.parse(rawText);
      if (isPlainObject(parsed)) {
        bodyProvider = parsed.provider;
      }
    }
  } catch {
    // empty or non-JSON body on logout is acceptable
  }

  const provider = await resolveRequestProvider(c, bodyProvider);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];

  if (loaded && ps) {
    if (ps.authMode === "rc45_bearer") {
      try {
        const extraHeaders: Record<string, string> = {
          Origin: provider.origin,
          Referer: `${provider.origin}/`,
        };
        if (ps.accessToken) {
          extraHeaders.Authorization = `Bearer ${ps.accessToken}`;
        }
        if (ps.refreshCookie) {
          extraHeaders.Cookie = ps.refreshCookie;
        }
        if (ps.sessionId) {
          extraHeaders["X-Auth-Session"] = ps.sessionId;
        }
        await upstreamCall(provider, "/api/user/auth/logout", {
          method: "POST",
          extraHeaders,
          timeoutMs: 3_000,
        });
      } catch {
        // upstream logout is best-effort and non-fatal
      }
    } else if (ps.authMode === "cookie") {
      try {
        await upstreamCall(provider, "/api/user/logout", {
          method: "GET",
          session: ps,
          timeoutMs: 3_000,
        });
      } catch {
        // upstream logout is best-effort and non-fatal
      }
    }
    // For `pat`, intentionally do NOT call upstream logout so we never disturb the user's PAT.
    await clearProviderSession(c, loaded, provider.slug);
  } else if (!loaded) {
    await clearProviderSession(c, null, provider.slug);
  }

  return c.json({ ok: true, providerId: provider.slug });
});

/**
 * 4. GET /api/v1/self-api/account
 */
selfApiRoutes.get("/account", async (c) => {
  c.header("Cache-Control", "no-store");
  const provider = await resolveRequestProvider(c);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({
      ok: true,
      providerId: provider.slug,
      authenticated: false,
      user: null,
      groups: [],
    });
  }

  const [selfSettled, groupsSettled] = await Promise.allSettled([
    authenticatedUpstreamCall(c, provider, loaded, "/api/user/self"),
    authenticatedUpstreamCall(c, provider, loaded, "/api/user/self/groups"),
  ]);

  if (selfSettled.status !== "fulfilled") {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取账号信息，请稍后重试" },
      502,
    );
  }

  const { res: selfRes, unauthorized, refreshTransient } = selfSettled.value;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({
      ok: true,
      providerId: provider.slug,
      authenticated: false,
      user: null,
      groups: [],
      sessionExpired: true,
    });
  }

  if (
    !selfRes.ok ||
    !selfRes.json ||
    selfRes.json.success !== true ||
    !isPlainObject(selfRes.json.data)
  ) {
    return c.json(
      {
        ok: false,
        error: "upstream_error",
        message: sanitizeUpstreamMessage(selfRes.json?.message, "无法读取账号余额信息，请稍后重试"),
      },
      502,
    );
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);
  const user = mapSelfApiUser(selfRes.json.data, quotaPerCny);
  let groups: SelfApiAccountGroup[] = [];
  if (groupsSettled.status === "fulfilled") {
    const gRes = groupsSettled.value.res;
    if (gRes.ok && gRes.json && gRes.json.success !== false) {
      groups = mapAccountGroups(gRes.json.data);
    }
  }

  const activeSession = loaded.store.sessions[provider.slug] ?? ps;
  return c.json({
    ok: true,
    providerId: provider.slug,
    authMode: activeSession.authMode,
    authenticated: true,
    user,
    groups,
  });
});

/**
 * 5. POST /api/v1/self-api/topup/redeem
 */
selfApiRoutes.post("/topup/redeem", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let body: { key?: unknown; provider?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const provider = await resolveRequestProvider(c, body.provider);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({ ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` }, 401);
  }

  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (key.length < 4 || key.length > 128 || CONTROL_CHAR_RE.test(key)) {
    return c.json({ ok: false, error: "invalid_redemption_code", message: "请输入有效的兑换码（4–128 位）" }, 400);
  }

  let topupCall: AuthenticatedCallResult;
  try {
    topupCall = await authenticatedUpstreamCall(c, provider, loaded, "/api/user/topup", {
      method: "POST",
      body: { key },
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法连接到充值服务，请稍后重试" },
      502,
    );
  }

  const { res: topupRes, unauthorized, refreshTransient } = topupCall;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(topupRes)) {
    return scopeDeniedResponse(c, "wallet:write");
  }

  if (!topupRes.ok || !topupRes.json || topupRes.json.success !== true) {
    return c.json(
      {
        ok: false,
        error: "redeem_failed",
        message: sanitizeUpstreamMessage(topupRes.json?.message, "兑换码无效、已过期或已被使用"),
      },
      400,
    );
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);
  const rawTopupData = topupRes.json.data;
  const creditedQuota =
    typeof rawTopupData === "number"
      ? Math.trunc(rawTopupData)
      : isPlainObject(rawTopupData)
        ? Math.trunc(finiteNumber(rawTopupData.quota, 0))
        : Math.trunc(finiteNumber(rawTopupData, 0));
  const creditedCny = quotaToCny(creditedQuota, quotaPerCny);

  let refreshedUser: SelfApiUser | null = null;
  try {
    const { res: selfRes } = await authenticatedUpstreamCall(c, provider, loaded, "/api/user/self");
    if (
      selfRes.ok &&
      selfRes.json?.success === true &&
      isPlainObject(selfRes.json.data)
    ) {
      refreshedUser = mapSelfApiUser(selfRes.json.data, quotaPerCny);
    }
  } catch {
    refreshedUser = null;
  }

  return c.json({
    ok: true,
    providerId: provider.slug,
    creditedQuota,
    creditedCny,
    balanceRefreshed: Boolean(refreshedUser),
    user: refreshedUser,
  });
});

/**
 * 6. GET /api/v1/self-api/tokens
 */
selfApiRoutes.get("/tokens", async (c) => {
  c.header("Cache-Control", "no-store");
  const provider = await resolveRequestProvider(c);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({ ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` }, 401);
  }

  let listCall: AuthenticatedCallResult;
  try {
    listCall = await authenticatedUpstreamCall(c, provider, loaded, "/api/token/?p=0&size=50");
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取令牌列表，请稍后重试" },
      502,
    );
  }

  const { res: listRes, unauthorized, refreshTransient } = listCall;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(listRes)) {
    return scopeDeniedResponse(c, "api_key:read");
  }

  if (!listRes.ok || !listRes.json || listRes.json.success !== true) {
    return c.json(
      {
        ok: false,
        error: "tokens_fetch_failed",
        message: sanitizeUpstreamMessage(listRes.json?.message, "获取令牌列表失败，请稍后重试"),
      },
      502,
    );
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);
  const tokens = extractTokenItems(listRes.json.data).map((item) => mapSelfApiToken(item, quotaPerCny));
  await hydrateMaskedTokenKeys(c, provider, loaded, tokens, MAX_HYDRATE_KEYS);

  return c.json({ ok: true, providerId: provider.slug, tokens });
});

/**
 * 7. POST /api/v1/self-api/tokens
 */
selfApiRoutes.post("/tokens", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let body: {
    name?: unknown;
    group?: unknown;
    unlimitedQuota?: unknown;
    remainCny?: unknown;
    expiredTime?: unknown;
    provider?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const provider = await resolveRequestProvider(c, body.provider);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({ ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` }, 401);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > MAX_TOKEN_NAME_LEN) {
    return c.json({ ok: false, error: "invalid_token_name", message: "令牌名称需为 1–50 个字符" }, 400);
  }

  const group = typeof body.group === "string" ? body.group.trim().slice(0, 64) : "";
  const unlimitedQuota = Boolean(body.unlimitedQuota);
  const quotaPerCny = effectiveQuotaPerCny(provider);

  let remainQuota = 0;
  if (!unlimitedQuota) {
    const rawCny = body.remainCny === undefined || body.remainCny === null ? 10 : Number(body.remainCny);
    if (!Number.isFinite(rawCny) || rawCny < 0 || rawCny > 1_000_000) {
      return c.json({ ok: false, error: "invalid_remain_cny", message: "额度上限需为大于等于 0 的有效金额" }, 400);
    }
    remainQuota = Math.round(rawCny * quotaPerCny);
  }

  let expiredTime = -1;
  if (body.expiredTime !== undefined && body.expiredTime !== null) {
    const parsedExp = Number(body.expiredTime);
    if (!Number.isFinite(parsedExp) || !Number.isInteger(parsedExp) || (parsedExp !== -1 && parsedExp < 0)) {
      return c.json({ ok: false, error: "invalid_expired_time", message: "过期时间参数无效" }, 400);
    }
    expiredTime = parsedExp;
  }

  let createCall: AuthenticatedCallResult;
  try {
    createCall = await authenticatedUpstreamCall(c, provider, loaded, "/api/token/", {
      method: "POST",
      body: {
        name,
        group: group || "",
        unlimited_quota: unlimitedQuota,
        remain_quota: remainQuota,
        expired_time: expiredTime,
        model_limits_enabled: false,
        model_limits: "",
      },
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法创建令牌，请稍后重试" },
      502,
    );
  }

  const { res: createRes, unauthorized, refreshTransient } = createCall;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(createRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }

  if (!createRes.ok || !createRes.json || createRes.json.success !== true) {
    return c.json(
      {
        ok: false,
        error: "token_create_failed",
        message: sanitizeUpstreamMessage(createRes.json?.message, "创建令牌失败，请稍后重试"),
      },
      400,
    );
  }

  let tokens: SelfApiToken[] = [];
  try {
    const { res: listRes } = await authenticatedUpstreamCall(c, provider, loaded, "/api/token/?p=0&size=50");
    if (listRes.ok && listRes.json && listRes.json.success !== false) {
      tokens = extractTokenItems(listRes.json.data).map((item) => mapSelfApiToken(item, quotaPerCny));
    }
  } catch {
    tokens = [];
  }

  const matched = tokens
    .filter((t) => t.name === name)
    .sort((a, b) => b.createdTime - a.createdTime || b.id - a.id);
  const createdToken = matched[0] ?? null;

  if (createdToken && isKeyMaskedOrEmpty(createdToken.key)) {
    await hydrateMaskedTokenKeys(c, provider, loaded, [createdToken], 1);
  }

  return c.json({
    ok: true,
    providerId: provider.slug,
    createdToken,
    tokens,
  });
});

/**
 * 8. PUT /api/v1/self-api/tokens/:id/status
 */
selfApiRoutes.put("/tokens/:id/status", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let body: { status?: unknown; provider?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const provider = await resolveRequestProvider(c, body.provider);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({ ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` }, 401);
  }

  const rawId = (c.req.param("id") || "").trim();
  if (!POSITIVE_INT_RE.test(rawId) || Number(rawId) <= 0) {
    return c.json({ ok: false, error: "invalid_token_id", message: "令牌编号无效" }, 400);
  }
  const id = Number(rawId);

  const status = body.status;
  if (status !== 1 && status !== 2) {
    return c.json(
      { ok: false, error: "invalid_status", message: "令牌状态仅支持启用（1）或禁用（2）" },
      400,
    );
  }

  let updateCall: AuthenticatedCallResult;
  try {
    updateCall = await authenticatedUpstreamCall(c, provider, loaded, "/api/token/?status_only=true", {
      method: "PUT",
      body: { id, status },
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法更新令牌状态，请稍后重试" },
      502,
    );
  }

  const { res: updateRes, unauthorized, refreshTransient } = updateCall;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(updateRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }

  if (!updateRes.ok || !updateRes.json || updateRes.json.success !== true) {
    return c.json(
      {
        ok: false,
        error: "token_status_failed",
        message: sanitizeUpstreamMessage(updateRes.json?.message, "更新令牌状态失败，请稍后重试"),
      },
      400,
    );
  }

  return c.json({ ok: true, providerId: provider.slug, id, status });
});

/**
 * 9. DELETE /api/v1/self-api/tokens/:id
 */
selfApiRoutes.delete("/tokens/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  let bodyProvider: unknown;
  try {
    const rawText = await c.req.text();
    if (rawText.trim()) {
      const parsed: unknown = JSON.parse(rawText);
      if (isPlainObject(parsed)) {
        bodyProvider = parsed.provider;
      }
    }
  } catch {
    // empty or non-JSON body on delete is acceptable
  }

  const provider = await resolveRequestProvider(c, bodyProvider);
  if (!provider) {
    return providerNotFound(c);
  }

  const loaded = await loadSelfSessionStore(c);
  const ps = loaded?.store.sessions[provider.slug];
  if (!loaded || !ps) {
    return c.json({ ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` }, 401);
  }

  const rawId = (c.req.param("id") || "").trim();
  if (!POSITIVE_INT_RE.test(rawId) || Number(rawId) <= 0) {
    return c.json({ ok: false, error: "invalid_token_id", message: "令牌编号无效" }, 400);
  }
  const id = Number(rawId);

  let delCall: AuthenticatedCallResult;
  try {
    delCall = await authenticatedUpstreamCall(c, provider, loaded, `/api/token/${id}`, {
      method: "DELETE",
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法删除令牌，请稍后重试" },
      502,
    );
  }

  const { res: delRes, unauthorized, refreshTransient } = delCall;
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSession(c, loaded, provider.slug);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(delRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }

  if (!delRes.ok || !delRes.json || delRes.json.success !== true) {
    return c.json(
      {
        ok: false,
        error: "token_delete_failed",
        message: sanitizeUpstreamMessage(delRes.json?.message, "删除令牌失败，请稍后重试"),
      },
      400,
    );
  }

  return c.json({ ok: true, providerId: provider.slug, id });
});
