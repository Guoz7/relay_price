import { Hono, type Context } from "hono";
import type { Env } from "../env.js";
import {
  DEFAULT_DIRECT_PROVIDER_SLUG,
  DEFAULT_QUOTA_PER_CNY,
  ProviderRegistryUnavailableError,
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
const MAX_TOKEN_NAME_BYTES = 50;
const MAX_TOKEN_GROUP_LEN = 64;
const DEFAULT_TOKENS_PAGE = 1;
const DEFAULT_TOKENS_PAGE_SIZE = 50;
const MAX_TOKENS_PAGE = 1000;
const MAX_TOKENS_PAGE_SIZE = 100;

const PRIVATE_GROUP_RE = /^(?:自用|gptweek-|p-[0-9a-f]{4}|internal|admin)/i;
const SESSION_TOKEN_RE = /^[0-9a-f]{64}$/i;
const POSITIVE_INT_RE = /^\d{1,12}$/;
const PROVIDER_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const TURNSTILE_ERR_RE = /turnstile|人机验证|人机安全验证/i;
const PASSWORD_ENCRYPTION_ERR_RE = /password_encrypted|encryption_key|encrypted password|密码加密|加密登录|加密密码/i;
const WAF_COOKIE_RE = /^(?:__cf_bm|cf_clearance|__cflb|__cfduid|acw_tc|acw_sc__v2|cdn_sec_tc|SERVERID)$/i;

const VALID_ADAPTERS = new Set<DirectProviderAdapter>(["new-api-rc45", "new-api-cookie", "one-api"]);
const REVOKED_ERROR_CODES = new Set([
  "AUTH_SESSION_REVOKED",
  "AUTH_SESSION_MISMATCH",
  "AUTH_REFRESH_TOKEN_INVALID",
  "AUTH_TOKEN_INVALID",
  "AUTH_UNAUTHORIZED",
  "AUTH_TOKEN_EXPIRED",
  "AUTH_USER_DISABLED",
]);

const UTF8_ENCODER = new TextEncoder();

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
  upstreamReachable: boolean;
  partial: boolean;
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
  ratio: number | null;
  desc: string;
}

