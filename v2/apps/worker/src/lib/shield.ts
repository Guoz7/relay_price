import type { Context } from "hono";
import { cachedJson } from "../cache.js";
import { type Env, isPrivateHost, timingSafeEqual } from "../env.js";

const DEFAULT_SHIELD_SECRET = "rp-edge-shield-v2-default";
const SESSION_COOKIE_NAME = "rp_s";
const SESSION_TTL_SEC = 1800; // 30 minutes
const GO_TICKET_TTL_SEC = 300; // 5 minutes
export const ANON_MAX_BROWSE_PAGE = 5;

const ALLOWED_EXACT_ORIGINS = new Set([
  "https://relay-price-v2.pages.dev",
  "https://relay-price.pages.dev",
  "https://agentied.work",
  "https://www.agentied.work",
]);

const SCRAPER_UA_SUBSTRINGS = [
  "python-requests",
  "python-urllib",
  "python-httpx",
  "scrapy",
  "curl/",
  "curl-impersonate",
  "libcurl",
  "wget/",
  "go-http-client",
  "fasthttp",
  "colly",
  "axios/",
  "node-fetch",
  "got/",
  "superagent",
  "httpx",
  "aiohttp",
  "reqwest",
  "hyper/",
  "java/",
  "okhttp",
  "libwww-perl",
  "postmanruntime",
  "insomnia",
  "httpie",
  "php/",
  "undici",
  "pycurl",
  "mechanize",
  "headlesschrome",
  "headless",
  "playwright",
  "puppeteer",
  "phantomjs",
  "selenium",
  "firecrawl",
  "apify",
  "crawl4ai",
  "gptbot",
  "claudebot",
  "anthropic-ai",
  "ccbot",
  "bytespider",
  "amazonbot",
  "petalbot",
  "semrushbot",
  "ahrefsbot",
  "mj12bot",
  "dotbot",
  "zgrab",
  "nikto",
  "sqlmap",
  "masscan",
  "nuclei",
];

const BARE_SCRAPER_UA_RE =
  /^(?:curl|wget|scrapy|axios|httpie|httpx|python|go-http-client|got|reqwest|hyper|libcurl|firecrawl)(?:[\s/]|$)/i;
const SEARCH_BOT_UA_RE =
  /(?:googlebot|bingbot|baiduspider|sogou|360spider|yisouspider|sosospider|shenmaspider)/i;
const SOCIAL_PREVIEW_BOT_UA_RE =
  /(?:twitterbot|facebookexternalhit|linkedinbot|slackbot|discordbot|telegrambot)/i;
const MULTI_PART_TLDS = new Set(["co.uk", "com.cn", "net.cn", "org.cn", "com.hk", "com.tw", "co.jp"]);

