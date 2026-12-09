import { Hono } from "hono";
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

export const shotsRoutes = new Hono<{ Bindings: Env }>();

export const SHOT_TOKEN_TTL_SEC = 900; // 15 minutes
export const COVERAGE_DISCLAIMER =
  "未登录公开页实拍：全站约 35%–42% 站点可展示公开价格页，其余站点因登录墙或人机盾仅显示入口页，快照作为 Pro 附加存档权益，仅供比较参考。";

const SHOT_OBJECT_KEY_RE = /^[a-z0-9._/-]+\.(webp|png|jpg|jpeg)$/;
const INTERNAL_ORIGIN = "https://internal.local";
const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export interface ShotTokenPayload {
  u: string;
  k: string;
  e: number;
}

export interface SiteShotItem {
  id: string;
  capturedAt: string;
  kind: "home" | "pricing" | "status" | "archive";
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  signedUrl: string | null;
  expiresInSec?: number;
  sizeBytes?: number | null;
  watermarkLabel: string;
}

export interface SiteShotsResponse {
  ok: true;
  domain: string;
  isSubscriber: boolean;
  r2Configured: boolean;
  coverageDisclaimer: string;
  totalAvailable: number;
  lockedCount: number;
  shots: SiteShotItem[];
}

interface InternalShotManifestEntry {
  kind?: string;
  file?: string;
  bytes?: number;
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

export function isSafeShotObjectKey(key: string): boolean {
  if (!key || typeof key !== "string" || key.length > 512) return false;
  if (key.startsWith("/") || key.includes("\\") || key.includes("..") || key.includes("//")) {
    return false;
  }
  return SHOT_OBJECT_KEY_RE.test(key);
}

function contentTypeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/webp";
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

function inferShotKind(
  rawKind: string | undefined,
  objectKey: string,
): SiteShotItem["kind"] {
  const k = (rawKind || "").trim().toLowerCase();
  if (k === "home" || k === "pricing" || k === "status" || k === "archive") {
    return k;
  }
  const lowerKey = objectKey.toLowerCase();
  if (lowerKey.includes("pricing") || lowerKey.includes("price") || lowerKey.includes("models")) {
    return "pricing";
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

export async function signShotToken(
  username: string,
  objectKey: string,
  env: Env,
  ttlSec = SHOT_TOKEN_TTL_SEC,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const payload: ShotTokenPayload = {
    u: username,
    k: objectKey,
    e: nowSec + ttlSec,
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

  let parsed: { u?: unknown; k?: unknown; e?: unknown };
  try {
    parsed = JSON.parse(textDec.decode(rawBytes)) as { u?: unknown; k?: unknown; e?: unknown };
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

  if (!isSafeShotObjectKey(parsed.k)) {
    return null;
  }

  return {
    u: parsed.u,
    k: parsed.k,
    e: parsed.e,
  };
}

async function loadInternalManifestForDomain(
  env: Env,
  domain: string,
): Promise<Array<{
  idSeed: string;
  r2Key: string | null;
  capturedAt: string;
  kind: SiteShotItem["kind"];
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  sizeBytes: number | null;
}>> {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") return [];
  try {
    const resp = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/shots-manifest.json`));
    if (!resp.ok) return [];
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return [];
    const doc = (await resp.json()) as InternalShotManifest | null;
    const entry = doc?.stations?.[domain.toLowerCase()];
    if (!entry || !Array.isArray(entry.shots)) return [];

    const out: Array<{
      idSeed: string;
      r2Key: string | null;
      capturedAt: string;
      kind: SiteShotItem["kind"];
      hasPricingContent: boolean;
      loginWallDetected: boolean;
      sizeBytes: number | null;
    }> = [];

    for (let i = 0; i < entry.shots.length; i++) {
      const sh = entry.shots[i];
      if (!sh || typeof sh !== "object") continue;
      const rel = typeof sh.file === "string" ? sh.file.trim().toLowerCase() : "";
      const candidateKey = rel.startsWith("shots/") ? rel : rel ? `shots/${rel}` : "";
      const validR2Key = candidateKey && isSafeShotObjectKey(candidateKey) ? candidateKey : null;
      const capturedAt =
        parseIsoDate(sh.capturedAt) ||
        parseIsoDate(sh.captured_at) ||
        parseIsoDate(entry.captured_at) ||
        new Date().toISOString();
      const loginWallDetected = Boolean(sh.loginWallDetected ?? sh.login_wall ?? false);
      const kind = inferShotKind(sh.kind, candidateKey || `${domain}.webp`);
      const explicitPricing = parseBoolFlag(sh.hasPricingContent ?? sh.has_pricing_content);
      const hasPricingContent =
        explicitPricing !== null ? explicitPricing : !loginWallDetected && kind === "pricing";

      out.push({
        idSeed: validR2Key || `manifest:${domain}:${i}:${capturedAt}`,
        r2Key: null,
        capturedAt,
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

  interface DiscoveredShot {
    idSeed: string;
    r2Key: string | null;
    capturedAt: string;
    uploadedTs: number;
    capturedTs: number;
    kind: SiteShotItem["kind"];
    hasPricingContent: boolean;
    loginWallDetected: boolean;
    sizeBytes: number | null;
  }

  const discovered: DiscoveredShot[] = [];

  if (bucket) {
    const r2ByKey = new Map<string, R2Object>();
    try {
      const listed = await bucket.list({ prefix: `shots/${dom}/`, limit: 20 });
      for (const obj of listed.objects ?? []) {
        if (obj?.key && isSafeShotObjectKey(obj.key)) {
          r2ByKey.set(obj.key, obj);
        }
      }
    } catch {
      // R2 list failure degrades gracefully instead of 500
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
          : !loginWallDetected && (kind === "pricing" || kind === "archive");

      discovered.push({
        idSeed: obj.key,
        r2Key: obj.key,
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

  if (discovered.length === 0) {
    const manifestItems = await loadInternalManifestForDomain(c.env, dom);
    for (const item of manifestItems) {
      const ts = Date.parse(item.capturedAt) || 0;
      discovered.push({
        ...item,
        uploadedTs: ts,
        capturedTs: ts,
      });
    }
  }

  discovered.sort(
    (a, b) =>
      b.uploadedTs - a.uploadedTs ||
      b.capturedTs - a.capturedTs ||
      b.idSeed.localeCompare(a.idSeed),
  );

  const isSubscriber = shieldCtx.isSubscriber;
  const shots: SiteShotItem[] = await Promise.all(
    discovered.map(async (item) => {
      const id = await sha256ShortId(item.idSeed);
      let signedUrl: string | null = null;
      let expiresInSec: number | undefined;
      if (isSubscriber && item.r2Key) {
        const sigToken = await signShotToken(username, item.r2Key, c.env, SHOT_TOKEN_TTL_SEC);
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
      };
    }),
  );

  const totalAvailable = shots.length;
  const lockedCount = isSubscriber ? 0 : totalAvailable;

  const body: SiteShotsResponse = {
    ok: true,
    domain: maskDomain(dom),
    isSubscriber,
    r2Configured,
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

  const headers = new Headers();
  headers.set("Content-Type", contentTypeFromKey(parsed.k));
  headers.set("Cache-Control", "private, max-age=300");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Disposition", "inline");

  return new Response(obj.body, {
    status: 200,
    headers,
  });
});