export interface SelfApiToken {
  id: number;
  name: string;
  key: string;
  maskedKey: string;
  canReveal: boolean;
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
  providerOrigin: string;
  providerAdapter: DirectProviderAdapter;
  providerUpdatedAt?: string;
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

interface LoadedProviderSession {
  slug: string;
  tokenHash: string;
  kvKey: string;
  legacyKvKey: string | null;
  session: SelfApiProviderSession;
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
  | { state: "transient" }
  | { state: "mismatch" };

interface AuthenticatedCallResult {
  res: UpstreamCallResult;
  unauthorized: boolean;
  refreshTransient?: boolean;
  providerMismatch?: boolean;
}

interface LiveStatusCacheEntry {
  payload: SelfApiLiveStatusPayload;
  expiresAt: number;
  maxAgeSec: number;
}

const liveStatusCache = new Map<string, LiveStatusCacheEntry>();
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

export function getProviderSessionCookieName(slug: string): string {
  const clean = slug.trim().toLowerCase();
  return clean === DEFAULT_DIRECT_PROVIDER_SLUG
    ? SELF_SESSION_COOKIE
    : `${SELF_SESSION_COOKIE}_${clean}`;
}

function getProviderSessionKvKey(slug: string, tokenHash: string): string {
  return `${SELF_KV_PREFIX}${slug}:${tokenHash}`;
}

function getLegacyAgentiedKvKey(tokenHash: string): string {
  return `${SELF_KV_PREFIX}${tokenHash}`;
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
  const digest = await crypto.subtle.digest("SHA-256", UTF8_ENCODER.encode(input));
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

function parseOptionalRatio(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function sanitizeUpstreamMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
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

function buildProviderSessionCookie(
  req: Request,
  slug: string,
  token: string,
  maxAgeSec: number,
): string {
  const secure = isLocalDevHttpRequest(req) ? "" : "; Secure";
  const cookieName = getProviderSessionCookieName(slug);
  return `${cookieName}=${token}; Path=/api/v1/self-api; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAgeSec}`;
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

function hasNonWafSessionCookie(cookieHeader: string): boolean {
  const map = parseCookieHeaderToMap(cookieHeader);
  for (const [name, value] of map.entries()) {
    if (value && !WAF_COOKIE_RE.test(name)) {
      return true;
    }
  }
  return false;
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

function providerRegistryUnavailable(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json(
    { ok: false, error: "provider_registry_unavailable", message: "供应商配置服务暂不可用，请稍后重试" },
    503,
  );
}

function sessionStoreUnavailable(c: Context<{ Bindings: Env }>, message = "会话存储服务暂不可用，请稍后重试") {
  c.header("Cache-Control", "no-store");
  return c.json(
    { ok: false, error: "session_store_unavailable", message },
    503,
  );
}

function providerConfigChangedResponse(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json(
    { ok: false, error: "session_expired", message: "供应商配置已变更，请重新登录" },
    401,
  );
}

function invalidJsonResponse(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
}

async function parseRequiredJsonObjectBody(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false };
  }
  return { ok: true, body: parsed };
}

async function parseOptionalJsonObjectBody(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  let rawText = "";
  try {
    rawText = await c.req.text();
  } catch {
    return { ok: false };
  }
  if (!rawText.trim()) {
    return { ok: true, body: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false };
  }
  return { ok: true, body: parsed };
}

function extractRequestedProviderSlug(
  c: Context<{ Bindings: Env }>,
  bodyProvider?: unknown,
):
  | { ok: true; slug: string }
  | { ok: false; response: Response } {
  if (bodyProvider !== undefined && bodyProvider !== null && typeof bodyProvider !== "string") {
    c.header("Cache-Control", "no-store");
    return {
      ok: false,
      response: c.json({ ok: false, error: "invalid_provider", message: "供应商参数格式无效" }, 400),
    };
  }
  const fromBody = typeof bodyProvider === "string" ? bodyProvider.trim().toLowerCase() : "";
  const fromQuery = (c.req.query("provider") || "").trim().toLowerCase();
  if (fromBody && fromQuery && fromBody !== fromQuery) {
    c.header("Cache-Control", "no-store");
    return {
      ok: false,
      response: c.json(
        { ok: false, error: "provider_conflict", message: "请求路径与正文中的供应商标识不一致" },
        400,
      ),
    };
  }

  const slug = fromBody || fromQuery || DEFAULT_DIRECT_PROVIDER_SLUG;
  if (!PROVIDER_SLUG_RE.test(slug)) {
    return { ok: false, response: providerNotFound(c) };
  }
  return { ok: true, slug };
}

async function resolveRequestProvider(
  c: Context<{ Bindings: Env }>,
  bodyProvider?: unknown,
): Promise<
  | { ok: true; provider: DirectProviderConfig }
  | { ok: false; response: Response }
> {
  const extracted = extractRequestedProviderSlug(c, bodyProvider);
  if (!extracted.ok) {
    return extracted;
  }
  try {
    const provider = await resolveDirectProvider(c.env, extracted.slug);
    if (!provider) {
      return { ok: false, response: providerNotFound(c) };
    }
    return { ok: true, provider };
  } catch (err: unknown) {
    if (err instanceof ProviderRegistryUnavailableError) {
      return { ok: false, response: providerRegistryUnavailable(c) };
    }
    throw err;
  }
}

function hasValidSessionCredentials(rec: Record<string, unknown>): boolean {
  const authMode = rec.authMode;
  if (authMode !== "rc45_bearer" && authMode !== "pat" && authMode !== "cookie") return false;
  if (typeof rec.userId !== "number" || !Number.isInteger(rec.userId) || rec.userId <= 0) return false;
  if (typeof rec.providerId !== "string" || !rec.providerId.trim()) return false;
  if (authMode === "cookie") {
    return typeof rec.upstreamCookie === "string" && rec.upstreamCookie.length > 0;
  }
  return typeof rec.accessToken === "string" && rec.accessToken.length > 0;
}

function parseStoredProviderSession(
  raw: unknown,
  opts?: { legacyAgentiedDefaults?: boolean },
): SelfApiProviderSession | null {
  if (!isPlainObject(raw)) return null;

  // Legacy v1 flat session compatibility (maps to flagship agentied bound strictly to SELF_ORIGIN + new-api-rc45)
  if (
    opts?.legacyAgentiedDefaults &&
    raw.authMode === undefined &&
    typeof raw.userId === "number" &&
    Number.isInteger(raw.userId) &&
    raw.userId > 0 &&
    typeof raw.upstreamCookie === "string" &&
    raw.upstreamCookie.length > 0
  ) {
    return {
      authMode: "cookie",
      providerId: DEFAULT_DIRECT_PROVIDER_SLUG,
      providerOrigin: SELF_ORIGIN,
      providerAdapter: "new-api-rc45",
      userId: raw.userId,
      username: typeof raw.username === "string" ? raw.username : "",
      upstreamCookie: raw.upstreamCookie,
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    };
  }

  if (!hasValidSessionCredentials(raw)) return null;

  const providerId = String(raw.providerId).trim().toLowerCase();
  let providerOrigin =
    typeof raw.providerOrigin === "string" ? raw.providerOrigin.trim() : "";
  let providerAdapter =
    typeof raw.providerAdapter === "string" ? (raw.providerAdapter.trim() as DirectProviderAdapter) : undefined;

  if (opts?.legacyAgentiedDefaults && providerId === DEFAULT_DIRECT_PROVIDER_SLUG) {
    if (!providerOrigin) providerOrigin = SELF_ORIGIN;
    if (!providerAdapter) providerAdapter = "new-api-rc45";
  }

  if (!providerOrigin || !providerAdapter || !VALID_ADAPTERS.has(providerAdapter)) {
    return null;
  }

  return {
    authMode: raw.authMode as SelfApiAuthMode,
    providerId,
    providerOrigin,
    providerAdapter,
    providerUpdatedAt: typeof raw.providerUpdatedAt === "string" ? raw.providerUpdatedAt : undefined,
    userId: raw.userId as number,
    username: typeof raw.username === "string" ? raw.username : "",
    accessToken: typeof raw.accessToken === "string" ? raw.accessToken : undefined,
    accessExpiresAt:
      typeof raw.accessExpiresAt === "number" && Number.isFinite(raw.accessExpiresAt)
        ? Math.trunc(raw.accessExpiresAt)
        : undefined,
    refreshCookie: typeof raw.refreshCookie === "string" ? raw.refreshCookie : undefined,
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : undefined,
    upstreamCookie: typeof raw.upstreamCookie === "string" ? raw.upstreamCookie : undefined,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
  };
}

function isSessionBoundToProvider(
  session: SelfApiProviderSession,
  provider: DirectProviderConfig,
): boolean {
  return (
    session.providerId === provider.slug &&
    session.providerOrigin === provider.origin &&
    session.providerAdapter === provider.adapter
  );
}

/**
 * P0-4: Loads ONLY the requested provider's isolated KV session (`self_s:${slug}:${tokenHash}`).
 * For flagship `agentied`, also reads legacy `self_s:${tokenHash}` (v1 flat or v2 map) for
 * zero-downtime migration while still strictly verifying origin+adapter binding before use.
 * Surfaces KV read failures as `session_store_unavailable` instead of pretending anonymous.
 */
async function loadProviderSession(
  c: Context<{ Bindings: Env }>,
  slug: string,
): Promise<
  | { ok: true; loaded: LoadedProviderSession | null }
  | { ok: false; error: "session_store_unavailable" }
> {
  const cookieName = getProviderSessionCookieName(slug);
  const token = readCookie(c.req.header("cookie"), cookieName);
  if (!token || !SESSION_TOKEN_RE.test(token)) {
    return { ok: true, loaded: null };
  }
  if (!c.env.AUTH_KV) {
    return { ok: false, error: "session_store_unavailable" };
  }

  const tokenHash = await sha256Hex(token);
  const kvKey = getProviderSessionKvKey(slug, tokenHash);

  let raw: unknown;
  try {
    raw = await c.env.AUTH_KV.get<unknown>(kvKey, "json");
  } catch {
    return { ok: false, error: "session_store_unavailable" };
  }

  if (raw !== null && raw !== undefined) {
    const parsed = parseStoredProviderSession(raw, { legacyAgentiedDefaults: false });
    if (parsed) {
      return {
        ok: true,
        loaded: {
          slug,
          tokenHash,
          kvKey,
          legacyKvKey: null,
          session: parsed,
        },
      };
    }
    return { ok: true, loaded: null };
  }

  // Zero-downtime read compatibility for legacy `agentied` records stored under `self_s:${tokenHash}`
  if (slug === DEFAULT_DIRECT_PROVIDER_SLUG) {
    const legacyKvKey = getLegacyAgentiedKvKey(tokenHash);
    let legacyRaw: unknown;
    try {
      legacyRaw = await c.env.AUTH_KV.get<unknown>(legacyKvKey, "json");
    } catch {
      return { ok: false, error: "session_store_unavailable" };
    }

    if (isPlainObject(legacyRaw)) {
      let candidate: unknown = legacyRaw;
      if (legacyRaw.v === 2 && isPlainObject(legacyRaw.sessions)) {
        candidate = legacyRaw.sessions[DEFAULT_DIRECT_PROVIDER_SLUG];
      }
      const parsed = parseStoredProviderSession(candidate, { legacyAgentiedDefaults: true });
      if (parsed) {
        return {
          ok: true,
          loaded: {
            slug,
            tokenHash,
            kvKey,
            legacyKvKey,
            session: parsed,
          },
        };
      }
    }
  }

  return { ok: true, loaded: null };
}

async function persistProviderSession(
  env: Env,
  kvKey: string,
  session: SelfApiProviderSession,
): Promise<void> {
  if (!env.AUTH_KV) {
    throw new Error("session_store_unavailable");
  }
  await env.AUTH_KV.put(kvKey, JSON.stringify(session), {
    expirationTtl: SELF_SESSION_TTL_SEC,
  });
}

async function saveLoginProviderSession(
  c: Context<{ Bindings: Env }>,
  provider: DirectProviderConfig,
  providerSession: SelfApiProviderSession,
): Promise<boolean> {
  if (!c.env.AUTH_KV) return false;

  const cookieName = getProviderSessionCookieName(provider.slug);
  const existingToken = readCookie(c.req.header("cookie"), cookieName);
  const oldTokenHash =
    existingToken && SESSION_TOKEN_RE.test(existingToken)
      ? await sha256Hex(existingToken)
      : null;

  // Always rotate ONLY this provider's cookie token to prevent session fixation without touching other providers.
  const newToken = randomHex(32);
  const newTokenHash = await sha256Hex(newToken);
  const newKvKey = getProviderSessionKvKey(provider.slug, newTokenHash);

  try {
    await persistProviderSession(c.env, newKvKey, providerSession);
  } catch {
    return false;
  }

  if (oldTokenHash && oldTokenHash !== newTokenHash) {
    try {
      await c.env.AUTH_KV.delete(getProviderSessionKvKey(provider.slug, oldTokenHash));
    } catch {
      // non-fatal cleanup of rotated key
    }
    if (provider.slug === DEFAULT_DIRECT_PROVIDER_SLUG) {
      try {
        await c.env.AUTH_KV.delete(getLegacyAgentiedKvKey(oldTokenHash));
      } catch {
        // non-fatal cleanup of legacy key
      }
    }
  }

  c.header(
    "Set-Cookie",
    buildProviderSessionCookie(c.req.raw, provider.slug, newToken, SELF_SESSION_TTL_SEC),
    { append: true },
  );
  return true;
}

async function clearProviderSessionBestEffort(
  c: Context<{ Bindings: Env }>,
  slug: string,
  loaded: LoadedProviderSession | null,
): Promise<void> {
  if (loaded && c.env.AUTH_KV) {
    try {
      await c.env.AUTH_KV.delete(loaded.kvKey);
    } catch {
      // ignore KV delete error on best-effort expiration cleanup
    }
    if (loaded.legacyKvKey && loaded.legacyKvKey !== loaded.kvKey) {
      try {
        await c.env.AUTH_KV.delete(loaded.legacyKvKey);
      } catch {
        // ignore legacy KV delete error
      }
    }
  }
  c.header("Set-Cookie", buildProviderSessionCookie(c.req.raw, slug, "", 0), { append: true });
}

async function clearProviderSessionStrict(
  c: Context<{ Bindings: Env }>,
  slug: string,
  loaded: LoadedProviderSession | null,
): Promise<boolean> {
  if (loaded) {
    if (!c.env.AUTH_KV) return false;
    try {
      await c.env.AUTH_KV.delete(loaded.kvKey);
      if (loaded.legacyKvKey && loaded.legacyKvKey !== loaded.kvKey) {
        await c.env.AUTH_KV.delete(loaded.legacyKvKey);
      }
    } catch {
      return false;
    }
  }
  c.header("Set-Cookie", buildProviderSessionCookie(c.req.raw, slug, "", 0), { append: true });
  return true;
}

async function requireBoundProviderSession(
  c: Context<{ Bindings: Env }>,
  provider: DirectProviderConfig,
): Promise<
  | { ok: true; loaded: LoadedProviderSession }
  | { ok: false; response: Response }
> {
  const sessionLoad = await loadProviderSession(c, provider.slug);
  if (!sessionLoad.ok) {
    return { ok: false, response: sessionStoreUnavailable(c) };
  }
  const loaded = sessionLoad.loaded;
  if (!loaded) {
    c.header("Cache-Control", "no-store");
    return {
      ok: false,
      response: c.json(
        { ok: false, error: "unauthenticated", message: `请先登录 ${provider.name} 账号` },
        401,
      ),
    };
  }
  if (!isSessionBoundToProvider(loaded.session, provider)) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return { ok: false, response: providerConfigChangedResponse(c) };
  }
  return { ok: true, loaded };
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
  if (options.session && !isSessionBoundToProvider(options.session, provider)) {
    throw new Error("provider_session_mismatch");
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
  scopeKind: "profile:read" | "api_key:write" | "api_key:read" | "api_key:reveal" | "wallet:write",
) {
  c.header("Cache-Control", "no-store");
  const message =
    scopeKind === "profile:read"
      ? "该访问令牌缺少「基础资料读取」权限（profile:read）"
      : scopeKind === "api_key:write"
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
  if (code === "AUTH_SESSION_REQUIRED" || code === "AUTH_INSUFFICIENT_PRIVILEGE") {
    return false;
  }
  if (
    res.status === 401 ||
    REVOKED_ERROR_CODES.has(code) ||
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
  loaded: LoadedProviderSession,
  failedAccessToken?: string,
): Promise<RefreshRc45Result> {
  const current = loaded.session;
  if (!isSessionBoundToProvider(current, provider)) {
    return { state: "mismatch" };
  }
  if (current.authMode !== "rc45_bearer" || !current.refreshCookie) {
    return { state: "revoked" };
  }
  // If a sibling concurrent call already rotated the token away from the one that failed, reuse it!
  if (failedAccessToken && current.accessToken && current.accessToken !== failedAccessToken) {
    return { state: "ok", session: current };
  }

  const key = `${loaded.tokenHash}:${provider.slug}`;
  const existingPromise = inflightRefreshes.get(key);
  if (existingPromise) {
    const outcome = await existingPromise;
    if (outcome.state === "ok") {
      loaded.session = outcome.session;
    }
    return outcome;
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
        // P1-4: Check definitive revoked codes FIRST (including 409 AUTH_SESSION_MISMATCH!)
        if (REVOKED_ERROR_CODES.has(code)) {
          return { state: "revoked" };
        }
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
        if (refreshRes.status === 401) {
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

      // P1-4: Require KV write confirmation before reporting refreshed credentials as active.
      if (!c.env.AUTH_KV) {
        return { state: "transient" };
      }
      try {
        await persistProviderSession(c.env, loaded.kvKey, updated);
      } catch {
        return { state: "transient" };
      }

      if (loaded.legacyKvKey && loaded.legacyKvKey !== loaded.kvKey) {
        try {
          await c.env.AUTH_KV.delete(loaded.legacyKvKey);
          loaded.legacyKvKey = null;
        } catch {
          // non-fatal legacy key cleanup after new key is safely persisted
        }
      }

      loaded.session = updated;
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
  loaded: LoadedProviderSession,
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<AuthenticatedCallResult> {
  if (!isSessionBoundToProvider(loaded.session, provider)) {
    return {
      res: { status: 401, ok: false, headers: new Headers(), json: null },
      unauthorized: false,
      providerMismatch: true,
    };
  }

  let session = loaded.session;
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
    if (proactiveOutcome.state === "mismatch") {
      return {
        res: { status: 401, ok: false, headers: new Headers(), json: null },
        unauthorized: false,
        providerMismatch: true,
      };
    }
    if (proactiveOutcome.state === "ok") {
      session = proactiveOutcome.session;
    } else if (proactiveOutcome.state === "revoked" && session.accessExpiresAt <= nowSec) {
      return {
        res: { status: 401, ok: false, headers: new Headers(), json: null },
        unauthorized: true,
      };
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
      if (reactiveOutcome.state === "mismatch") {
        return { res, unauthorized: false, providerMismatch: true };
      }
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
      out.push({ name, ratio: parseOptionalRatio(obj.ratio), desc });
    }
    return out;
  }
  if (rawData && typeof rawData === "object") {
    for (const [rawName, val] of Object.entries(rawData as Record<string, unknown>)) {
      const name = rawName.trim();
      if (!name) continue;
      if (typeof val === "string") {
        out.push({ name, ratio: null, desc: val });
      } else if (val && typeof val === "object") {
        const obj = val as Record<string, unknown>;
        const desc =
          typeof obj.desc === "string"
            ? obj.desc
            : typeof obj.description === "string"
              ? obj.description
              : "";
        out.push({ name, ratio: parseOptionalRatio(obj.ratio), desc });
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

function extractTokenTotal(rawData: unknown, fallbackLen: number): number {
  if (isPlainObject(rawData) && rawData.total !== undefined && rawData.total !== null) {
    const n = Number(rawData.total);
    if (Number.isFinite(n) && n >= 0) {
      return Math.trunc(n);
    }
  }
  return fallbackLen;
}

function buildUpstreamTokenListPath(
  provider: DirectProviderConfig,
  page: number,
  size: number,
): string {
  // rc.45 & modern New API use 1-indexed `p`; legacy One API uses 0-indexed `p`.
  const upstreamPage = provider.adapter === "one-api" ? Math.max(0, page - 1) : page;
  return `/api/token/?p=${upstreamPage}&size=${size}`;
}

/**
 * P0-2: Maps token metadata with ZERO plaintext secrets (`key` is always `""`).
 * Plaintext reveal is ONLY performed on explicit user action via `POST /tokens/:id/reveal`.
 */
function mapSelfApiToken(raw: Record<string, unknown>, quotaPerCny: number): SelfApiToken {
  const id = Math.trunc(finiteNumber(raw.id, 0));
  const normalizedRaw = normalizeTokenKey(raw.key);
  const maskedKey = normalizedRaw ? maskTokenKey(normalizedRaw) : "";
  const remainQuota = Math.trunc(finiteNumber(raw.remain_quota, 0));
  const usedQuota = Math.trunc(finiteNumber(raw.used_quota, 0));
  return {
    id,
    name: typeof raw.name === "string" ? raw.name : "",
    key: "",
    maskedKey,
    canReveal: id > 0,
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
  try {
    const providers = (await listDirectProviders(c.env, { includePaused: false })).map(
      toDirectProviderPublicSummary,
    );
    const defaultProvider =
      providers.find((p) => p.slug === DEFAULT_DIRECT_PROVIDER_SLUG)?.slug ??
      providers[0]?.slug ??
      null;
    c.header("Cache-Control", "public, max-age=60");
    return c.json({
      ok: true as const,
      defaultProvider,
      providers,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderRegistryUnavailableError) {
      return providerRegistryUnavailable(c);
    }
    throw err;
  }
});

/**
 * 1. GET /api/v1/self-api/live-status
 */
selfApiRoutes.get("/live-status", async (c) => {
  const resolved = await resolveRequestProvider(c);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const now = Date.now();
  const cached = liveStatusCache.get(provider.slug);
  if (cached && cached.expiresAt > now) {
    c.header("Cache-Control", `public, max-age=${cached.maxAgeSec}`);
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
  const upstreamReachable = statusOk || pricingOk;
  const partial = statusOk !== pricingOk;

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
    upstreamReachable,
    partial,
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
    liveStatusCache.set(provider.slug, {
      payload,
      expiresAt: now + LIVE_STATUS_CACHE_TTL_MS,
      maxAgeSec: 60,
    });
    c.header("Cache-Control", "public, max-age=60");
  } else if (partial) {
    liveStatusCache.set(provider.slug, {
      payload,
      expiresAt: now + LIVE_STATUS_PARTIAL_TTL_MS,
      maxAgeSec: 10,
    });
    c.header("Cache-Control", "public, max-age=10");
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

  const bodyParsed = await parseRequiredJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }
  const body = bodyParsed.body;

  const resolved = await resolveRequestProvider(c, body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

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
    return sessionStoreUnavailable(c);
  }

  // P1-10: If live status already revealed password encryption is required on this provider, reject cleanly upfront.
  const cachedStatus = liveStatusCache.get(provider.slug);
  if (
    cachedStatus &&
    cachedStatus.expiresAt > Date.now() &&
    cachedStatus.payload.passwordLoginEncryptionEnabled
  ) {
    return c.json(
      {
        ok: false,
        error: "password_encryption_required",
        message: "目标站已开启登录密码加密，请切换「访问令牌直连」方式登录",
      },
      400,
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
    const rawCode =
      typeof upRes.json?.code === "string" ? upRes.json.code.trim().toUpperCase() : "";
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
    if (
      rawCode === "PASSWORD_ENCRYPTION_REQUIRED" ||
      PASSWORD_ENCRYPTION_ERR_RE.test(rawMsg)
    ) {
      return c.json(
        {
          ok: false,
          error: "password_encryption_required",
          message: "目标站已开启登录密码加密，请切换「访问令牌直连」方式登录",
        },
        400,
      );
    }
    if (upRes.status === 409 || rawCode === "AUTH_SESSION_LIMIT") {
      return c.json(
        {
          ok: false,
          error: "session_limit_reached",
          message: "该账号在目标站的登录会话数已达上限，请先清理旧会话或使用访问令牌直连",
        },
        409,
      );
    }
    if (upRes.status === 429) {
      return c.json(
        {
          ok: false,
          error: "upstream_rate_limited",
          message: "目标站登录请求过于频繁，请稍后再试",
        },
        429,
      );
    }
    if (upRes.status >= 500) {
      return c.json(
        {
          ok: false,
          error: "upstream_error",
          message: `${provider.name} 服务暂时不可用，请稍后重试`,
        },
        502,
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

  // P1-11: Adapter-aware credential validation (reject WAF-only cookies; never downgrade rc.45 to cookie mode).
  let providerSession: SelfApiProviderSession;
  if (provider.adapter === "new-api-rc45") {
    if (!accessToken) {
      return c.json(
        {
          ok: false,
          error: "upstream_session_missing",
          message: "上游未返回有效登录令牌，请稍后重试或改用访问令牌直连",
        },
        502,
      );
    }
    const rawExp = finiteNumber(rawData.access_expires_at, 0);
    const sessionObj = isPlainObject(rawData.session) ? rawData.session : null;
    const sessionId =
      typeof sessionObj?.sid === "string" && sessionObj.sid.trim()
        ? sessionObj.sid.trim()
        : undefined;

    providerSession = {
      authMode: "rc45_bearer",
      providerId: provider.slug,
      providerOrigin: provider.origin,
      providerAdapter: provider.adapter,
      providerUpdatedAt: provider.updatedAt,
      userId,
      username: user.username || username,
      accessToken,
      accessExpiresAt: rawExp > 0 ? Math.trunc(rawExp) : undefined,
      refreshCookie: rawCookies && hasNonWafSessionCookie(rawCookies) ? rawCookies : undefined,
      sessionId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } else {
    if (!rawCookies || !hasNonWafSessionCookie(rawCookies)) {
      return c.json(
        {
          ok: false,
          error: "upstream_session_missing",
          message: "上游未返回有效登录会话，请稍后重试",
        },
        502,
      );
    }
    providerSession = {
      authMode: "cookie",
      providerId: provider.slug,
      providerOrigin: provider.origin,
      providerAdapter: provider.adapter,
      providerUpdatedAt: provider.updatedAt,
      userId,
      username: user.username || username,
      upstreamCookie: rawCookies,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const saved = await saveLoginProviderSession(c, provider, providerSession);
  if (!saved) {
    return sessionStoreUnavailable(c);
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

  const bodyParsed = await parseRequiredJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }
  const body = bodyParsed.body;

  const resolved = await resolveRequestProvider(c, body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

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
    return sessionStoreUnavailable(c);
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

  // P1-10: Distinguish PAT missing profile:read scope, rate limiting, and 5xx from invalid token.
  if (isAccessTokenScopeDenied(selfRes)) {
    return scopeDeniedResponse(c, "profile:read");
  }
  if (selfRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "目标站请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (selfRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 服务暂时不可用，请稍后重试` },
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
    providerOrigin: provider.origin,
    providerAdapter: provider.adapter,
    providerUpdatedAt: provider.updatedAt,
    userId: user.id,
    username: user.username,
    accessToken,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const saved = await saveLoginProviderSession(c, provider, providerSession);
  if (!saved) {
    return sessionStoreUnavailable(c);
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
 * P0-1 & P0-4: Always allows local logout even if provider is paused/deleted or changed origin/adapter.
 */
selfApiRoutes.post("/logout", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const bodyParsed = await parseOptionalJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }

  const extracted = extractRequestedProviderSlug(c, bodyParsed.body.provider);
  if (!extracted.ok) {
    return extracted.response;
  }
  const slug = extracted.slug;

  const sessionLoad = await loadProviderSession(c, slug);
  if (!sessionLoad.ok) {
    return sessionStoreUnavailable(c, "退出失败，请稍后重试");
  }
  const loaded = sessionLoad.loaded;

  // Resolve provider best-effort; paused/deleted/unavailable providers still permit local logout.
  let provider: DirectProviderConfig | null = null;
  try {
    provider = await resolveDirectProvider(c.env, slug);
  } catch {
    provider = null;
  }

  if (loaded && provider && isSessionBoundToProvider(loaded.session, provider)) {
    const ps = loaded.session;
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
  }

  const cleared = await clearProviderSessionStrict(c, slug, loaded);
  if (!cleared) {
    return sessionStoreUnavailable(c, "退出失败，请稍后重试");
  }

  return c.json({ ok: true, providerId: slug });
});

/**
 * 4. GET /api/v1/self-api/account
 */
selfApiRoutes.get("/account", async (c) => {
  c.header("Cache-Control", "no-store");
  const resolved = await resolveRequestProvider(c);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const sessionLoad = await loadProviderSession(c, provider.slug);
  if (!sessionLoad.ok) {
    return sessionStoreUnavailable(c);
  }
  const loaded = sessionLoad.loaded;
  if (!loaded) {
    return c.json({
      ok: true,
      providerId: provider.slug,
      authenticated: false,
      user: null,
      groups: [],
    });
  }

  // P0-1: Verify immutable provider identity BEFORE any authenticated upstream call or refresh!
  if (!isSessionBoundToProvider(loaded.session, provider)) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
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

  const { res: selfRes, unauthorized, refreshTransient, providerMismatch } = selfSettled.value;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({
      ok: true,
      providerId: provider.slug,
      authenticated: false,
      user: null,
      groups: [],
      sessionExpired: true,
    });
  }

  if (isAccessTokenScopeDenied(selfRes)) {
    return scopeDeniedResponse(c, "profile:read");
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

  return c.json({
    ok: true,
    providerId: provider.slug,
    authMode: loaded.session.authMode,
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

  const bodyParsed = await parseRequiredJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }
  const body = bodyParsed.body;

  const resolved = await resolveRequestProvider(c, body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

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

  const { res: topupRes, unauthorized, refreshTransient, providerMismatch } = topupCall;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(topupRes)) {
    return scopeDeniedResponse(c, "wallet:write");
  }
  if (topupRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "兑换请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (topupRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 充值服务暂时不可用，请稍后重试` },
      502,
    );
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
 * P0-2 & P1-7: Returns ONLY masked token metadata (`key: ""`, `canReveal: true`) + pagination (`page`, `size`, `total`).
 */
selfApiRoutes.get("/tokens", async (c) => {
  c.header("Cache-Control", "no-store");
  const resolved = await resolveRequestProvider(c);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

  let page = DEFAULT_TOKENS_PAGE;
  const rawPage = (c.req.query("page") || "").trim();
  if (rawPage) {
    if (!POSITIVE_INT_RE.test(rawPage)) {
      return c.json({ ok: false, error: "invalid_pagination", message: "页码参数无效" }, 400);
    }
    const parsedPage = Number(rawPage);
    if (!Number.isInteger(parsedPage) || parsedPage < 1 || parsedPage > MAX_TOKENS_PAGE) {
      return c.json({ ok: false, error: "invalid_pagination", message: "页码需为 1–1000 的整数" }, 400);
    }
    page = parsedPage;
  }

  let size = DEFAULT_TOKENS_PAGE_SIZE;
  const rawSize = (c.req.query("size") || "").trim();
  if (rawSize) {
    if (!POSITIVE_INT_RE.test(rawSize)) {
      return c.json({ ok: false, error: "invalid_pagination", message: "每页数量参数无效" }, 400);
    }
    const parsedSize = Number(rawSize);
    if (!Number.isInteger(parsedSize) || parsedSize < 1 || parsedSize > MAX_TOKENS_PAGE_SIZE) {
      return c.json({ ok: false, error: "invalid_pagination", message: "每页数量需为 1–100 的整数" }, 400);
    }
    size = parsedSize;
  }

  let listCall: AuthenticatedCallResult;
  try {
    listCall = await authenticatedUpstreamCall(
      c,
      provider,
      loaded,
      buildUpstreamTokenListPath(provider, page, size),
    );
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取令牌列表，请稍后重试" },
      502,
    );
  }

  const { res: listRes, unauthorized, refreshTransient, providerMismatch } = listCall;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(listRes)) {
    return scopeDeniedResponse(c, "api_key:read");
  }
  if (listRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "请求过于频繁，请稍后再试" },
      429,
    );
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
  const total = extractTokenTotal(listRes.json.data, tokens.length);

  return c.json({
    ok: true,
    providerId: provider.slug,
    page,
    size,
    total,
    tokens,
  });
});

/**
 * 6b. POST /api/v1/self-api/tokens/:id/reveal
 * P0-2: Explicit single-key on-demand plaintext reveal (CSRF-protected, Cache-Control: no-store).
 */
selfApiRoutes.post("/tokens/:id/reveal", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const bodyParsed = await parseOptionalJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }

  const resolved = await resolveRequestProvider(c, bodyParsed.body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

  const rawId = (c.req.param("id") || "").trim();
  if (!POSITIVE_INT_RE.test(rawId) || Number(rawId) <= 0) {
    return c.json({ ok: false, error: "invalid_token_id", message: "令牌编号无效" }, 400);
  }
  const id = Number(rawId);

  let revealCall: AuthenticatedCallResult;
  try {
    revealCall = await authenticatedUpstreamCall(c, provider, loaded, `/api/token/${id}/key`, {
      method: "POST",
      body: {},
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取完整密钥，请稍后重试" },
      502,
    );
  }

  if (revealCall.providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (revealCall.refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (revealCall.unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }
  if (isAccessTokenScopeDenied(revealCall.res)) {
    return scopeDeniedResponse(c, "api_key:reveal");
  }

  let revealRes = revealCall.res;

  // Legacy One API / older New API fallback: GET /api/token/:id ONLY on non-rc45 adapters when POST /:id/key is unsupported.
  if (
    provider.adapter !== "new-api-rc45" &&
    (revealRes.status === 404 || revealRes.status === 405 || revealRes.status === 501)
  ) {
    try {
      const legacyCall = await authenticatedUpstreamCall(c, provider, loaded, `/api/token/${id}`, {
        method: "GET",
      });
      if (legacyCall.providerMismatch) {
        await clearProviderSessionBestEffort(c, provider.slug, loaded);
        return providerConfigChangedResponse(c);
      }
      if (legacyCall.refreshTransient) {
        return refreshTransientResponse(c);
      }
      if (legacyCall.unauthorized) {
        await clearProviderSessionBestEffort(c, provider.slug, loaded);
        return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
      }
      if (isAccessTokenScopeDenied(legacyCall.res)) {
        return scopeDeniedResponse(c, "api_key:reveal");
      }
      revealRes = legacyCall.res;
    } catch {
      return c.json(
        { ok: false, error: "upstream_unreachable", message: "暂时无法获取完整密钥，请稍后重试" },
        502,
      );
    }
  }

  if (revealRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "查看密钥请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (revealRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 服务暂时不可用，请稍后重试` },
      502,
    );
  }

  if (!revealRes.ok || !revealRes.json || revealRes.json.success === false) {
    if (revealRes.status === 404) {
      return c.json(
        {
          ok: false,
          error: "token_not_found",
          message: sanitizeUpstreamMessage(revealRes.json?.message, "未找到该令牌或无权查看"),
        },
        404,
      );
    }
    return c.json(
      {
        ok: false,
        error: "token_reveal_failed",
        message: sanitizeUpstreamMessage(revealRes.json?.message, "获取完整密钥失败，请稍后重试"),
      },
      400,
    );
  }

  const dataObj = isPlainObject(revealRes.json.data) ? revealRes.json.data : null;
  const rawKey =
    typeof dataObj?.key === "string"
      ? dataObj.key
      : typeof revealRes.json.key === "string"
        ? revealRes.json.key
        : "";
  const normalizedKey = normalizeTokenKey(rawKey);
  if (!normalizedKey || isKeyMaskedOrEmpty(normalizedKey)) {
    return c.json(
      {
        ok: false,
        error: "token_reveal_unavailable",
        message: "上游未返回完整密钥，请前往原站控制台查看",
      },
      502,
    );
  }

  return c.json({
    ok: true,
    providerId: provider.slug,
    id,
    key: normalizedKey,
    maskedKey: maskTokenKey(normalizedKey),
  });
});

/**
 * 7. POST /api/v1/self-api/tokens
 * P0-2, P1-6, P1-7, P1-8: Strict input validation, diff-based unique creation matching, zero plaintext in response.
 */
selfApiRoutes.post("/tokens", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const bodyParsed = await parseRequiredJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }
  const body = bodyParsed.body;

  const resolved = await resolveRequestProvider(c, body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

  // P1-6: Validate name length by UTF-8 byte length <= 50 (matching Go len(token.Name) > 50).
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const nameBytes = UTF8_ENCODER.encode(name).length;
  if (!name || nameBytes > MAX_TOKEN_NAME_BYTES || CONTROL_CHAR_RE.test(name)) {
    return c.json(
      { ok: false, error: "invalid_token_name", message: "令牌名称需为 1–50 字节且不含控制字符（约 16 个汉字）" },
      400,
    );
  }

  // P1-8: Strict group validation — reject > 64 chars or control chars instead of silently slicing.
  let group = "";
  if (body.group !== undefined && body.group !== null) {
    if (typeof body.group !== "string") {
      return c.json({ ok: false, error: "invalid_token_group", message: "分组参数必须为字符串" }, 400);
    }
    const trimmedGroup = body.group.trim();
    if (trimmedGroup.length > MAX_TOKEN_GROUP_LEN || CONTROL_CHAR_RE.test(trimmedGroup)) {
      return c.json(
        { ok: false, error: "invalid_token_group", message: "分组名称长度不能超过 64 个字符且不能包含控制字符" },
        400,
      );
    }
    group = trimmedGroup;
  }

  // P1-6: Strictly require boolean for unlimitedQuota (never coerce string "false" -> true!).
  let unlimitedQuota = false;
  if (body.unlimitedQuota !== undefined) {
    if (typeof body.unlimitedQuota !== "boolean") {
      return c.json(
        { ok: false, error: "invalid_unlimited_quota", message: "无限额度开关必须为布尔值（true/false）" },
        400,
      );
    }
    unlimitedQuota = body.unlimitedQuota;
  }

  const quotaPerCny = effectiveQuotaPerCny(provider);

  // P1-6: When limited, require remainQuota >= 1 after rounding.
  let remainQuota = 0;
  if (!unlimitedQuota) {
    let rawCny: number;
    if (body.remainCny === undefined || body.remainCny === null) {
      rawCny = 10;
    } else if (typeof body.remainCny === "boolean") {
      return c.json({ ok: false, error: "invalid_remain_cny", message: "额度上限需为大于 0 的有效金额" }, 400);
    } else {
      rawCny = Number(body.remainCny);
    }
    if (!Number.isFinite(rawCny) || rawCny <= 0 || rawCny > 1_000_000) {
      return c.json({ ok: false, error: "invalid_remain_cny", message: "额度上限需为大于 0 且不超过 1000000 的有效金额" }, 400);
    }
    remainQuota = Math.round(rawCny * quotaPerCny);
    if (remainQuota < 1) {
      return c.json(
        { ok: false, error: "invalid_remain_cny", message: "额度换算后须至少为 1 单位，请适当提高限额金额" },
        400,
      );
    }
  }

  let expiredTime = -1;
  if (body.expiredTime !== undefined && body.expiredTime !== null) {
    if (typeof body.expiredTime === "boolean") {
      return c.json({ ok: false, error: "invalid_expired_time", message: "过期时间参数无效" }, 400);
    }
    const parsedExp = Number(body.expiredTime);
    if (!Number.isFinite(parsedExp) || !Number.isInteger(parsedExp) || (parsedExp !== -1 && parsedExp < 0)) {
      return c.json({ ok: false, error: "invalid_expired_time", message: "过期时间参数无效" }, 400);
    }
    expiredTime = parsedExp;
  }

  const listPath = buildUpstreamTokenListPath(provider, 1, DEFAULT_TOKENS_PAGE_SIZE);

  // P1-7: Snapshot existing token IDs before creation (non-fatal fallback null if list fails or lacks read scope).
  let prevIds: Set<number> | null = null;
  try {
    const preList = await authenticatedUpstreamCall(c, provider, loaded, listPath);
    if (preList.providerMismatch) {
      await clearProviderSessionBestEffort(c, provider.slug, loaded);
      return providerConfigChangedResponse(c);
    }
    if (preList.refreshTransient) {
      return refreshTransientResponse(c);
    }
    if (preList.unauthorized) {
      await clearProviderSessionBestEffort(c, provider.slug, loaded);
      return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
    }
    if (preList.res.ok && preList.res.json && preList.res.json.success !== false) {
      const items = extractTokenItems(preList.res.json.data);
      prevIds = new Set(
        items.map((item) => Math.trunc(finiteNumber(item.id, 0))).filter((id) => id > 0),
      );
    }
  } catch {
    prevIds = null;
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

  const { res: createRes, unauthorized, refreshTransient, providerMismatch } = createCall;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(createRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }
  if (createRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "创建令牌请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (createRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 服务暂时不可用，请稍后重试` },
      502,
    );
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

  // P1-7 & P0-2: Re-list masked tokens, match strictly unique new ID + name + group, never guess tokens[0], never return plaintext.
  let tokens: SelfApiToken[] = [];
  let total = 0;
  let postListOk = false;
  let listReadScopeDenied = false;
  try {
    const postList = await authenticatedUpstreamCall(c, provider, loaded, listPath);
    if (isAccessTokenScopeDenied(postList.res)) {
      listReadScopeDenied = true;
    } else if (postList.res.ok && postList.res.json && postList.res.json.success !== false) {
      postListOk = true;
      tokens = extractTokenItems(postList.res.json.data).map((item) =>
        mapSelfApiToken(item, quotaPerCny),
      );
      total = extractTokenTotal(postList.res.json.data, tokens.length);
    }
  } catch {
    postListOk = false;
  }

  let createdToken: SelfApiToken | null = null;
  let createdPendingConfirm = false;
  if (postListOk && prevIds !== null) {
    const newMatches = tokens.filter(
      (t) => t.id > 0 && !prevIds.has(t.id) && t.name === name && t.group === group,
    );
    if (newMatches.length === 1) {
      createdToken = newMatches[0]!;
    } else {
      createdPendingConfirm = true;
    }
  } else {
    createdPendingConfirm = true;
  }

  return c.json({
    ok: true,
    providerId: provider.slug,
    createdToken,
    createdPendingConfirm,
    ...(listReadScopeDenied ? { listReadScopeDenied: true } : {}),
    total,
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

  const bodyParsed = await parseRequiredJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }
  const body = bodyParsed.body;

  const resolved = await resolveRequestProvider(c, body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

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

  const { res: updateRes, unauthorized, refreshTransient, providerMismatch } = updateCall;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(updateRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }
  if (updateRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (updateRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 服务暂时不可用，请稍后重试` },
      502,
    );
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

  const bodyParsed = await parseOptionalJsonObjectBody(c);
  if (!bodyParsed.ok) {
    return invalidJsonResponse(c);
  }

  const resolved = await resolveRequestProvider(c, bodyParsed.body.provider);
  if (!resolved.ok) {
    return resolved.response;
  }
  const provider = resolved.provider;

  const auth = await requireBoundProviderSession(c, provider);
  if (!auth.ok) {
    return auth.response;
  }
  const loaded = auth.loaded;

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

  const { res: delRes, unauthorized, refreshTransient, providerMismatch } = delCall;
  if (providerMismatch) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return providerConfigChangedResponse(c);
  }
  if (refreshTransient) {
    return refreshTransientResponse(c);
  }
  if (unauthorized) {
    await clearProviderSessionBestEffort(c, provider.slug, loaded);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
  }

  if (isAccessTokenScopeDenied(delRes)) {
    return scopeDeniedResponse(c, "api_key:write");
  }
  if (delRes.status === 429) {
    return c.json(
      { ok: false, error: "upstream_rate_limited", message: "请求过于频繁，请稍后再试" },
      429,
    );
  }
  if (delRes.status >= 500) {
    return c.json(
      { ok: false, error: "upstream_error", message: `${provider.name} 服务暂时不可用，请稍后重试` },
      502,
    );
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
