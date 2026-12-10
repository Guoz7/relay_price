import { Hono, type Context } from "hono";
import { type Env, timingSafeEqual } from "../env.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";
import {
  authRequiredJson,
  getAuthenticatedUsername,
  getShieldSecret,
  isAuthenticatedUser,
  maskDomain,
  resolveDomainParam,
} from "../lib/shield.js";
import { getSnapshotStationByDomain } from "../lib/snapshot.js";

export const shotsRoutes = new Hono<{ Bindings: Env }>();

export const SHOT_TOKEN_TTL_SEC = 900; // 15 minutes
export const MAX_ADMIN_SHOT_BYTES = 460_800; // 450 KB hard cap
export const MIN_ADMIN_SHOT_BYTES = 12;
export const DAILY_KV_WRITE_QUOTA_LIMIT = 800;
export const COVERAGE_DISCLAIMER =
  "登录后免费查看公开页实拍留证存档：全站约 35%–42% 站点可展示公开价格页，其余站点因登录墙或人机盾仅显示入口页，快照仅供比较参考。";

const SHOT_OBJECT_KEY_RE = /^[a-z0-9._/-]+\.(webp|png|jpg|jpeg)$/;
const KV_SHOT_ID_RE = /^shot_[a-f0-9]{12,32}$/;
const DATA_URI_IMAGE_PREFIX_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/i;
const INTERNAL_ORIGIN = "https://internal.local";
const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export type SiteShotKind = "home" | "pricing" | "status" | "console" | "archive";
export type ShotImageMime = "image/webp" | "image/png" | "image/jpeg";
export type ShotTokenSource = "r2" | "kv" | "asset";
export type ShotItemSource = "r2" | "kv" | "assets";
export type ShotStorageMode = "r2" | "kv" | "assets" | "none";

const VALID_SHOT_KINDS = new Set<SiteShotKind>(["pricing", "home", "status", "console", "archive"]);
const VALID_IMAGE_MIMES = new Set<ShotImageMime>(["image/webp", "image/png", "image/jpeg"]);
const VALID_TOKEN_SOURCES = new Set<ShotTokenSource>(["r2", "kv", "asset"]);

export interface ShotTokenPayload {
  u: string;
  k: string;
  e: number;
  s?: ShotTokenSource;
  m?: ShotImageMime;
}

export interface SiteShotItem {
  id: string;
  capturedAt: string;
  kind: SiteShotKind;
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  signedUrl: string | null;
  expiresInSec?: number;
  sizeBytes?: number | null;
  watermarkLabel: string;
  source?: ShotItemSource;
}

export interface SiteShotsResponse {
  ok: true;
  domain: string;
  isMember: boolean;
  /** @deprecated alias of `isMember` (always true for logged-in callers). */
  isSubscriber: boolean;
  r2Configured: boolean;
  storageReady: boolean;
  storageMode: ShotStorageMode;
  coverageDisclaimer: string;
  totalAvailable: number;
  lockedCount: number;
  shots: SiteShotItem[];
}

interface KvShotIndexEntry {
  id: string;
  domain: string;
  kind: SiteShotKind;
  mime: ShotImageMime;
  sizeBytes: number;
  capturedAt: string;
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  r2Key?: string | null;
}

interface KvShotBlobMetadata {
  domain?: string;
  kind?: string;
  mime?: string;
  capturedAt?: string;
  sizeBytes?: number;
  r2Key?: string | null;
}

interface InternalShotManifestEntry {
  kind?: string;
  file?: string;
  bytes?: number;
  sha256?: string;
  captured_at?: string;
  capturedAt?: string;
  login_wall?: boolean;
  loginWallDetected?: boolean;
  has_pricing_content?: boolean;
  hasPricingContent?: boolean;
}

interface InternalShotManifest {
  stations?: Record<
    string,
    {
      captured_at?: string;
      shots?: InternalShotManifestEntry[];
    }
  >;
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

async function hmacSha256(secret: string, input: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEnc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, textEnc.encode(input));
  return new Uint8Array(sig);
}

async function sha256ShortId(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEnc.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 6; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return `shot_${hex}`;
}