const hmacKeyCache = new Map<string, CryptoKey>();
const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export function getShieldSecret(env: Env): string {
  const candidate = (env.SHIELD_SECRET || env.REVIEW_SALT || env.INGEST_SECRET || "").trim();
  return candidate || DEFAULT_SHIELD_SECRET;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(secret);
  if (cached) return cached;
  const key = await crypto.subtle.importKey(
    "raw",
    textEnc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  if (hmacKeyCache.size > 16) hmacKeyCache.clear();
  hmacKeyCache.set(secret, key);
  return key;
}

async function hmacSha256(secret: string, input: string | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await getHmacKey(secret);
  const bytes = typeof input === "string" ? textEnc.encode(input) : new Uint8Array(input);
  const sig = await crypto.subtle.sign("HMAC", key, bytes);
  return new Uint8Array(sig);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEnc.encode(input));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array | null {
  if (!str || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function decodeURIComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Normalizes a raw URL pathname for security checks:
 * - Decodes up to 2 passes of percent-encoding (stops double-encoding bypasses like %255f)
 * - Converts backslashes to forward slashes
 * - Collapses consecutive slashes (stops `//_internal_snap/...` and `//api/v1/...` bypasses)
 * - Strips `/./` dot segments
 */
export function normalizeSecurityPath(rawPathname: string): string {
  let s = rawPathname || "/";
  for (let i = 0; i < 2; i++) {
    const dec = decodeURIComponentSafe(s);
    if (dec === s) break;
    s = dec;
  }
  s = s.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  while (s.includes("/./")) {
    s = s.replace(/\/\.\//g, "/");
  }
  return s;
}

const FORBIDDEN_INTERNAL_SEGMENT_RE =
  /(?:^|\/)(?:_internal_snap|\.\.|\.env(?:\.[^/]*)?|\.git|\.wrangler|\.dev\.vars)(?:\/|$)/i;

/**
 * Returns true if the raw or normalized pathname attempts to reach internal snapshots,
 * dotfile secrets, or path-traversal segments via single/double slashes, case variation, or encoding.
 */
export function isForbiddenInternalPath(rawPathname: string): boolean {
  if (!rawPathname) return false;
  if (FORBIDDEN_INTERNAL_SEGMENT_RE.test(rawPathname)) return true;
  const norm = normalizeSecurityPath(rawPathname);
  if (FORBIDDEN_INTERNAL_SEGMENT_RE.test(norm)) return true;
  if (norm.toLowerCase().includes("_internal_snap")) return true;
  return false;
}

export type ApiRateBucket =
  | "data_anon"
  | "data_dc"
  | "data_authed"
  | "data_user"
  | "session_ping"
  | "session_ping_dc";

const API_RATE_LIMITS: Record<ApiRateBucket, { perMinute: number; per10Min: number }> = {
  data_anon: { perMinute: 45, per10Min: 240 },
  data_dc: { perMinute: 12, per10Min: 45 },
  data_authed: { perMinute: 100, per10Min: 600 },
  data_user: { perMinute: 100, per10Min: 600 },
  session_ping: { perMinute: 15, per10Min: 60 },
  session_ping_dc: { perMinute: 4, per10Min: 15 },
};

const DATACENTER_SCRAPER_ASNS = new Set<number>([
  16509, // Amazon AWS
  14618, // Amazon AES
  15169, // Google Cloud
  396982, // Google Cloud
  8075, // Microsoft Azure
  14061, // DigitalOcean
  24940, // Hetzner
  16276, // OVH
  20473, // Vultr / Choopa
  63949, // Akamai / Linode
  31898, // Oracle Cloud
  45102, // Alibaba Cloud
  37963, // Alibaba Cloud CN
  132203, // Tencent Cloud
  45090, // Tencent Cloud CN
  136907, // Huawei Cloud
  51167, // Contabo
  9009, // M247
  60781, // Leaseweb NL
  16265, // Leaseweb
  12876, // Scaleway
  40509, // Fly.io
  212238, // Datacamp
  136787, // Packethub / TEFINCOM
]);

const DATACENTER_ORG_RE =
  /(amazon|aws|google cloud|microsoft corporation|digitalocean|hetzner|ovh|choopa|vultr|linode|alibaba|tencent|huawei cloud|oracle|contabo|m247|leaseweb|scaleway|datacamp|packethub|zenlayer)/i;

export interface CfRequestSignals {
  asn: number | null;
  asOrg: string;
  isDatacenter: boolean;
  httpProtocol: string;
}

/**
 * Extracts Cloudflare edge metadata (`request.cf`) for datacenter ASN & protocol risk scoring.
 */
export function extractCfSignals(req: Request): CfRequestSignals {
  const cf = (req as Request & { cf?: Record<string, unknown> }).cf;
  const rawAsn = cf?.asn;
  const asn = typeof rawAsn === "number" && Number.isFinite(rawAsn) ? rawAsn : null;
  const asOrg = typeof cf?.asOrganization === "string" ? cf.asOrganization : "";
  const httpProtocol = typeof cf?.httpProtocol === "string" ? cf.httpProtocol : "";
  const isDatacenter =
    (asn !== null && DATACENTER_SCRAPER_ASNS.has(asn)) ||
    (asOrg.length > 0 && DATACENTER_ORG_RE.test(asOrg));
  return { asn, asOrg, isDatacenter, httpProtocol };
}

/**
 * Flags obvious spoofed Chromium scrapers running from cloud/datacenter IPs:
 * real Chromium 100+ making same-origin XHR/fetch over HTTPS always sends Sec-Fetch-Site or Sec-Ch-Ua or Accept-Language.
 */
export function isSuspiciousDatacenterSpoof(req: Request, signals: CfRequestSignals): boolean {
  if (!signals.isDatacenter) return false;
  const ua = req.headers.get("user-agent") || "";
  const claimsModernChrome = /(?:Chrome|Edg)\/1\d\d\./i.test(ua);
  if (!claimsModernChrome) return false;
  const secFetchSite = (req.headers.get("sec-fetch-site") || "").trim();
  const secChUa = (req.headers.get("sec-ch-ua") || "").trim();
  const acceptLang = (req.headers.get("accept-language") || "").trim();
  return !secFetchSite && !secChUa && !acceptLang;
}

const apiRateBuckets = new Map<string, number[]>();
const siteEnumBuckets = new Map<string, Map<string, number>>();
const strikeBuckets = new Map<string, number[]>();

export function resetApiRateLimitForTests(): void {
  apiRateBuckets.clear();
  siteEnumBuckets.clear();
  strikeBuckets.clear();
}

/**
 * Zero-D1-read isolate-local sliding-window rate limiter against automated scraping loops.
 */
export function checkApiRateLimit(
  identityKey: string,
  bucket: ApiRateBucket,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number; remainingMinute: number; cntMin: number } {
  const limits = API_RATE_LIMITS[bucket];
  const key = `${bucket}|${identityKey}`;
  const tenMinAgo = nowMs - 600_000;
  const minAgo = nowMs - 60_000;

  const existing = (apiRateBuckets.get(key) ?? []).filter((ts) => ts >= tenMinAgo);
  let cntMin = 0;
  let oldestInMin = nowMs;
  for (const ts of existing) {
    if (ts >= minAgo) {
      cntMin++;
      if (ts < oldestInMin) oldestInMin = ts;
    }
  }

  if (cntMin >= limits.perMinute) {
    apiRateBuckets.set(key, existing);
    const retryAfterSec = Math.max(5, Math.ceil((oldestInMin + 60_000 - nowMs) / 1000));
    return { allowed: false, retryAfterSec, remainingMinute: 0, cntMin };
  }
  if (existing.length >= limits.per10Min) {
    apiRateBuckets.set(key, existing);
    const oldest = existing[0] ?? nowMs;
    const retryAfterSec = Math.max(15, Math.ceil((oldest + 600_000 - nowMs) / 1000));
    return { allowed: false, retryAfterSec, remainingMinute: 0, cntMin };
  }

  existing.push(nowMs);
  if (apiRateBuckets.size > 6000) {
    apiRateBuckets.clear();
  }
  apiRateBuckets.set(key, existing);
  return {
    allowed: true,
    retryAfterSec: 0,
    remainingMinute: Math.max(0, limits.perMinute - (cntMin + 1)),
    cntMin: cntMin + 1,
  };
}

/**
 * Caps how many distinct stations an anonymous IP or single non-admin account can enumerate
 * via `/api/v1/sites/:domain*` or `/api/v1/market/row-detail` within a 10-minute window.
 * Defeats distributed proxy scraping using a single registered account.
 */
export function checkSiteEnumerationLimit(
  identityKey: string,
  siteKey: string,
  maxUniquePer10Min: number,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number; uniqueCount: number } {
  const cleanSite = siteKey.trim().toLowerCase().slice(0, 128);
  if (!cleanSite) return { allowed: true, retryAfterSec: 0, uniqueCount: 0 };

  const tenMinAgo = nowMs - 600_000;
  let seen = siteEnumBuckets.get(identityKey);
  if (!seen) {
    if (siteEnumBuckets.size > 4000) siteEnumBuckets.clear();
    seen = new Map<string, number>();
    siteEnumBuckets.set(identityKey, seen);
  }
  for (const [k, ts] of seen) {
    if (ts < tenMinAgo) seen.delete(k);
  }
  if (seen.has(cleanSite)) {
    seen.set(cleanSite, nowMs);
    return { allowed: true, retryAfterSec: 0, uniqueCount: seen.size };
  }
  if (seen.size >= maxUniquePer10Min) {
    let oldest = nowMs;
    for (const ts of seen.values()) {
      if (ts < oldest) oldest = ts;
    }
    const retryAfterSec = Math.max(15, Math.ceil((oldest + 600_000 - nowMs) / 1000));
    return { allowed: false, retryAfterSec, uniqueCount: seen.size };
  }
  seen.set(cleanSite, nowMs);
  return { allowed: true, retryAfterSec: 0, uniqueCount: seen.size };
}

/**
 * Cross-PoP KV cooldown escalation: records 429 strikes in isolate memory and, on >= 3 strikes
 * within 10 minutes, persists a 10-minute cooldown flag in `AUTH_KV` so rotating edge PoPs
 * cannot bypass rate limits. Zero KV reads for normal low-volume users.
 */
export async function recordStrikeAndMaybeBan(
  env: Env,
  identityKey: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const tenMinAgo = nowMs - 600_000;
  const strikes = (strikeBuckets.get(identityKey) ?? []).filter((ts) => ts >= tenMinAgo);
  strikes.push(nowMs);
  if (strikeBuckets.size > 4000) strikeBuckets.clear();
  strikeBuckets.set(identityKey, strikes);
  if (strikes.length >= 3 && env.AUTH_KV) {
    try {
      await env.AUTH_KV.put(`rl:ban:${identityKey}`, "1", { expirationTtl: 600 });
      return true;
    } catch {
      // ignore KV write errors
    }
  }
  return false;
}

export async function isKvBanned(env: Env, identityKey: string): Promise<boolean> {
  if (!env.AUTH_KV) return false;
  try {
    const val = await env.AUTH_KV.get(`rl:ban:${identityKey}`);
    return val === "1";
  } catch {
    return false;
  }
}

export function isAllowedOrigin(origin: string | null | undefined, env?: Env): boolean {
  if (!origin || typeof origin !== "string") return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;

  if (env?.SITE_ORIGIN) {
    try {
      const siteOrigin = new URL(env.SITE_ORIGIN);
      if ((siteOrigin.protocol === "http:" || siteOrigin.protocol === "https:") && origin === siteOrigin.origin) {
        return true;
      }
    } catch {
      // ignore invalid SITE_ORIGIN env
    }
  }

  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;

  if (
    url.protocol === "https:" &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.relay-price-v2\.pages\.dev$/i.test(url.hostname)
  ) {
    return true;
  }

  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    return true;
  }

  return false;
}

export function isSearchEngineBot(ua: string | null | undefined): boolean {
  if (!ua || typeof ua !== "string") return false;
  return SEARCH_BOT_UA_RE.test(ua);
}

export function isSocialPreviewBot(ua: string | null | undefined): boolean {
  if (!ua || typeof ua !== "string") return false;
  return SOCIAL_PREVIEW_BOT_UA_RE.test(ua);
}

export function isScraperUserAgent(
  ua: string | null | undefined,
  options?: { blockSearchBots?: boolean },
): boolean {
  if (!ua || typeof ua !== "string") return true;
  const trimmed = ua.trim();
  if (!trimmed) return true;

  // Reject explicit scraper signatures BEFORE bot allowlists so `python-requests Twitterbot` cannot spoof.
  if (BARE_SCRAPER_UA_RE.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  for (const sig of SCRAPER_UA_SUBSTRINGS) {
    if (lower.includes(sig)) return true;
  }

  if (isSearchEngineBot(trimmed) || isSocialPreviewBot(trimmed)) {
    return Boolean(options?.blockSearchBots);
  }
  return false;
}

function maskSldLabel(label: string, hasSubdomain: boolean): string {
  if (label.length <= 2) return "***";
  if (label.length === 3) return `${label[0]}***`;
  if (label.length === 4) return `${label[0]}***${label[3]}`;
  if (hasSubdomain && label.includes("-")) {
    const dashIdx = label.indexOf("-");
    const keep = Math.min(3, Math.max(2, dashIdx + 1));
    const stars = Math.max(2, Math.min(4, label.length - keep));
    return `${label.slice(0, keep)}${"*".repeat(stars)}`;
  }
  return `${label.slice(0, 2)}***${label.slice(-1)}`;
}

export function maskDomain(domain: string): string {
  const clean = (domain || "").trim().toLowerCase();
  if (!clean) return "***";
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 1) {
    const maskedSingle = maskSldLabel(parts[0] || clean, false);
    return maskedSingle.includes("*") ? maskedSingle : "***";
  }

  let sldIdx = parts.length - 2;
  if (parts.length >= 3) {
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (MULTI_PART_TLDS.has(lastTwo)) {
      sldIdx = parts.length - 3;
    }
  }

  const hasSubdomain = sldIdx > 0;
  const maskedSld = maskSldLabel(parts[sldIdx] || "", hasSubdomain);
  const out = [...parts.slice(0, sldIdx), maskedSld, ...parts.slice(sldIdx + 1)].join(".");
  return out.includes("*") ? out : `${out}***`;
}

async function deriveKeystream(secret: string, mac8: Uint8Array, length: number): Promise<Uint8Array> {
  const prefix = textEnc.encode("rp_site_ks|");
  const out = new Uint8Array(length);
  let written = 0;
  let blockIdx = 0;
  while (written < length) {
    const blockInput = concatBytes(prefix, mac8, new Uint8Array([blockIdx & 0xff]));
    const block = await hmacSha256(secret, blockInput);
    const take = Math.min(block.length, length - written);
    out.set(block.subarray(0, take), written);
    written += take;
    blockIdx++;
  }
  return out;
}

function xorBytes(data: Uint8Array, keystream: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = (data[i] ?? 0) ^ (keystream[i] ?? 0);
  }
  return out;
}

function isValidHostnameShape(domain: string): boolean {
  if (!domain || domain.length < 3 || domain.length > 253) return false;
  if (/[\s/\\?#*\u0000-\u001f]/.test(domain)) return false;
  return domain.includes(".");
}

export async function encodeSiteToken(domain: string, env: Env): Promise<string> {
  const clean = domain.trim().toLowerCase();
  const secret = getShieldSecret(env);
  const plain = textEnc.encode(clean);
  const macFull = await hmacSha256(secret, `rp_site_mac|${clean}`);
  const mac8 = macFull.subarray(0, 8);
  const keystream = await deriveKeystream(secret, mac8, plain.length);
  const cipher = xorBytes(plain, keystream);
  return `rp_${base64UrlEncode(concatBytes(cipher, mac8))}`;
}

export async function decodeSiteToken(token: string, env: Env): Promise<string | null> {
  if (!token || typeof token !== "string" || !token.startsWith("rp_")) return null;
  const raw = base64UrlDecode(token.slice(3));
  if (!raw || raw.length <= 8 || raw.length > 265) return null;

  const cipher = raw.subarray(0, raw.length - 8);
  const mac8 = raw.subarray(raw.length - 8);
  const secret = getShieldSecret(env);
  const keystream = await deriveKeystream(secret, mac8, cipher.length);
  const plain = xorBytes(cipher, keystream);

  let candidate: string;
  try {
    candidate = textDec.decode(plain).trim().toLowerCase();
  } catch {
    return null;
  }
  if (!isValidHostnameShape(candidate)) return null;

  const expectedMac8 = (await hmacSha256(secret, `rp_site_mac|${candidate}`)).subarray(0, 8);
  if (!constantTimeBytesEqual(mac8, expectedMac8)) return null;
  return candidate;
}

export async function resolveDomainParam(raw: string | null | undefined, env: Env): Promise<string | null> {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = decodeURIComponentSafe(raw).trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("rp_")) {
    return decodeSiteToken(cleaned, env);
  }
  const normalized = cleaned.toLowerCase();
  if (!isValidHostnameShape(normalized)) return null;
  return normalized;
}

function getRawRequest(reqOrCtx: Request | Context<{ Bindings: Env }>): Request {
  return "req" in reqOrCtx ? reqOrCtx.req.raw : reqOrCtx;
}

export function getClientIp(reqOrCtx: Request | Context<{ Bindings: Env }>): string {
  const req = getRawRequest(reqOrCtx);
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return "127.0.0.1";
}

export function getClientIpPrefix(reqOrCtx: Request | Context<{ Bindings: Env }>): string {
  let ip = getClientIp(reqOrCtx).toLowerCase();
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) {
    return `${v4[1]}.${v4[2]}.${v4[3]}`;
  }
  if (ip.includes(":")) {
    return ip.split(":").slice(0, 4).join(":");
  }
  return ip;
}

export async function hashClientIp(
  reqOrCtx: Request | Context<{ Bindings: Env }>,
  env: Env,
): Promise<string> {
  const ip = getClientIp(reqOrCtx);
  const hex = await sha256Hex(`${getShieldSecret(env)}|ip|${ip}`);
  return hex.slice(0, 24);
}

export function classifyUaFamily(ua: string | null | undefined): string {
  const s = (ua || "").toLowerCase();
  if (!s) return "empty";
  if (s.includes("micromessenger")) return "wechat";
  if (s.includes("edg/")) return "edge";
  if (s.includes("chrome/") || s.includes("crios/")) return "chrome";
  if (s.includes("firefox/") || s.includes("fxios/")) return "firefox";
  if (s.includes("safari/")) return "safari";
  return "web";
}

async function computeUaShortHash(ua: string | null | undefined): Promise<string> {
  const hex = await sha256Hex((ua || "").trim());
  return hex.slice(0, 12);
}

async function signSessionToken(
  secret: string,
  ipPrefix: string,
  uaHash: string,
  exp: number,
): Promise<string> {
  const mac = await hmacSha256(secret, `rp_s|${ipPrefix}|${uaHash}|${exp}`);
  return base64UrlEncode(mac.subarray(0, 12)); // 16 URL-safe chars
}

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export async function createSessionCookieHeader(
  req: Request,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const secret = getShieldSecret(env);
  const ipPrefix = getClientIpPrefix(req);
  const uaHash = await computeUaShortHash(req.headers.get("user-agent"));
  const exp = nowSec + SESSION_TTL_SEC;
  const sig16 = await signSessionToken(secret, ipPrefix, uaHash, exp);

  let isHttps = false;
  try {
    isHttps = new URL(req.url).protocol === "https:";
  } catch {
    isHttps = false;
  }
  if (!isHttps && req.headers.get("x-forwarded-proto") === "https") {
    isHttps = true;
  }

  return `${SESSION_COOKIE_NAME}=${exp}.${sig16}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SEC}${isHttps ? "; Secure" : ""}`;
}

export async function mintSessionCookie(c: Context<{ Bindings: Env }>): Promise<void> {
  const headerVal = await createSessionCookieHeader(c.req.raw, c.env);
  c.header("Set-Cookie", headerVal, { append: true });
}

export async function verifySessionCookieFromRequest(
  req: Request,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; exp: number } | { ok: false; reason: "session_required" | "session_expired" }> {
  const raw = readCookieValue(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  if (!raw) return { ok: false, reason: "session_required" };

  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0 || dotIdx === raw.length - 1) {
    return { ok: false, reason: "session_required" };
  }
  const expStr = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  if (!/^\d{9,12}$/.test(expStr) || !/^[A-Za-z0-9_-]{12,64}$/.test(sig)) {
    return { ok: false, reason: "session_required" };
  }
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp <= 0) {
    return { ok: false, reason: "session_required" };
  }

  const secret = getShieldSecret(env);
  const ipPrefix = getClientIpPrefix(req);
  const uaHash = await computeUaShortHash(req.headers.get("user-agent"));
  const expectedSig = await signSessionToken(secret, ipPrefix, uaHash, exp);
  if (!(await timingSafeEqual(sig, expectedSig))) {
    return { ok: false, reason: "session_required" };
  }

  if (exp <= nowSec) {
    return { ok: false, reason: "session_expired" };
  }
  return { ok: true, exp };
}

export async function verifySessionCookie(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; exp: number } | { ok: false; reason: "session_required" | "session_expired" }> {
  return verifySessionCookieFromRequest(c.req.raw, c.env);
}

const authSessionCache = new WeakMap<Request, string | null>();

export async function getAuthenticatedUsername(c: Context<{ Bindings: Env }>): Promise<string | null> {
  if (authSessionCache.has(c.req.raw)) {
    return authSessionCache.get(c.req.raw) ?? null;
  }

  let token = (c.req.header("x-rp-auth") || "").trim();
  if (!token) {
    const authHeader = (c.req.header("authorization") || "").trim();
    const m = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (m?.[1]) token = m[1].trim();
  }

  if (!token || token.length < 32 || token.length > 128) {
    authSessionCache.set(c.req.raw, null);
    return null;
  }

  const adminSecret = (c.env.ADMIN_SECRET || c.env.INGEST_SECRET || "").trim();
  if (adminSecret && (await timingSafeEqual(token, adminSecret))) {
    authSessionCache.set(c.req.raw, null);
    return null;
  }

  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();

  if (c.env.AUTH_KV) {
    try {
      const sess = await c.env.AUTH_KV.get<{ username?: string; expires_at?: string }>(`s:${tokenHash}`, "json");
      if (sess?.expires_at && sess.expires_at > nowIso) {
        const uname = (sess.username || "__authed__").trim().toLowerCase();
        authSessionCache.set(c.req.raw, uname);
        return uname;
      }
    } catch {
      // fall through to D1
    }
  }

  try {
    const row = await c.env.DB.prepare(
      `SELECT u.username AS username
       FROM user_sessions s
       LEFT JOIN user_accounts u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?
       LIMIT 1`,
    )
      .bind(tokenHash, nowIso)
      .first<{ username?: string | null }>();
    if (row) {
      const uname = (row.username || "__authed__").trim().toLowerCase();
      authSessionCache.set(c.req.raw, uname);
      return uname;
    }
    authSessionCache.set(c.req.raw, null);
    return null;
  } catch {
    authSessionCache.set(c.req.raw, null);
    return null;
  }
}

export async function isAuthenticatedUser(c: Context<{ Bindings: Env }>): Promise<boolean> {
  return Boolean(await getAuthenticatedUsername(c));
}

export function sanitizeGoPath(path: string | null | undefined): string {
  const s = (path || "").trim();
  if (!s || s === "/") return "";
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\")) return "";
  if (/[\u0000-\u001f\u007f]/.test(s) || s.length > 128) return "";
  return s;
}

export async function encodeGoTicket(
  domain: string,
  path: string,
  ipPrefix: string,
  env: Env,
  ttlSec = GO_TICKET_TTL_SEC,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const cleanDom = domain.trim().toLowerCase();
  if (!isValidHostnameShape(cleanDom) || isPrivateHost(cleanDom)) {
    throw new Error("Invalid domain for outbound ticket");
  }
  const safePath = sanitizeGoPath(path);
  const exp = nowSec + ttlSec;
  const payload = JSON.stringify({ d: cleanDom, p: safePath, i: ipPrefix, e: exp });
  const payloadB64 = base64UrlEncode(textEnc.encode(payload));
  const sigBytes = await hmacSha256(getShieldSecret(env), `rp_go|${payloadB64}`);
  const sigB64 = base64UrlEncode(sigBytes.subarray(0, 16));
  return `${payloadB64}.${sigB64}`;
}

export async function decodeGoTicket(
  ticket: string,
  ipPrefix: string,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ domain: string; path: string; exp: number } | null> {
  if (!ticket || typeof ticket !== "string") return null;
  const dotIdx = ticket.indexOf(".");
  if (dotIdx <= 0 || dotIdx === ticket.length - 1 || ticket.indexOf(".", dotIdx + 1) !== -1) {
    return null;
  }
  const payloadB64 = ticket.slice(0, dotIdx);
  const sigB64 = ticket.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]{16,64}$/.test(sigB64)) {
    return null;
  }

  const expectedBytes = await hmacSha256(getShieldSecret(env), `rp_go|${payloadB64}`);
  const expectedSig = base64UrlEncode(expectedBytes.subarray(0, 16));
  if (!(await timingSafeEqual(sigB64, expectedSig))) {
    return null;
  }

  const rawBytes = base64UrlDecode(payloadB64);
  if (!rawBytes) return null;

  let parsed: { d?: unknown; p?: unknown; i?: unknown; e?: unknown };
  try {
    parsed = JSON.parse(textDec.decode(rawBytes)) as { d?: unknown; p?: unknown; i?: unknown; e?: unknown };
  } catch {
    return null;
  }

  if (
    typeof parsed.d !== "string" ||
    typeof parsed.p !== "string" ||
    typeof parsed.i !== "string" ||
    typeof parsed.e !== "number"
  ) {
    return null;
  }
  if (!Number.isFinite(parsed.e) || parsed.e <= nowSec) return null;
  if (parsed.i !== ipPrefix) return null;

  const cleanDom = parsed.d.trim().toLowerCase();
  if (!isValidHostnameShape(cleanDom) || isPrivateHost(cleanDom)) return null;
  const safePath = sanitizeGoPath(parsed.p);
  if (parsed.p !== "" && safePath !== parsed.p) return null;

  return { domain: cleanDom, path: safePath, exp: parsed.e };
}

