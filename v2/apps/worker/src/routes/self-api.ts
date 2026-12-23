import { Hono, type Context } from "hono";
import type { Env } from "../env.js";
import { isAllowedOrigin } from "../lib/shield.js";

export const SELF_ORIGIN = "https://agentied.top";
const SELF_BASE_URL = "https://agentied.top/v1";
const QUOTA_PER_CNY = 500_000;
const SELF_SESSION_COOKIE = "rp_self_s";
const SELF_SESSION_TTL_SEC = 7 * 86_400; // 604800 seconds (7 days)
const SELF_KV_PREFIX = "self_s:";
const UPSTREAM_TIMEOUT_MS = 8_000;
const LIVE_STATUS_CACHE_TTL_MS = 60_000;
const LIVE_STATUS_PARTIAL_TTL_MS = 10_000;
const MAX_HYDRATE_KEYS = 10;

const SHOP_URL = "https://wzyp.cn/shop/2OOR7TDQ";
const QQ_GROUP = "1094119774";
const REGISTER_URL = "https://agentied.top/register";
const WALLET_URL = "https://agentied.top/wallet";

const PRIVATE_GROUP_RE = /^(?:自用|gptweek-|p-[0-9a-f]{4}|internal|admin)/i;
const SESSION_TOKEN_RE = /^[0-9a-f]{64}$/i;
const POSITIVE_INT_RE = /^\d{1,12}$/;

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
  origin: "https://agentied.top";
  baseUrl: "https://agentied.top/v1";
  fetchedAt: string;
  systemName: string;
  version: string;
  modelCount: number;
  publicGroups: SelfApiPublicGroup[];
  announcements: SelfApiAnnouncement[];
  shopUrl: "https://wzyp.cn/shop/2OOR7TDQ";
  qqGroup: "1094119774";
  registerUrl: "https://agentied.top/register";
  walletUrl: "https://agentied.top/wallet";
  registerEnabled: boolean;
  emailVerification: boolean;
  turnstileCheck: boolean;
  quotaPerCny: 500000;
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

interface SelfApiSessionRecord {
  userId: number;
  upstreamCookie: string;
  username: string;
  createdAt: string;
}

interface UpstreamCallResult {
  status: number;
  ok: boolean;
  headers: Headers;
  json: Record<string, unknown> | null;
}

let liveStatusCache: { payload: SelfApiLiveStatusPayload; expiresAt: number } | null = null;