function generateRandomShotId(): string {
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  let hex = "";
  for (let i = 0; i < rand.length; i++) {
    hex += (rand[i] ?? 0).toString(16).padStart(2, "0");
  }
  return `shot_${hex}`;
}

export function validateImageMagic(buf: ArrayBuffer): ShotImageMime | null {
  const bytes = new Uint8Array(buf);
  // WebP: RIFF (0..3) + WEBP (8..11)
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // PNG: 89 50 4E 47
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

export function isSafeShotObjectKey(key: string): boolean {
  if (!key || typeof key !== "string" || key.length > 512) return false;
  if (key.startsWith("/") || key.includes("\\") || key.includes("..") || key.includes("//")) {
    return false;
  }
  return SHOT_OBJECT_KEY_RE.test(key);
}

function isSafeKvShotId(id: string): boolean {
  return typeof id === "string" && KV_SHOT_ID_RE.test(id);
}

function contentTypeFromKey(key: string): ShotImageMime {
  const lower = key.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/webp";
}

function extFromMime(mime: ShotImageMime): "webp" | "png" | "jpg" {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  return "webp";
}

function utcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10).replace(/-/g, "");
}

function parseIsoDate(raw: unknown): string | null {
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? raw.toISOString() : null;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ts = Date.parse(raw.trim());
    if (Number.isFinite(ts)) return new Date(ts).toISOString();
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (Number.isFinite(d.getTime())) return d.toISOString();
  }
  return null;
}

function parseDateFromKey(key: string): string | null {
  const isoMatch = /(20\d{2}-\d{2}-\d{2})/.exec(key);
  if (isoMatch?.[1]) {
    const ts = Date.parse(`${isoMatch[1]}T00:00:00.000Z`);
    if (Number.isFinite(ts)) return new Date(ts).toISOString();
  }
  const compactMatch = /(?:^|[^0-9])(20\d{2})(\d{2})(\d{2})(?:[^0-9]|$)/.exec(key);
  if (compactMatch) {
    const candidate = `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}T00:00:00.000Z`;
    const ts = Date.parse(candidate);
    if (Number.isFinite(ts)) return new Date(ts).toISOString();
  }
  return null;
}

function inferShotKind(rawKind: string | undefined, objectKey: string): SiteShotKind {
  const k = (rawKind || "").trim().toLowerCase() as SiteShotKind;
  if (VALID_SHOT_KINDS.has(k)) {
    return k;
  }
  const lowerKey = objectKey.toLowerCase();
  if (lowerKey.includes("pricing") || lowerKey.includes("price") || lowerKey.includes("models")) {
    return "pricing";
  }
  if (lowerKey.includes("console") || lowerKey.includes("dashboard")) {
    return "console";
  }
  if (lowerKey.includes("status")) {
    return "status";
  }
  if (lowerKey.includes("home") || lowerKey.includes("entry") || lowerKey.includes("login") || lowerKey.includes("index")) {
    return "home";
  }
  return "archive";
}

function parseBoolFlag(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
  }
  return null;
}

function formatWatermarkLabel(capturedAtIso: string): string {
  const ymd = /^\d{4}-\d{2}-\d{2}/.test(capturedAtIso)
    ? capturedAtIso.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  return `由 RelayPrice 存档 · 仅供比较参考 · 拍摄于 ${ymd}`;
}

async function verifyAdminAuth(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const secret = (c.env.ADMIN_SECRET || c.env.INGEST_SECRET || "").trim();
  if (!secret) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "admin_secret_not_configured" }, 503);
  }
  const authHeader = (c.req.header("Authorization") || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const token = match?.[1]?.trim() || "";
  if (!token || !(await timingSafeEqual(token, secret))) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "unauthorized" }, 403);
  }
  return null;
}