const isolateRevealBuckets = new Map<string, number[]>();

function checkIsolateRevealFallback(
  ipHash: string,
  minuteLimit: number,
  hourLimit: number,
  nowMs: number,
): { allowed: boolean; remainingMinute: number } {
  const hourAgo = nowMs - 3_600_000;
  const minAgo = nowMs - 60_000;
  const existing = (isolateRevealBuckets.get(ipHash) ?? []).filter((ts) => ts >= hourAgo);
  let cntMin = 0;
  for (const ts of existing) {
    if (ts >= minAgo) cntMin++;
  }
  if (cntMin >= minuteLimit || existing.length >= hourLimit) {
    isolateRevealBuckets.set(ipHash, existing);
    return { allowed: false, remainingMinute: 0 };
  }
  existing.push(nowMs);
  if (isolateRevealBuckets.size > 4000) {
    isolateRevealBuckets.clear();
  }
  isolateRevealBuckets.set(ipHash, existing);
  return { allowed: true, remainingMinute: Math.max(0, minuteLimit - (cntMin + 1)) };
}

export async function checkAndRecordReveal(
  db: D1Database,
  domain: string,
  intent: string,
  ipHash: string,
  uaFamily: string,
  isLoggedIn: boolean,
): Promise<{ allowed: boolean; remainingMinute: number }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const minuteAgoIso = new Date(nowMs - 60_000).toISOString();
  const hourAgoIso = new Date(nowMs - 3_600_000).toISOString();

  const minuteLimit = isLoggedIn ? 30 : 12;
  const hourLimit = isLoggedIn ? 120 : 40;

  let cntMin = 0;
  let cntHour = 0;
  try {
    const row = await db
      .prepare(
        `SELECT
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS cnt_min,
           COUNT(*) AS cnt_hour
         FROM outbound_clicks
         WHERE ip_hash = ? AND created_at >= ?`,
      )
      .bind(minuteAgoIso, ipHash, hourAgoIso)
      .first<{ cnt_min: number | null; cnt_hour: number | null }>();
    cntMin = Number(row?.cnt_min ?? 0);
    cntHour = Number(row?.cnt_hour ?? 0);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "");
    if (msg.includes("no such table") || /D1_ERROR|exceeded.*limit|row read limit|write limit|quota|7500/i.test(msg)) {
      return checkIsolateRevealFallback(ipHash, minuteLimit, hourLimit, nowMs);
    }
    throw err;
  }

  if (cntMin >= minuteLimit || cntHour >= hourLimit) {
    return { allowed: false, remainingMinute: 0 };
  }

  try {
    await db
      .prepare(
        `INSERT INTO outbound_clicks (domain, intent, ip_hash, ua_family, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(domain, intent, ipHash, uaFamily, nowIso)
      .run();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "");
    if (!msg.includes("no such table") && !/D1_ERROR|7500|write limit|row read limit|quota/i.test(msg)) {
      throw err;
    }
  }

  return {
    allowed: true,
    remainingMinute: Math.max(0, minuteLimit - (cntMin + 1)),
  };
}

export function authRequiredJson(
  c: Context<{ Bindings: Env }>,
  message = "请先登录或注册账号，解锁全部 22,320 家站点比价、筛选搜索、站点详情与直达链接",
) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      ok: false,
      error: "auth_required",
      message,
    },
    401,
  );
}

/**
 * Checks whether an unauthenticated `/api/v1/market` call is strictly the initial
 * default homepage sample preview (default model, page 1, no search/filters).
 */
export function isDefaultMarketPreviewQuery(c: Context<{ Bindings: Env }>): boolean {
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (page > 1) return false;
  if ((c.req.query("q") || "").trim()) return false;

  const model = (c.req.query("model") || "").trim().toLowerCase();
  if (model && model !== "deepseek-v4.1-flash") return false;

  const scene = (c.req.query("scene") || "").trim().toLowerCase();
  const allowedScenes = new Set(["", "personal", "production", "enterprise", "geek", "all"]);
  if (!allowedScenes.has(scene)) return false;

  const sort = (c.req.query("sort") || "").trim().toLowerCase();
  const sortAllowedForPreview =
    !sort ||
    sort === "value" ||
    sort === "score" ||
    (scene === "production" && sort === "uptime");
  if (!sortAllowedForPreview) return false;

  const dir = (c.req.query("dir") || "").trim().toLowerCase();
  if (dir && dir !== "desc") return false;

  const lane = (c.req.query("lane") || "").trim().toLowerCase();
  if (lane && lane !== "standard") return false;

  const kind = (c.req.query("kind") || "").trim().toLowerCase();
  if (kind && kind !== "token") return false;

  if (c.req.query("dedup") === "0") return false;

  const blockedFilterParams = [
    "budget",
    "minPrice",
    "maxPrice",
    "maxInput",
    "maxOutput",
    "maxCache",
    "maxTopup",
    "onlyVerified",
    "onlyFree",
    "onlyWeb",
    "onlyClean",
    "onlyCache",
    "onlyClaudeCode",
    "minUptime",
    "requiresInvoice",
  ];
  for (const key of blockedFilterParams) {
    const val = (c.req.query(key) || "").trim();
    if (val && val !== "0" && val !== "false") return false;
  }
  return true;
}

export function paginationLimitJson(
  c: Context<{ Bindings: Env }>,
  message = "匿名浏览最多查看前 5 页，请使用关键词/价格筛选精准定位，或登录账号解锁全库翻页",
) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      ok: false,
      error: "pagination_limit",
      message,
    },
    403,
  );
}

export async function cachedOrDirectJson<T>(
  c: Context<{ Bindings: Env }>,
  allowEdgeCache: boolean,
  ttlSeconds: number,
  swrSeconds: number,
  compute: () => Promise<T>,
): Promise<Response> {
  if (allowEdgeCache) {
    return cachedJson(c, ttlSeconds, swrSeconds, compute);
  }
  c.header("Cache-Control", "private, no-store");
  return c.json(await compute());
}