export function resetSelfApiCacheForTests(): void {
  liveStatusCache = null;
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

function quotaToCny(quota: unknown): number {
  const n = Number(quota);
  if (!Number.isFinite(n)) return 0;
  return Number((n / QUOTA_PER_CNY).toFixed(4));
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
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***")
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

function extractUpstreamCookies(headers: Headers): string {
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
  const pairs: string[] = [];
  for (const entry of rawList) {
    const pair = (entry.split(";")[0] ?? "").trim();
    if (pair && pair.includes("=")) {
      pairs.push(pair);
    }
  }
  return pairs.join("; ");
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

async function upstreamCall(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    session?: SelfApiSessionRecord;
    timeoutMs?: number;
  } = {},
): Promise<UpstreamCallResult> {
  if (!path.startsWith("/api/")) {
    throw new Error("invalid_upstream_path");
  }
  const url = `${SELF_ORIGIN}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "RelayPrice-SelfApiConsole/1.0",
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }
  if (options.session) {
    headers.Cookie = options.session.upstreamCookie;
    headers["New-Api-User"] = String(options.session.userId);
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

function isUpstreamUnauthorized(res: UpstreamCallResult): boolean {
  if (res.status === 401) return true;
  if (res.json && res.json.success === false) {
    const msg = String(res.json.message || "").toLowerCase();
    if (
      msg.includes("未登录") ||
      msg.includes("登录已过期") ||
      msg.includes("会话已过期") ||
      msg.includes("令牌无效") ||
      msg.includes("unauthorized") ||
      msg.includes("not logged in")
    ) {
      return true;
    }
  }
  return false;
}

async function loadSelfSession(
  c: Context<{ Bindings: Env }>,
): Promise<{ tokenHash: string; session: SelfApiSessionRecord } | null> {
  const token = readCookie(c.req.header("cookie"), SELF_SESSION_COOKIE);
  if (!token || !SESSION_TOKEN_RE.test(token)) return null;
  if (!c.env.AUTH_KV) return null;
  const tokenHash = await sha256Hex(token);
  try {
    const rec = await c.env.AUTH_KV.get<SelfApiSessionRecord>(`${SELF_KV_PREFIX}${tokenHash}`, "json");
    if (
      !rec ||
      typeof rec.userId !== "number" ||
      !Number.isInteger(rec.userId) ||
      rec.userId <= 0 ||
      typeof rec.upstreamCookie !== "string" ||
      !rec.upstreamCookie
    ) {
      return null;
    }
    return { tokenHash, session: rec };
  } catch {
    return null;
  }
}

async function clearSelfSession(c: Context<{ Bindings: Env }>, tokenHash?: string): Promise<void> {
  if (tokenHash && c.env.AUTH_KV) {
    try {
      await c.env.AUTH_KV.delete(`${SELF_KV_PREFIX}${tokenHash}`);
    } catch {
      // ignore KV delete errors on cleanup
    }
  }
  c.header("Set-Cookie", buildSelfSessionCookie(c.req.raw, "", 0), { append: true });
}

function mapSelfApiUser(raw: Record<string, unknown>): SelfApiUser {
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
    quotaCny: quotaToCny(quota),
    usedCny: quotaToCny(usedQuota),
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
  const usable =
    pricingJson.usable_group && typeof pricingJson.usable_group === "object" && !Array.isArray(pricingJson.usable_group)
      ? (pricingJson.usable_group as Record<string, unknown>)
      : {};
  const ratios =
    pricingJson.group_ratio && typeof pricingJson.group_ratio === "object" && !Array.isArray(pricingJson.group_ratio)
      ? (pricingJson.group_ratio as Record<string, unknown>)
      : {};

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
    } else if (rawUsable && typeof rawUsable === "object") {
      const obj = rawUsable as Record<string, unknown>;
      description =
        typeof obj.desc === "string"
          ? obj.desc.trim()
          : typeof obj.description === "string"
            ? obj.description.trim()
            : "";
      entryRatio = obj.ratio;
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
    return rawData.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
  }
  if (rawData && typeof rawData === "object") {
    const items = (rawData as Record<string, unknown>).items;
    if (Array.isArray(items)) {
      return items.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
    }
  }
  return [];
}

function mapSelfApiToken(raw: Record<string, unknown>): SelfApiToken {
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
    remainCny: quotaToCny(remainQuota),
    usedQuota,
    usedCny: quotaToCny(usedQuota),
    expiredTime: Math.trunc(finiteNumber(raw.expired_time, -1)),
    createdTime: Math.trunc(finiteNumber(raw.created_time, 0)),
    accessedTime: Math.trunc(finiteNumber(raw.accessed_time, 0)),
  };
}

/**
 * In New API v1.0.0-rc.45, GET /api/token/ may return masked or empty `key` values,
 * while POST /api/token/:id/key reveals the raw usable key for the owner.
 * When a token already carries an unmasked key, zero extra requests are issued.
 */
async function hydrateMaskedTokenKeys(
  tokens: SelfApiToken[],
  session: SelfApiSessionRecord,
  limit = MAX_HYDRATE_KEYS,
): Promise<void> {
  const candidates = tokens.filter((t) => t.id > 0 && isKeyMaskedOrEmpty(t.key)).slice(0, limit);
  if (candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map(async (token) => {
      const res = await upstreamCall(`/api/token/${token.id}/key`, {
        method: "POST",
        body: {},
        session,
        timeoutMs: 4_500,
      });
      if (!res.ok || !res.json) return;
      if (res.json.success === false) return;
      const dataObj =
        res.json.data && typeof res.json.data === "object"
          ? (res.json.data as Record<string, unknown>)
          : null;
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

// Default every response under /api/v1/self-api/* to no-store unless explicitly overridden (/live-status).
selfApiRoutes.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) {
    c.header("Cache-Control", "no-store");
  }
});

/**
 * 1. GET /api/v1/self-api/live-status
 */
selfApiRoutes.get("/live-status", async (c) => {
  const now = Date.now();
  if (liveStatusCache && liveStatusCache.expiresAt > now) {
    c.header("Cache-Control", "public, max-age=60");
    return c.json(liveStatusCache.payload);
  }

  const [statusSettled, pricingSettled] = await Promise.allSettled([
    upstreamCall("/api/status", { timeoutMs: UPSTREAM_TIMEOUT_MS }),
    upstreamCall("/api/pricing", { timeoutMs: UPSTREAM_TIMEOUT_MS }),
  ]);

  const statusRes = statusSettled.status === "fulfilled" ? statusSettled.value : null;
  const pricingRes = pricingSettled.status === "fulfilled" ? pricingSettled.value : null;

  const statusOk = Boolean(statusRes?.ok && statusRes.json && statusRes.json.success !== false);
  const pricingOk = Boolean(pricingRes?.ok && pricingRes.json && pricingRes.json.success !== false);

  const statusData =
    statusOk && statusRes?.json?.data && typeof statusRes.json.data === "object" && !Array.isArray(statusRes.json.data)
      ? (statusRes.json.data as Record<string, unknown>)
      : null;

  const pricingJson = pricingOk ? (pricingRes?.json ?? null) : null;
  const modelCount = Array.isArray(pricingJson?.data) ? pricingJson.data.length : 0;

  const payload: SelfApiLiveStatusPayload = {
    ok: true,
    origin: SELF_ORIGIN,
    baseUrl: SELF_BASE_URL,
    fetchedAt: new Date(now).toISOString(),
    systemName:
      typeof statusData?.system_name === "string" && statusData.system_name.trim()
        ? statusData.system_name.trim()
        : "Agentied API",
    version: typeof statusData?.version === "string" ? statusData.version.trim() : "",
    modelCount,
    publicGroups: mapPublicGroups(pricingJson),
    announcements: mapAnnouncements(statusData),
    shopUrl: SHOP_URL,
    qqGroup: QQ_GROUP,
    registerUrl: REGISTER_URL,
    walletUrl: WALLET_URL,
    registerEnabled: typeof statusData?.register_enabled === "boolean" ? statusData.register_enabled : true,
    emailVerification: typeof statusData?.email_verification === "boolean" ? statusData.email_verification : true,
    turnstileCheck: typeof statusData?.turnstile_check === "boolean" ? statusData.turnstile_check : true,
    quotaPerCny: QUOTA_PER_CNY,
  };

  if (statusOk && pricingOk) {
    liveStatusCache = { payload, expiresAt: now + LIVE_STATUS_CACHE_TTL_MS };
    c.header("Cache-Control", "public, max-age=60");
  } else if (statusOk || pricingOk) {
    liveStatusCache = { payload, expiresAt: now + LIVE_STATUS_PARTIAL_TTL_MS };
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

  let body: { username?: unknown; password?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!username || username.length > 128 || !password || password.length > 256) {
    return c.json({ ok: false, error: "invalid_credentials", message: "请输入有效的用户名和密码" }, 400);
  }

  if (!c.env.AUTH_KV) {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  let upRes: UpstreamCallResult;
  try {
    upRes = await upstreamCall("/api/user/login", {
      method: "POST",
      body: { username, password },
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法连接到 Agentied API，请稍后重试" },
      502,
    );
  }

  if (!upRes.ok || !upRes.json || upRes.json.success !== true) {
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

  const rawUser =
    upRes.json.data && typeof upRes.json.data === "object" && !Array.isArray(upRes.json.data)
      ? (upRes.json.data as Record<string, unknown>)
      : null;
  const upstreamCookie = extractUpstreamCookies(upRes.headers);
  const userId = rawUser ? Math.trunc(finiteNumber(rawUser.id, 0)) : 0;

  if (!rawUser || userId <= 0 || !upstreamCookie) {
    return c.json(
      { ok: false, error: "upstream_session_missing", message: "上游未返回有效登录会话，请稍后重试" },
      502,
    );
  }

  const user = mapSelfApiUser(rawUser);
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const record: SelfApiSessionRecord = {
    userId,
    upstreamCookie,
    username: user.username || username,
    createdAt: new Date().toISOString(),
  };

  try {
    await c.env.AUTH_KV.put(`${SELF_KV_PREFIX}${tokenHash}`, JSON.stringify(record), {
      expirationTtl: SELF_SESSION_TTL_SEC,
    });
  } catch {
    return c.json(
      { ok: false, error: "session_store_unavailable", message: "会话存储服务暂不可用，请稍后重试" },
      503,
    );
  }

  c.header("Set-Cookie", buildSelfSessionCookie(c.req.raw, token, SELF_SESSION_TTL_SEC), { append: true });
  return c.json({ ok: true, user });
});

/**
 * 3. POST /api/v1/self-api/logout
 */
selfApiRoutes.post("/logout", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const loaded = await loadSelfSession(c);
  if (loaded) {
    try {
      await upstreamCall("/api/user/logout", {
        method: "GET",
        session: loaded.session,
        timeoutMs: 3_000,
      });
    } catch {
      // upstream logout is best-effort and non-fatal
    }
    await clearSelfSession(c, loaded.tokenHash);
  } else {
    await clearSelfSession(c);
  }

  return c.json({ ok: true });
});

/**
 * 4. GET /api/v1/self-api/account
 */
selfApiRoutes.get("/account", async (c) => {
  c.header("Cache-Control", "no-store");
  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: true, authenticated: false, user: null, groups: [] });
  }

  const [selfSettled, groupsSettled] = await Promise.allSettled([
    upstreamCall("/api/user/self", { session: loaded.session }),
    upstreamCall("/api/user/self/groups", { session: loaded.session }),
  ]);

  if (selfSettled.status !== "fulfilled") {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取账号信息，请稍后重试" },
      502,
    );
  }

  const selfRes = selfSettled.value;
  if (isUpstreamUnauthorized(selfRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({
      ok: true,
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
    !selfRes.json.data ||
    typeof selfRes.json.data !== "object" ||
    Array.isArray(selfRes.json.data)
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

  const user = mapSelfApiUser(selfRes.json.data as Record<string, unknown>);
  let groups: SelfApiAccountGroup[] = [];
  if (groupsSettled.status === "fulfilled") {
    const gRes = groupsSettled.value;
    if (gRes.ok && gRes.json && gRes.json.success !== false) {
      groups = mapAccountGroups(gRes.json.data);
    }
  }

  return c.json({
    ok: true,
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

  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: false, error: "unauthenticated", message: "请先登录 Agentied 账号" }, 401);
  }

  let body: { key?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (key.length < 4 || key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) {
    return c.json({ ok: false, error: "invalid_redemption_code", message: "请输入有效的兑换码（4–128 位）" }, 400);
  }

  let topupRes: UpstreamCallResult;
  try {
    topupRes = await upstreamCall("/api/user/topup", {
      method: "POST",
      body: { key },
      session: loaded.session,
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法连接到充值服务，请稍后重试" },
      502,
    );
  }

  if (isUpstreamUnauthorized(topupRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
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

  const rawTopupData = topupRes.json.data;
  const creditedQuota =
    typeof rawTopupData === "number"
      ? Math.trunc(rawTopupData)
      : rawTopupData && typeof rawTopupData === "object"
        ? Math.trunc(finiteNumber((rawTopupData as Record<string, unknown>).quota, 0))
        : Math.trunc(finiteNumber(rawTopupData, 0));
  const creditedCny = quotaToCny(creditedQuota);

  let refreshedUser: SelfApiUser | null = null;
  try {
    const selfRes = await upstreamCall("/api/user/self", { session: loaded.session });
    if (
      selfRes.ok &&
      selfRes.json?.success === true &&
      selfRes.json.data &&
      typeof selfRes.json.data === "object" &&
      !Array.isArray(selfRes.json.data)
    ) {
      refreshedUser = mapSelfApiUser(selfRes.json.data as Record<string, unknown>);
    }
  } catch {
    refreshedUser = null;
  }

  return c.json({
    ok: true,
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
  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: false, error: "unauthenticated", message: "请先登录 Agentied 账号" }, 401);
  }

  let listRes: UpstreamCallResult;
  try {
    listRes = await upstreamCall("/api/token/?p=0&size=50", { session: loaded.session });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法获取令牌列表，请稍后重试" },
      502,
    );
  }

  if (isUpstreamUnauthorized(listRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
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

  const tokens = extractTokenItems(listRes.json.data).map(mapSelfApiToken);
  await hydrateMaskedTokenKeys(tokens, loaded.session, MAX_HYDRATE_KEYS);

  return c.json({ ok: true, tokens });
});

/**
 * 7. POST /api/v1/self-api/tokens
 */
selfApiRoutes.post("/tokens", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: false, error: "unauthenticated", message: "请先登录 Agentied 账号" }, 401);
  }

  let body: {
    name?: unknown;
    group?: unknown;
    unlimitedQuota?: unknown;
    remainCny?: unknown;
    expiredTime?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 64) {
    return c.json({ ok: false, error: "invalid_token_name", message: "令牌名称需为 1–64 个字符" }, 400);
  }

  const group = typeof body.group === "string" ? body.group.trim().slice(0, 64) : "";
  const unlimitedQuota = Boolean(body.unlimitedQuota);

  let remainQuota = 0;
  if (!unlimitedQuota) {
    const rawCny = body.remainCny === undefined || body.remainCny === null ? 10 : Number(body.remainCny);
    if (!Number.isFinite(rawCny) || rawCny < 0 || rawCny > 1_000_000) {
      return c.json({ ok: false, error: "invalid_remain_cny", message: "额度上限需为大于等于 0 的有效金额" }, 400);
    }
    remainQuota = Math.round(rawCny * QUOTA_PER_CNY);
  }

  let expiredTime = -1;
  if (body.expiredTime !== undefined && body.expiredTime !== null) {
    const parsedExp = Number(body.expiredTime);
    if (!Number.isFinite(parsedExp) || !Number.isInteger(parsedExp) || (parsedExp !== -1 && parsedExp < 0)) {
      return c.json({ ok: false, error: "invalid_expired_time", message: "过期时间参数无效" }, 400);
    }
    expiredTime = parsedExp;
  }

  let createRes: UpstreamCallResult;
  try {
    createRes = await upstreamCall("/api/token/", {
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
      session: loaded.session,
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法创建令牌，请稍后重试" },
      502,
    );
  }

  if (isUpstreamUnauthorized(createRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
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
    const listRes = await upstreamCall("/api/token/?p=0&size=50", { session: loaded.session });
    if (listRes.ok && listRes.json && listRes.json.success !== false) {
      tokens = extractTokenItems(listRes.json.data).map(mapSelfApiToken);
    }
  } catch {
    tokens = [];
  }

  const matched = tokens
    .filter((t) => t.name === name)
    .sort((a, b) => b.createdTime - a.createdTime || b.id - a.id);
  const createdToken = matched[0] ?? null;

  if (createdToken && isKeyMaskedOrEmpty(createdToken.key)) {
    await hydrateMaskedTokenKeys([createdToken], loaded.session, 1);
  }

  return c.json({
    ok: true,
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

  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: false, error: "unauthenticated", message: "请先登录 Agentied 账号" }, 401);
  }

  const rawId = (c.req.param("id") || "").trim();
  if (!POSITIVE_INT_RE.test(rawId) || Number(rawId) <= 0) {
    return c.json({ ok: false, error: "invalid_token_id", message: "令牌编号无效" }, 400);
  }
  const id = Number(rawId);

  let body: { status?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const status = body.status;
  if (status !== 1 && status !== 2) {
    return c.json(
      { ok: false, error: "invalid_status", message: "令牌状态仅支持启用（1）或禁用（2）" },
      400,
    );
  }

  let updateRes: UpstreamCallResult;
  try {
    updateRes = await upstreamCall("/api/token/?status_only=true", {
      method: "PUT",
      body: { id, status },
      session: loaded.session,
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法更新令牌状态，请稍后重试" },
      502,
    );
  }

  if (isUpstreamUnauthorized(updateRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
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

  return c.json({ ok: true, id, status });
});

/**
 * 9. DELETE /api/v1/self-api/tokens/:id
 */
selfApiRoutes.delete("/tokens/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!verifySameOriginCsrf(c)) {
    return csrfRejected(c);
  }

  const loaded = await loadSelfSession(c);
  if (!loaded) {
    return c.json({ ok: false, error: "unauthenticated", message: "请先登录 Agentied 账号" }, 401);
  }

  const rawId = (c.req.param("id") || "").trim();
  if (!POSITIVE_INT_RE.test(rawId) || Number(rawId) <= 0) {
    return c.json({ ok: false, error: "invalid_token_id", message: "令牌编号无效" }, 400);
  }
  const id = Number(rawId);

  let delRes: UpstreamCallResult;
  try {
    delRes = await upstreamCall(`/api/token/${id}`, {
      method: "DELETE",
      session: loaded.session,
    });
  } catch {
    return c.json(
      { ok: false, error: "upstream_unreachable", message: "暂时无法删除令牌，请稍后重试" },
      502,
    );
  }

  if (isUpstreamUnauthorized(delRes)) {
    await clearSelfSession(c, loaded.tokenHash);
    return c.json({ ok: false, error: "session_expired", message: "登录状态已过期，请重新登录" }, 401);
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

  return c.json({ ok: true, id });
});