function decodeBase64Image(
  raw: unknown,
): { ok: true; buffer: ArrayBuffer } | { ok: false; status: 400 | 413; error: "invalid_base64" | "image_too_large" } {
  if (typeof raw !== "string") {
    return { ok: false, status: 400, error: "invalid_base64" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: "invalid_base64" };
  }
  const withoutPrefix = trimmed.replace(DATA_URI_IMAGE_PREFIX_RE, "");
  const cleaned = withoutPrefix.replace(/\s+/g, "");
  if (!cleaned) {
    return { ok: false, status: 400, error: "invalid_base64" };
  }
  // Reject huge payloads early before running regex/atob (450 KB -> 614,400 base64 chars)
  if (cleaned.length > 4_000_000) {
    return { ok: false, status: 413, error: "image_too_large" };
  }
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return { ok: false, status: 400, error: "invalid_base64" };
  }
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const expectedBytes = (cleaned.length / 4) * 3 - padding;
  if (expectedBytes > MAX_ADMIN_SHOT_BYTES) {
    return { ok: false, status: 413, error: "image_too_large" };
  }
  try {
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    if (out.byteLength > MAX_ADMIN_SHOT_BYTES) {
      return { ok: false, status: 413, error: "image_too_large" };
    }
    return {
      ok: true,
      buffer: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength),
    };
  } catch {
    return { ok: false, status: 400, error: "invalid_base64" };
  }
}

export async function signShotToken(
  username: string,
  objectKey: string,
  env: Env,
  ttlSec = SHOT_TOKEN_TTL_SEC,
  nowSec = Math.floor(Date.now() / 1000),
  opts?: { source?: ShotTokenSource; mime?: ShotImageMime },
): Promise<string> {
  const payload: ShotTokenPayload = {
    u: username,
    k: objectKey,
    e: nowSec + ttlSec,
    ...(opts?.source ? { s: opts.source } : {}),
    ...(opts?.mime ? { m: opts.mime } : {}),
  };
  const payloadB64 = base64UrlEncode(textEnc.encode(JSON.stringify(payload)));
  const sigBytes = await hmacSha256(getShieldSecret(env), payloadB64);
  const sigB64 = base64UrlEncode(sigBytes);
  return `${payloadB64}.${sigB64}`;
}

export async function verifyShotToken(
  token: string,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<ShotTokenPayload | null> {
  if (!token || typeof token !== "string") return null;
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1 || trimmed.indexOf(".", dotIdx + 1) !== -1) {
    return null;
  }

  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]{16,128}$/.test(sigB64)) {
    return null;
  }

  const expectedBytes = await hmacSha256(getShieldSecret(env), payloadB64);
  const expectedSig = base64UrlEncode(expectedBytes);
  if (!(await timingSafeEqual(sigB64, expectedSig))) {
    return null;
  }

  const rawBytes = base64UrlDecode(payloadB64);
  if (!rawBytes || rawBytes.length > 4096) return null;

  let parsed: { u?: unknown; k?: unknown; e?: unknown; s?: unknown; m?: unknown };
  try {
    parsed = JSON.parse(textDec.decode(rawBytes)) as {
      u?: unknown;
      k?: unknown;
      e?: unknown;
      s?: unknown;
      m?: unknown;
    };
  } catch {
    return null;
  }

  if (
    typeof parsed.u !== "string" ||
    !parsed.u.trim() ||
    parsed.u.length > 160 ||
    typeof parsed.k !== "string" ||
    typeof parsed.e !== "number" ||
    !Number.isFinite(parsed.e)
  ) {
    return null;
  }

  if (parsed.e <= nowSec) {
    return null;
  }

  let source: ShotTokenSource = "r2";
  if (parsed.s !== undefined) {
    if (typeof parsed.s !== "string" || !VALID_TOKEN_SOURCES.has(parsed.s as ShotTokenSource)) {
      return null;
    }
    source = parsed.s as ShotTokenSource;
  }

  let mime: ShotImageMime | undefined;
  if (parsed.m !== undefined) {
    if (typeof parsed.m !== "string" || !VALID_IMAGE_MIMES.has(parsed.m as ShotImageMime)) {
      return null;
    }
    mime = parsed.m as ShotImageMime;
  }

  if (source === "kv") {
    if (!isSafeKvShotId(parsed.k)) {
      return null;
    }
  } else {
    if (!isSafeShotObjectKey(parsed.k)) {
      return null;
    }
  }

  return {
    u: parsed.u,
    k: parsed.k,
    e: parsed.e,
    s: source,
    ...(mime ? { m: mime } : {}),
  };
}

interface DiscoveredShot {
  explicitId?: string;
  idSeed: string;
  tokenSource: ShotTokenSource;
  tokenKey: string;
  source: ShotItemSource;
  mime: ShotImageMime;
  capturedAt: string;
  uploadedTs: number;
  capturedTs: number;
  kind: SiteShotKind;
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  sizeBytes: number | null;
}

async function loadKvShotsForDomain(env: Env, domain: string): Promise<DiscoveredShot[]> {
  if (!env.AUTH_KV || typeof env.AUTH_KV.get !== "function") return [];
  try {
    const raw = await env.AUTH_KV.get<KvShotIndexEntry[]>(`shot:idx:v1:${domain.toLowerCase()}`, "json");
    if (!Array.isArray(raw)) return [];
    const out: DiscoveredShot[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      if (!isSafeKvShotId(entry.id)) continue;
      const kind = inferShotKind(entry.kind, `${entry.id}.webp`);
      const mime: ShotImageMime = VALID_IMAGE_MIMES.has(entry.mime) ? entry.mime : "image/webp";
      const capturedAt = parseIsoDate(entry.capturedAt) || new Date().toISOString();
      const ts = Date.parse(capturedAt) || 0;
      const loginWallDetected = Boolean(entry.loginWallDetected);
      const hasPricingContent =
        typeof entry.hasPricingContent === "boolean"
          ? entry.hasPricingContent
          : !loginWallDetected && (kind === "pricing" || kind === "console");
      out.push({
        explicitId: entry.id,
        idSeed: `kv:${entry.id}`,
        tokenSource: "kv",
        tokenKey: entry.id,
        source: "kv",
        mime,
        capturedAt,
        uploadedTs: ts,
        capturedTs: ts,
        kind,
        hasPricingContent,
        loginWallDetected,
        sizeBytes: typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function loadInternalManifestForDomain(env: Env, domain: string): Promise<DiscoveredShot[]> {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") return [];
  try {
    const resp = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/shots/manifest.json`));
    if (!resp.ok) return [];
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return [];
    const doc = (await resp.json()) as InternalShotManifest | null;
    const domLower = domain.toLowerCase();
    const entry = doc?.stations?.[domLower];
    if (!entry || !Array.isArray(entry.shots)) return [];

    const out: DiscoveredShot[] = [];
    for (let i = 0; i < entry.shots.length; i++) {
      const sh = entry.shots[i];
      if (!sh || typeof sh !== "object") continue;
      const rawFile = typeof sh.file === "string" ? sh.file.trim().replace(/\\/g, "/").toLowerCase() : "";
      let assetRelPath = "";
      if (rawFile) {
        if (rawFile.startsWith("shots/")) {
          const stripped = rawFile.slice("shots/".length);
          assetRelPath = stripped.startsWith(`${domLower}/`) ? stripped : "";
        } else if (rawFile.startsWith(`${domLower}/`)) {
          assetRelPath = rawFile;
        } else if (!rawFile.includes("/")) {
          assetRelPath = `${domLower}/${rawFile}`;
        }
      }
      if (!assetRelPath || !isSafeShotObjectKey(assetRelPath)) continue;

      const capturedAt =
        parseIsoDate(sh.capturedAt) ||
        parseIsoDate(sh.captured_at) ||
        parseIsoDate(entry.captured_at) ||
        new Date().toISOString();
      const ts = Date.parse(capturedAt) || 0;
      const loginWallDetected = Boolean(sh.loginWallDetected ?? sh.login_wall ?? false);
      const kind = inferShotKind(sh.kind, assetRelPath);
      const explicitPricing = parseBoolFlag(sh.hasPricingContent ?? sh.has_pricing_content);
      const hasPricingContent =
        explicitPricing !== null ? explicitPricing : !loginWallDetected && (kind === "pricing" || kind === "console");

      out.push({
        idSeed: `asset:${assetRelPath}`,
        tokenSource: "asset",
        tokenKey: assetRelPath,
        source: "assets",
        mime: contentTypeFromKey(assetRelPath),
        capturedAt,
        uploadedTs: ts,
        capturedTs: ts,
        kind,
        hasPricingContent,
        loginWallDetected,
        sizeBytes: typeof sh.bytes === "number" && Number.isFinite(sh.bytes) ? sh.bytes : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

shotsRoutes.get("/sites/:domain/shots", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看站点网页实拍快照存档需先登录账号");
  }

  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
  if (!dom || dom.includes("..")) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  c.header("Cache-Control", "private, no-store");

  const bucket = c.env.SHOTS_BUCKET;
  const r2Configured = Boolean(bucket);
  const username = (await getAuthenticatedUsername(c)) || "__authed__";

  // Tier 1: Private R2 (both `<domain>/` and legacy `shots/<domain>/` + `shots/<domain>.webp`)
  const r2Items: DiscoveredShot[] = [];
  if (bucket) {
    const r2ByKey = new Map<string, R2Object>();
    for (const prefix of [`${dom}/`, `shots/${dom}/`]) {
      try {
        const listOpts = {
          prefix,
          include: ["customMetadata"] as Array<"httpMetadata" | "customMetadata">,
          limit: 20,
        };
        const listed = await bucket.list(listOpts as R2ListOptions);
        for (const obj of listed.objects ?? []) {
          if (obj?.key && isSafeShotObjectKey(obj.key) && !r2ByKey.has(obj.key)) {
            r2ByKey.set(obj.key, obj);
          }
        }
      } catch {
        // R2 list failure degrades gracefully instead of 500
      }
    }

    try {
      const legacySingle = await bucket.head(`shots/${dom}.webp`);
      if (legacySingle?.key && isSafeShotObjectKey(legacySingle.key) && !r2ByKey.has(legacySingle.key)) {
        r2ByKey.set(legacySingle.key, legacySingle);
      }
    } catch {
      // R2 head failure degrades gracefully
    }

    for (const obj of r2ByKey.values()) {
      const meta = obj.customMetadata ?? {};
      const capturedAt =
        parseIsoDate(meta.capturedAt) ||
        parseIsoDate(meta.captured_at) ||
        parseIsoDate(obj.uploaded) ||
        parseDateFromKey(obj.key) ||
        new Date().toISOString();
      const uploadedIso = parseIsoDate(obj.uploaded);
      const uploadedTs = uploadedIso ? Date.parse(uploadedIso) : 0;
      const capturedTs = Date.parse(capturedAt) || 0;

      const lowerKey = obj.key.toLowerCase();
      const explicitLogin = parseBoolFlag(meta.loginWallDetected ?? meta.login_wall);
      const loginWallDetected =
        explicitLogin !== null
          ? explicitLogin
          : lowerKey.includes("login") || lowerKey.includes("wall") || lowerKey.includes("gate");

      const kind = inferShotKind(meta.kind, obj.key);
      const explicitPricing = parseBoolFlag(meta.hasPricingContent ?? meta.has_pricing_content);
      const hasPricingContent =
        explicitPricing !== null
          ? explicitPricing
          : !loginWallDetected && (kind === "pricing" || kind === "console" || kind === "archive");

      r2Items.push({
        idSeed: obj.key,
        tokenSource: "r2",
        tokenKey: obj.key,
        source: "r2",
        mime: contentTypeFromKey(obj.key),
        capturedAt,
        uploadedTs,
        capturedTs,
        kind,
        hasPricingContent,
        loginWallDetected,
        sizeBytes: typeof obj.size === "number" && Number.isFinite(obj.size) ? obj.size : null,
      });
    }
  }

  // Tier 2 (AUTH_KV) & Tier 3 (bundled private ASSETS) in parallel
  const [kvItems, assetItems] = await Promise.all([
    loadKvShotsForDomain(c.env, dom),
    loadInternalManifestForDomain(c.env, dom),
  ]);

  const sortNewestFirst = (a: DiscoveredShot, b: DiscoveredShot) =>
    b.uploadedTs - a.uploadedTs || b.capturedTs - a.capturedTs || b.idSeed.localeCompare(a.idSeed);

  r2Items.sort(sortNewestFirst);
  kvItems.sort(sortNewestFirst);
  assetItems.sort(sortNewestFirst);

  // Merge across all 3 tiers, deduping R2 > KV > Assets for the same kind
  const discovered: DiscoveredShot[] = [];
  const coveredKinds = new Set<SiteShotKind>();

  for (const item of r2Items) {
    discovered.push(item);
    coveredKinds.add(item.kind);
  }
  for (const item of kvItems) {
    if (coveredKinds.has(item.kind)) continue;
    discovered.push(item);
    coveredKinds.add(item.kind);
  }
  for (const item of assetItems) {
    if (coveredKinds.has(item.kind)) continue;
    discovered.push(item);
    coveredKinds.add(item.kind);
  }

  discovered.sort(sortNewestFirst);

  const hasKv = discovered.some((item) => item.source === "kv");
  const hasAssets = discovered.some((item) => item.source === "assets");
  const storageReady = Boolean(bucket) || discovered.length > 0;
  const storageMode: ShotStorageMode = bucket ? "r2" : hasKv ? "kv" : hasAssets ? "assets" : "none";

  // Login is already enforced above: every logged-in user gets 15-minute private signed links for free.
  const isMember = true;
  const shots: SiteShotItem[] = await Promise.all(
    discovered.map(async (item) => {
      const id = item.explicitId ?? (await sha256ShortId(item.idSeed));
      let signedUrl: string | null = null;
      let expiresInSec: number | undefined;
      if (isMember) {
        const sigToken = await signShotToken(username, item.tokenKey, c.env, SHOT_TOKEN_TTL_SEC, undefined, {
          source: item.tokenSource,
          mime: item.mime,
        });
        signedUrl = `/api/v1/shots/signed/${sigToken}`;
        expiresInSec = SHOT_TOKEN_TTL_SEC;
      }
      return {
        id,
        capturedAt: item.capturedAt,
        kind: item.kind,
        hasPricingContent: item.hasPricingContent,
        loginWallDetected: item.loginWallDetected,
        signedUrl,
        ...(expiresInSec !== undefined ? { expiresInSec } : {}),
        sizeBytes: item.sizeBytes,
        watermarkLabel: formatWatermarkLabel(item.capturedAt),
        source: item.source,
      };
    }),
  );

  const totalAvailable = shots.length;
  const lockedCount = 0;

  const body: SiteShotsResponse = {
    ok: true,
    domain: maskDomain(dom),
    isMember,
    // Deprecated alias for older clients: always true for a logged-in caller.
    isSubscriber: isMember,
    r2Configured,
    storageReady,
    storageMode,
    coverageDisclaimer: COVERAGE_DISCLAIMER,
    totalAvailable,
    lockedCount,
    shots,
  };

  return c.json(body);
});

shotsRoutes.get("/shots/signed/:sigToken", async (c) => {
  const sigToken = c.req.param("sigToken") || "";
  const parsed = await verifyShotToken(sigToken, c.env);
  if (!parsed) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "invalid_or_expired_shot_token" }, 403);
  }

  const source: ShotTokenSource = parsed.s ?? "r2";
  let rawBuf: ArrayBuffer | null = null;
  let sourceHeader: ShotItemSource = "r2";

  if (source === "r2") {
    sourceHeader = "r2";
    if (!c.env.SHOTS_BUCKET) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_unavailable" }, 503);
    }
    let obj: R2ObjectBody | null = null;
    try {
      obj = await c.env.SHOTS_BUCKET.get(parsed.k);
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_error" }, 503);
    }
    if (!obj) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shot_not_found" }, 404);
    }
    try {
      rawBuf = await obj.arrayBuffer();
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_error" }, 503);
    }
  } else if (source === "kv") {
    sourceHeader = "kv";
    if (!c.env.AUTH_KV) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_unavailable" }, 503);
    }
    try {
      rawBuf = await c.env.AUTH_KV.get(`shot:blob:v1:${parsed.k}`, "arrayBuffer");
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_error" }, 503);
    }
    if (!rawBuf) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shot_not_found" }, 404);
    }
  } else {
    sourceHeader = "assets";
    if (!c.env.ASSETS || typeof c.env.ASSETS.fetch !== "function") {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_unavailable" }, 503);
    }
    let assetResp: Response;
    try {
      assetResp = await c.env.ASSETS.fetch(
        new Request(`${INTERNAL_ORIGIN}/_internal_snap/shots/${parsed.k}`, { method: "GET" }),
      );
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_error" }, 503);
    }
    if (!assetResp.ok) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shot_not_found" }, 404);
    }
    const ct = (assetResp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shot_not_found" }, 404);
    }
    try {
      rawBuf = await assetResp.arrayBuffer();
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "shots_storage_error" }, 503);
    }
  }

  const detectedMime = validateImageMagic(rawBuf);
  if (!detectedMime || !VALID_IMAGE_MIMES.has(detectedMime)) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "unsupported_format" }, 415);
  }

  const headers = new Headers();
  headers.set("Content-Type", detectedMime);
  headers.set("Cache-Control", "private, max-age=300");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Disposition", "inline");
  headers.set("X-Shot-Source", sourceHeader);

  return new Response(rawBuf, {
    status: 200,
    headers,
  });
});

shotsRoutes.post("/admin/shots/upload", async (c) => {
  const authErr = await verifyAdminAuth(c);
  if (authErr) return authErr;

  c.header("Cache-Control", "no-store");

  let body: Record<string, unknown>;
  try {
    const parsed = await c.req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return c.json({ ok: false, error: "invalid_json" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }

  // 2. Validate kind against strict whitelist
  const kindRaw = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";
  if (!VALID_SHOT_KINDS.has(kindRaw as SiteShotKind)) {
    return c.json({ ok: false, error: "invalid_kind" }, 400);
  }
  const kind = kindRaw as SiteShotKind;

  // 3. Validate domain and verify existence in snapshot or D1 stations table
  const rawDomain = typeof body.domain === "string" ? body.domain.trim() : "";
  const dom = await resolveDomainParam(rawDomain, c.env);
  if (!dom || dom.includes("..")) {
    return c.json({ ok: false, error: "unknown_domain" }, 400);
  }

  let domainExists = Boolean(await getSnapshotStationByDomain(c.env, dom));
  if (!domainExists && c.env.DB && typeof c.env.DB.prepare === "function") {
    try {
      const row = await c.env.DB.prepare("SELECT domain FROM stations WHERE domain = ? LIMIT 1")
        .bind(dom)
        .first<{ domain?: string | null }>();
      domainExists = Boolean(row?.domain);
    } catch {
      domainExists = false;
    }
  }
  if (!domainExists) {
    return c.json({ ok: false, error: "unknown_domain" }, 400);
  }

  // 4. Require explicit redaction confirmation
  if (body.redacted !== true) {
    return c.json({ ok: false, error: "must_confirm_redaction" }, 400);
  }

  // 5 & 6. Decode base64 image & enforce hard size bounds
  const decoded = decodeBase64Image(body.image);
  if (!decoded.ok) {
    return c.json({ ok: false, error: decoded.error }, decoded.status);
  }
  const rawBuf = decoded.buffer;
  if (rawBuf.byteLength > MAX_ADMIN_SHOT_BYTES) {
    return c.json({ ok: false, error: "image_too_large" }, 413);
  }
  if (rawBuf.byteLength < MIN_ADMIN_SHOT_BYTES) {
    return c.json({ ok: false, error: "invalid_image" }, 400);
  }

  // 7. Byte-level magic bytes check
  const mime = validateImageMagic(rawBuf);
  if (!mime) {
    return c.json({ ok: false, error: "unsupported_format" }, 415);
  }

  if (!c.env.SHOTS_BUCKET && !c.env.AUTH_KV) {
    return c.json({ ok: false, error: "shots_storage_unavailable" }, 503);
  }

  // 8. Daily KV write quota guard
  const counterKey = `kv:write-counter:${utcDateKey()}`;
  let currentWrites = 0;
  if (c.env.AUTH_KV) {
    try {
      const rawCnt = await c.env.AUTH_KV.get(counterKey);
      const parsedCnt = rawCnt ? Number(rawCnt) : 0;
      currentWrites = Number.isFinite(parsedCnt) && parsedCnt > 0 ? Math.floor(parsedCnt) : 0;
    } catch {
      currentWrites = 0;
    }
    if (currentWrites >= DAILY_KV_WRITE_QUOTA_LIMIT) {
      return c.json({ ok: false, error: "daily_write_quota_exceeded" }, 429);
    }
  }

  // 9. Persist to R2 (if bound) and AUTH_KV (if bound)
  const id = generateRandomShotId();
  const capturedAt = new Date().toISOString();
  const ext = extFromMime(mime);
  const hasPricingContent = kind === "pricing" || kind === "console";
  let r2Key: string | null = null;

  if (c.env.SHOTS_BUCKET) {
    r2Key = `${dom}/${kind}.${ext}`;
    await c.env.SHOTS_BUCKET.put(r2Key, rawBuf, {
      httpMetadata: { contentType: mime },
      customMetadata: {
        domain: dom,
        kind,
        capturedAt,
        hasPricingContent: String(hasPricingContent),
        loginWallDetected: "false",
        source: "admin",
      },
    });
  }

  if (c.env.AUTH_KV) {
    const blobMeta: KvShotBlobMetadata = {
      domain: dom,
      kind,
      mime,
      capturedAt,
      sizeBytes: rawBuf.byteLength,
      r2Key,
    };
    await c.env.AUTH_KV.put(`shot:blob:v1:${id}`, rawBuf, { metadata: blobMeta });

    const idxKey = `shot:idx:v1:${dom}`;
    let existing: KvShotIndexEntry[] = [];
    try {
      const parsedIdx = await c.env.AUTH_KV.get<KvShotIndexEntry[]>(idxKey, "json");
      if (Array.isArray(parsedIdx)) {
        existing = parsedIdx;
      }
    } catch {
      existing = [];
    }

    const nextIdx: KvShotIndexEntry[] = [
      {
        id,
        domain: dom,
        kind,
        mime,
        sizeBytes: rawBuf.byteLength,
        capturedAt,
        hasPricingContent,
        loginWallDetected: false,
        r2Key,
      },
      ...existing.filter((entry) => entry && typeof entry === "object" && entry.kind !== kind && entry.id !== id),
    ].slice(0, 12);

    await c.env.AUTH_KV.put(idxKey, JSON.stringify(nextIdx));
    await c.env.AUTH_KV.put(counterKey, String(currentWrites + 1), { expirationTtl: 86400 });
  }

  return c.json({
    ok: true,
    id,
    domain: dom,
    kind,
    mime,
    sizeBytes: rawBuf.byteLength,
    capturedAt,
    storage: c.env.SHOTS_BUCKET ? "r2" : "kv",
  });
});

shotsRoutes.delete("/admin/shots/:id", async (c) => {
  const authErr = await verifyAdminAuth(c);
  if (authErr) return authErr;

  c.header("Cache-Control", "no-store");

  const id = (c.req.param("id") || "").trim();
  if (!isSafeKvShotId(id)) {
    return c.json({ ok: false, error: "invalid_shot_id" }, 400);
  }

  if (!c.env.AUTH_KV) {
    return c.json({ ok: false, error: "shots_storage_unavailable" }, 503);
  }

  const blobKey = `shot:blob:v1:${id}`;
  const found = await c.env.AUTH_KV.getWithMetadata<KvShotBlobMetadata>(blobKey, "arrayBuffer");
  const meta = found?.metadata;
  if (!meta || typeof meta !== "object" || typeof meta.domain !== "string" || !meta.domain.trim()) {
    return c.json({ ok: false, error: "not_found" }, 404);
  }

  await c.env.AUTH_KV.delete(blobKey);

  const dom = meta.domain.trim().toLowerCase();
  const idxKey = `shot:idx:v1:${dom}`;
  try {
    const existing = await c.env.AUTH_KV.get<KvShotIndexEntry[]>(idxKey, "json");
    if (Array.isArray(existing)) {
      const remaining = existing.filter((entry) => entry && typeof entry === "object" && entry.id !== id);
      if (remaining.length > 0) {
        await c.env.AUTH_KV.put(idxKey, JSON.stringify(remaining));
      } else {
        await c.env.AUTH_KV.delete(idxKey);
      }
    }
  } catch {
    // Index update best-effort after blob deletion
  }

  if (c.env.SHOTS_BUCKET && typeof meta.r2Key === "string" && isSafeShotObjectKey(meta.r2Key)) {
    try {
      await c.env.SHOTS_BUCKET.delete(meta.r2Key);
    } catch {
      // R2 deletion best-effort
    }
  }

  return c.json({ ok: true, id });
});
