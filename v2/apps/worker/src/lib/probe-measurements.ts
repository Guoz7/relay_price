import { type Env, timingSafeEqual } from "../env.js";
import { getShieldSecret } from "./shield.js";

export type ProbeSource = "merchant_sponsored" | "community_byok" | "self_paid_blind";
export type ProbeScopeKind = "quick_probe" | "deep_probe" | "sponsored_test" | "blind_verify";
export type DisposableScopeKind = "quick_probe" | "deep_probe";
export type ProbeProtocol = "openai" | "anthropic" | "gemini" | "other";

export const PROBE_RECEIPT_TTL_SEC = 15 * 60; // 15 minutes
export const COMMUNITY_OBSERVATION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const CONSENSUS_WINDOW_MS = 2 * 60 * 60 * 1000; // 2-hour windows
export const CONSENSUS_MIN_USERS = 3;
export const CONSENSUS_MIN_CLUSTERS = 3;
export const CONSENSUS_MIN_WINDOWS = 2;

const RECEIPT_DOMAIN_SEP = "rp_probe_receipt_v1|";
const MAX_RECEIPT_TOKEN_CHARS = 4096;
const VALID_PROTOCOLS = new Set<ProbeProtocol>(["openai", "anthropic", "gemini", "other"]);
const VALID_DISPOSABLE_SCOPES = new Set<DisposableScopeKind>(["quick_probe", "deep_probe"]);
const ALLOWED_FAILURE_CODES = new Set<string>([
  "",
  "timeout",
  "network_error",
  "upstream_redirect_blocked",
  "upstream_http_error",
  "empty_reply",
  "check_failed",
  "check_warn",
]);

const LEAKED_SECRET_RE = /\bsk-[A-Za-z0-9_-]{12,}\b|Bearer\s+\S+/i;

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export interface DisposableProbeReceiptInput {
  v?: 1;
  eventId?: string;
  probeRunId?: string;
  scopeKind: DisposableScopeKind;
  username: string;
  domain: string;
  groupName?: string | null;
  rawModel: string;
  protocol: ProbeProtocol;
  ok: boolean;
  httpStatus?: number | null;
  elapsedMs?: number | null;
  ttftMs?: number | null;
  toolOk?: boolean | null;
  cacheHit?: boolean | null;
  failureCode?: string | null;
  observedAt?: string;
  exp?: number;
}

/**
 * Sanitized signed receipt payload.
 * Strictly ZERO API key, ZERO key hash, ZERO prompt, ZERO reply text, ZERO full URL.
 */
export interface DisposableProbeReceiptPayload {
  v: 1;
  eventId: string;
  probeRunId: string;
  scopeKind: DisposableScopeKind;
  username: string;
  domain: string;
  groupName: string;
  rawModel: string;
  protocol: ProbeProtocol;
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number | null;
  ttftMs: number | null;
  toolOk: boolean | null;
  cacheHit: boolean | null;
  failureCode: string;
  observedAt: string;
  exp: number;
}

export interface DisposableContributionPreview {
  scopeKind: DisposableScopeKind;
  domain: string;
  groupName: string;
  rawModel: string;
  protocol: ProbeProtocol;
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number | null;
  ttftMs: number | null;
  toolOk: boolean | null;
  cacheHit: boolean | null;
  failureCode: string;
  observedAt: string;
  expiresAt: string;
}

export type VerifyReceiptResult =
  | { ok: true; payload: DisposableProbeReceiptPayload }
  | { ok: false; code: "receipt_invalid" | "receipt_expired" | "receipt_user_mismatch" };

export type RecordContributionResult =
  | {
      ok: true;
      status: 200 | 201;
      created: boolean;
      duplicate: boolean;
      measurementId: string;
      source: "community_byok";
      expiresAt: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 500;
      error: string;
      message: string;
    };

export type RevokeContributionResult =
  | {
      ok: true;
      status: 200;
      alreadyRevoked: boolean;
      revocationId: string;
      measurementId: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404;
      error: string;
      message: string;
    };

export interface MerchantSponsoredObservationItem {
  measurementId: string;
  scopeKind: ProbeScopeKind;
  groupName: string;
  rawModel: string;
  protocol: ProbeProtocol;
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number | null;
  ttftMs: number | null;
  toolOk: boolean | null;
  cacheHit: boolean | null;
  failureCode: string;
  observedAt: string;
  expiresAt: string;
}

export type CommunityBucketVerdict = "passed" | "failed" | "conflicting" | "insufficient";

export interface CommunityObservationBucket {
  rawModel: string;
  protocol: ProbeProtocol;
  groupName: string;
  total: number;
  passed: number;
  failed: number;
  distinctUsers: number;
  distinctClusters: number;
  distinctWindows: number;
  consensusReady: boolean;
  verdict: CommunityBucketVerdict;
  verdictLabel: string;
  medianElapsedMs: number | null;
  medianTtftMs: number | null;
  latestAt: string;
}

export interface DomainProbeObservations {
  domain: string;
  asOf: string;
  merchantSponsored: {
    source: "merchant_sponsored";
    label: "站长送测";
    excludedFromRanking: true;
    total: number;
    passed: number;
    failed: number;
    latestAt: string | null;
    items: MerchantSponsoredObservationItem[];
  };
  communityByok: {
    source: "community_byok";
    label: "社区观察";
    excludedFromRanking: true;
    consensusThreshold: {
      minDistinctUsers: number;
      minDistinctClusters: number;
      minDistinctWindows: number;
      windowHours: number;
    };
    total: number;
    passed: number;
    failed: number;
    latestAt: string | null;
    buckets: CommunityObservationBucket[];
  };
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

async function sha256Hex(input: string, hexChars = 32): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEnc.encode(input));
  const bytes = new Uint8Array(digest);
  let out = "";
  const byteCount = Math.min(bytes.length, Math.ceil(hexChars / 2));
  for (let i = 0; i < byteCount; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out.slice(0, hexChars);
}

async function signReceiptHmac(secret: string, payloadB64: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEnc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, textEnc.encode(`${RECEIPT_DOMAIN_SEP}${payloadB64}`));
  return base64UrlEncode(new Uint8Array(sigBuf));
}

export function normalizeProbeDomain(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  let host = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      host = new URL(trimmed).hostname;
    } catch {
      return "";
    }
  } else {
    host = trimmed.split("/")[0]?.split("?")[0]?.split("#")[0]?.split(":")[0] ?? "";
  }
  const clean = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!clean || clean.length > 253 || !clean.includes(".") || /[\s/\\?#*@\u0000-\u001f]/.test(clean)) {
    return "";
  }
  return clean;
}

/**
 * Normalizes a group name for probe measurements.
 * Strictly keeps unknown groups as `'unknown'` — NEVER default-fills to `'default'`.
 */
export function normalizeProbeGroupName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "unknown";
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  if (!cleaned || LEAKED_SECRET_RE.test(cleaned)) return "unknown";
  return cleaned;
}

export function sanitizeProbeModel(raw: string): string {
  const cleaned = (raw || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  if (!cleaned || LEAKED_SECRET_RE.test(cleaned)) return "unknown-model";
  return cleaned;
}

export function sanitizeFailureCode(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const code = raw.trim().toLowerCase();
  return ALLOWED_FAILURE_CODES.has(code) ? code : "upstream_http_error";
}

function normalizeIntOrNull(val: unknown, min = 0, max = 300_000): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  const rounded = Math.round(val);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

function normalizeBoolOrNull(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  return null;
}

function normalizeIsoTimestamp(raw: string | undefined, fallbackMs = Date.now()): string {
  if (typeof raw === "string") {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) {
      return new Date(ms).toISOString();
    }
  }
  return new Date(fallbackMs).toISOString();
}

export function buildSanitizedReceiptPayload(
  input: DisposableProbeReceiptInput,
  nowMs = Date.now(),
): DisposableProbeReceiptPayload {
  const domain = normalizeProbeDomain(input.domain);
  if (!domain) {
    throw new Error("invalid_probe_domain");
  }
  const username = (input.username || "").trim().toLowerCase();
  if (!username || username.length > 128) {
    throw new Error("invalid_probe_username");
  }
  const scopeKind: DisposableScopeKind = VALID_DISPOSABLE_SCOPES.has(input.scopeKind)
    ? input.scopeKind
    : "quick_probe";
  const protocol: ProbeProtocol = VALID_PROTOCOLS.has(input.protocol) ? input.protocol : "other";
  const observedAt = normalizeIsoTimestamp(input.observedAt, nowMs);
  const nowSec = Math.floor(nowMs / 1000);
  const exp =
    typeof input.exp === "number" && Number.isInteger(input.exp) && input.exp > 0
      ? input.exp
      : nowSec + PROBE_RECEIPT_TTL_SEC;

  const eventId =
    typeof input.eventId === "string" && /^[A-Za-z0-9_-]{8,96}$/.test(input.eventId.trim())
      ? input.eventId.trim()
      : `pe_${crypto.randomUUID().replace(/-/g, "")}`;
  const probeRunId =
    typeof input.probeRunId === "string" && /^[A-Za-z0-9_-]{8,96}$/.test(input.probeRunId.trim())
      ? input.probeRunId.trim()
      : `pr_${crypto.randomUUID().replace(/-/g, "")}`;

  // Explicitly construct with ONLY allowed sanitized fields (zero key, zero reply, zero prompt, zero URL).
  return {
    v: 1,
    eventId,
    probeRunId,
    scopeKind,
    username,
    domain,
    groupName: normalizeProbeGroupName(input.groupName),
    rawModel: sanitizeProbeModel(input.rawModel),
    protocol,
    ok: Boolean(input.ok),
    httpStatus: normalizeIntOrNull(input.httpStatus, 0, 599),
    elapsedMs: normalizeIntOrNull(input.elapsedMs, 0, 300_000),
    ttftMs: normalizeIntOrNull(input.ttftMs, 0, 300_000),
    toolOk: normalizeBoolOrNull(input.toolOk),
    cacheHit: normalizeBoolOrNull(input.cacheHit),
    failureCode: sanitizeFailureCode(input.failureCode),
    observedAt,
    exp,
  };
}

export function buildContributionPreview(payload: DisposableProbeReceiptPayload): DisposableContributionPreview {
  return {
    scopeKind: payload.scopeKind,
    domain: payload.domain,
    groupName: payload.groupName,
    rawModel: payload.rawModel,
    protocol: payload.protocol,
    ok: payload.ok,
    httpStatus: payload.httpStatus,
    elapsedMs: payload.elapsedMs,
    ttftMs: payload.ttftMs,
    toolOk: payload.toolOk,
    cacheHit: payload.cacheHit,
    failureCode: payload.failureCode,
    observedAt: payload.observedAt,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

/**
 * Signs a short-lived (15 min TTL) HMAC-SHA256 receipt containing ONLY sanitized probe metrics.
 * Contains ZERO API key, ZERO key hash, ZERO prompt, ZERO reply text, ZERO full URL.
 */
export async function signDisposableProbeReceipt(
  env: Env,
  payloadInput: DisposableProbeReceiptInput,
  nowMs = Date.now(),
): Promise<string> {
  const sanitized = buildSanitizedReceiptPayload(payloadInput, nowMs);
  const payloadB64 = base64UrlEncode(textEnc.encode(JSON.stringify(sanitized)));
  const sigB64 = await signReceiptHmac(getShieldSecret(env), payloadB64);
  return `${payloadB64}.${sigB64}`;
}

/**
 * Constant-time HMAC-SHA256 verification + expiry check + strict username binding.
 */
export async function verifyDisposableProbeReceipt(
  env: Env,
  token: string,
  expectedUsername: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<VerifyReceiptResult> {
  if (typeof token !== "string") return { ok: false, code: "receipt_invalid" };
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > MAX_RECEIPT_TOKEN_CHARS) {
    return { ok: false, code: "receipt_invalid" };
  }
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1 || trimmed.indexOf(".", dotIdx + 1) !== -1) {
    return { ok: false, code: "receipt_invalid" };
  }

  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]{32,64}$/.test(sigB64)) {
    return { ok: false, code: "receipt_invalid" };
  }

  const expectedSig = await signReceiptHmac(getShieldSecret(env), payloadB64);
  if (!(await timingSafeEqual(sigB64, expectedSig))) {
    return { ok: false, code: "receipt_invalid" };
  }

  const rawBytes = base64UrlDecode(payloadB64);
  if (!rawBytes) return { ok: false, code: "receipt_invalid" };

  let parsed: Record<string, unknown>;
  try {
    const json: unknown = JSON.parse(textDec.decode(rawBytes));
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { ok: false, code: "receipt_invalid" };
    }
    parsed = json as Record<string, unknown>;
  } catch {
    return { ok: false, code: "receipt_invalid" };
  }

  if (parsed.v !== 1) return { ok: false, code: "receipt_invalid" };
  if (
    typeof parsed.eventId !== "string" ||
    !/^[A-Za-z0-9_-]{8,96}$/.test(parsed.eventId) ||
    typeof parsed.probeRunId !== "string" ||
    !/^[A-Za-z0-9_-]{8,96}$/.test(parsed.probeRunId) ||
    typeof parsed.scopeKind !== "string" ||
    !VALID_DISPOSABLE_SCOPES.has(parsed.scopeKind as DisposableScopeKind) ||
    typeof parsed.username !== "string" ||
    typeof parsed.domain !== "string" ||
    typeof parsed.groupName !== "string" ||
    typeof parsed.rawModel !== "string" ||
    typeof parsed.protocol !== "string" ||
    !VALID_PROTOCOLS.has(parsed.protocol as ProbeProtocol) ||
    typeof parsed.ok !== "boolean" ||
    typeof parsed.failureCode !== "string" ||
    typeof parsed.observedAt !== "string" ||
    typeof parsed.exp !== "number" ||
    !Number.isInteger(parsed.exp)
  ) {
    return { ok: false, code: "receipt_invalid" };
  }

  const normDomain = normalizeProbeDomain(parsed.domain);
  const obsMs = Date.parse(parsed.observedAt);
  if (!normDomain || !Number.isFinite(obsMs)) {
    return { ok: false, code: "receipt_invalid" };
  }

  if (parsed.exp <= nowSec) {
    return { ok: false, code: "receipt_expired" };
  }

  const expectedCleanUser = (expectedUsername || "").trim().toLowerCase();
  const receiptCleanUser = parsed.username.trim().toLowerCase();
  if (!expectedCleanUser || !receiptCleanUser || !(await timingSafeEqual(receiptCleanUser, expectedCleanUser))) {
    return { ok: false, code: "receipt_user_mismatch" };
  }

  return {
    ok: true,
    payload: {
      v: 1,
      eventId: parsed.eventId,
      probeRunId: parsed.probeRunId,
      scopeKind: parsed.scopeKind as DisposableScopeKind,
      username: receiptCleanUser,
      domain: normDomain,
      groupName: normalizeProbeGroupName(parsed.groupName),
      rawModel: sanitizeProbeModel(parsed.rawModel),
      protocol: parsed.protocol as ProbeProtocol,
      ok: parsed.ok,
      httpStatus: normalizeIntOrNull(parsed.httpStatus, 0, 599),
      elapsedMs: normalizeIntOrNull(parsed.elapsedMs, 0, 300_000),
      ttftMs: normalizeIntOrNull(parsed.ttftMs, 0, 300_000),
      toolOk: normalizeBoolOrNull(parsed.toolOk),
      cacheHit: normalizeBoolOrNull(parsed.cacheHit),
      failureCode: sanitizeFailureCode(parsed.failureCode),
      observedAt: new Date(obsMs).toISOString(),
      exp: parsed.exp,
    },
  };
}

export async function hashProbeSubmitter(env: Env, username: string): Promise<string> {
  const clean = (username || "").trim().toLowerCase();
  if (!clean) return "";
  return sha256Hex(`${getShieldSecret(env)}|probe_submitter_v1|${clean}`, 32);
}

export async function hashProbeCluster(env: Env, ipHash: string | null | undefined): Promise<string> {
  const clean = (ipHash || "").trim();
  if (!clean) return "";
  return sha256Hex(`${getShieldSecret(env)}|probe_cluster_v1|${clean}`, 32);
}

async function computeSpecHash(payload: DisposableProbeReceiptPayload): Promise<string> {
  const specInput = `v1|${payload.scopeKind}|${payload.protocol}|${payload.rawModel}|${payload.groupName}`;
  return sha256Hex(specInput, 16);
}

/**
 * Records an explicitly opted-in community BYOK observation from a verified signed receipt.
 * - Unconditionally assigns `source = 'community_byok'` on the server.
 * - Idempotent on `source_event_id` (`INSERT OR IGNORE`).
 * - NEVER writes to `rate:overrides:v1`, `stations`, or rankings.
 */
export async function recordCommunityByokContribution(
  env: Env,
  params: {
    receiptToken: string;
    username: string;
    consentVersion?: string;
    ipHash?: string;
    nowSec?: number;
  },
): Promise<RecordContributionResult> {
  const cleanUser = (params.username || "").trim().toLowerCase();
  if (!cleanUser) {
    return { ok: false, status: 401, error: "auth_required", message: "请先登录账号后再贡献指标" };
  }

  const verified = await verifyDisposableProbeReceipt(env, params.receiptToken, cleanUser, params.nowSec);
  if (!verified.ok) {
    if (verified.code === "receipt_user_mismatch") {
      return { ok: false, status: 403, error: "receipt_user_mismatch", message: "测试回执与当前登录账号不匹配" };
    }
    if (verified.code === "receipt_expired") {
      return {
        ok: false,
        status: 400,
        error: "receipt_expired",
        message: "本次测试回执已过期（超过 15 分钟），请重新测试后再贡献",
      };
    }
    return { ok: false, status: 400, error: "receipt_invalid", message: "测试回执无效或已被篡改" };
  }

  const p = verified.payload;
  const cleanConsent =
    typeof params.consentVersion === "string" && params.consentVersion.trim()
      ? params.consentVersion.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40)
      : "community_byok_v1";

  const [submitterHash, clusterHash, specHash] = await Promise.all([
    hashProbeSubmitter(env, cleanUser),
    hashProbeCluster(env, params.ipHash),
    computeSpecHash(p),
  ]);

  const observedMs = Date.parse(p.observedAt);
  const expiresAt = new Date(observedMs + COMMUNITY_OBSERVATION_TTL_MS).toISOString();
  const createdAt = new Date().toISOString();
  const measurementId = `pm_${crypto.randomUUID().replace(/-/g, "")}`;

  // Server unconditionally assigns source = 'community_byok' (never client-controlled).
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO probe_measurements (
       measurement_id,
       source_event_id,
       probe_run_id,
       source,
       scope_kind,
       domain,
       group_name,
       raw_model,
       canonical_model,
       protocol,
       spec_hash,
       billing_unit,
       ok,
       http_status,
       elapsed_ms,
       ttft_ms,
       tool_ok,
       cache_hit,
       failure_code,
       consent_version,
       submitter_hash,
       cluster_hash,
       observed_at,
       expires_at,
       parser_version,
       evidence_ref,
       created_at
     ) VALUES (
       ?, ?, ?, 'community_byok', ?, ?, ?, ?, '', ?, ?, 'unknown',
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'v1', '', ?
     )`,
  )
    .bind(
      measurementId,
      p.eventId,
      p.probeRunId,
      p.scopeKind,
      p.domain,
      p.groupName,
      p.rawModel,
      p.protocol,
      specHash,
      p.ok ? 1 : 0,
      p.httpStatus,
      p.elapsedMs,
      p.ttftMs,
      p.toolOk === null ? null : p.toolOk ? 1 : 0,
      p.cacheHit === null ? null : p.cacheHit ? 1 : 0,
      p.failureCode,
      cleanConsent,
      submitterHash,
      clusterHash,
      p.observedAt,
      expiresAt,
      createdAt,
    )
    .run();

  const changes = Number(res.meta?.changes ?? 0);
  if (changes >= 1) {
    return {
      ok: true,
      status: 201,
      created: true,
      duplicate: false,
      measurementId,
      source: "community_byok",
      expiresAt,
    };
  }

  const existing = await env.DB.prepare(
    `SELECT measurement_id, expires_at
     FROM probe_measurements
     WHERE source_event_id = ?
     LIMIT 1`,
  )
    .bind(p.eventId)
    .first<{ measurement_id: string; expires_at: string }>();

  return {
    ok: true,
    status: 200,
    created: false,
    duplicate: true,
    measurementId: existing?.measurement_id ?? measurementId,
    source: "community_byok",
    expiresAt: existing?.expires_at ?? expiresAt,
  };
}

/**
 * Revokes an authenticated user's own `community_byok` observation by appending a revocation event.
 */
export async function revokeCommunityContribution(
  env: Env,
  params: { measurementId: string; username: string; reason?: string },
): Promise<RevokeContributionResult> {
  const cleanUser = (params.username || "").trim().toLowerCase();
  if (!cleanUser) {
    return { ok: false, status: 401, error: "auth_required", message: "请先登录账号后再撤回贡献" };
  }
  const cleanId = (params.measurementId || "").trim();
  if (!cleanId || cleanId.length > 96 || !/^[A-Za-z0-9_-]+$/.test(cleanId)) {
    return { ok: false, status: 400, error: "invalid_measurement_id", message: "贡献记录编号格式无效" };
  }

  const row = await env.DB.prepare(
    `SELECT measurement_id, source, submitter_hash
     FROM probe_measurements
     WHERE measurement_id = ?
     LIMIT 1`,
  )
    .bind(cleanId)
    .first<{ measurement_id: string; source: string; submitter_hash: string }>();

  if (!row) {
    return { ok: false, status: 404, error: "measurement_not_found", message: "未找到该条贡献记录" };
  }
  if (row.source !== "community_byok") {
    return { ok: false, status: 403, error: "revoke_forbidden", message: "仅支持撤回个人社区贡献记录" };
  }

  const actorHash = await hashProbeSubmitter(env, cleanUser);
  if (!row.submitter_hash || !(await timingSafeEqual(row.submitter_hash, actorHash))) {
    return { ok: false, status: 403, error: "not_owner", message: "只能撤回本人提交的贡献记录" };
  }

  const existingRev = await env.DB.prepare(
    `SELECT revocation_id
     FROM probe_measurement_revocations
     WHERE measurement_id = ?
     LIMIT 1`,
  )
    .bind(cleanId)
    .first<{ revocation_id: string }>();

  if (existingRev) {
    return {
      ok: true,
      status: 200,
      alreadyRevoked: true,
      revocationId: existingRev.revocation_id,
      measurementId: cleanId,
    };
  }

  const revocationId = `rev_${crypto.randomUUID().replace(/-/g, "")}`;
  const cleanReason =
    typeof params.reason === "string" && params.reason.trim()
      ? params.reason.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64)
      : "user_withdrawn";
  const createdAt = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO probe_measurement_revocations (
       revocation_id,
       measurement_id,
       reason,
       actor_hash,
       created_at
     ) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(revocationId, cleanId, cleanReason, actorHash, createdAt)
    .run();

  return {
    ok: true,
    status: 200,
    alreadyRevoked: false,
    revocationId,
    measurementId: cleanId,
  };
}

interface ProbeMeasurementDbRow {
  measurement_id: string;
  source: ProbeSource;
  scope_kind: ProbeScopeKind;
  domain: string;
  group_name: string;
  raw_model: string;
  canonical_model: string;
  protocol: ProbeProtocol;
  ok: number;
  http_status: number | null;
  elapsed_ms: number | null;
  ttft_ms: number | null;
  tool_ok: number | null;
  cache_hit: number | null;
  failure_code: string;
  submitter_hash: string;
  cluster_hash: string;
  observed_at: string;
  expires_at: string;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/**
 * Returns non-revoked, non-expired `probe_measurements` for a domain strictly separated by source:
 * - `merchantSponsored`: isolated merchant-sponsored test summary (NEVER mixed into rankings/uptime)
 * - `communityByok`: bucketed by `(raw_model, protocol, group_name)` with strict 3-user / 3-cluster / 2-window gate
 */
export async function getDomainProbeObservations(
  env: Env,
  rawDomain: string,
  asOfIso = new Date().toISOString(),
): Promise<DomainProbeObservations> {
  const domain = normalizeProbeDomain(rawDomain) || rawDomain.trim().toLowerCase();

  let rows: ProbeMeasurementDbRow[] = [];
  try {
    const queryRes = await env.DB.prepare(
      `SELECT
         pm.measurement_id,
         pm.source,
         pm.scope_kind,
         pm.domain,
         pm.group_name,
         pm.raw_model,
         pm.canonical_model,
         pm.protocol,
         pm.ok,
         pm.http_status,
         pm.elapsed_ms,
         pm.ttft_ms,
         pm.tool_ok,
         pm.cache_hit,
         pm.failure_code,
         pm.submitter_hash,
         pm.cluster_hash,
         pm.observed_at,
         pm.expires_at
       FROM probe_measurements pm
       LEFT JOIN probe_measurement_revocations rev
         ON rev.measurement_id = pm.measurement_id
       WHERE pm.domain = ?
         AND rev.revocation_id IS NULL
         AND pm.expires_at > ?
         AND pm.source IN ('merchant_sponsored', 'community_byok')
       ORDER BY pm.observed_at DESC
       LIMIT 500`,
    )
      .bind(domain, asOfIso)
      .all<ProbeMeasurementDbRow>();
    rows = queryRes.results ?? [];
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "");
    if (!msg.includes("no such table")) {
      throw err;
    }
    rows = [];
  }

  const sponsoredItems: MerchantSponsoredObservationItem[] = [];
  let sponsoredPassed = 0;
  let sponsoredFailed = 0;
  let sponsoredLatestAt: string | null = null;

  const communityMap = new Map<
    string,
    {
      rawModel: string;
      protocol: ProbeProtocol;
      groupName: string;
      passed: number;
      failed: number;
      userLatestRow: Map<string, ProbeMeasurementDbRow>;
      clusters: Set<string>;
      elapsedVals: number[];
      ttftVals: number[];
      latestAt: string;
    }
  >();
  let communityTotal = 0;
  let communityPassed = 0;
  let communityFailed = 0;
  let communityLatestAt: string | null = null;

  for (const row of rows) {
    const isOk = Number(row.ok) === 1;
    const groupName = normalizeProbeGroupName(row.group_name);
    const protocol: ProbeProtocol = VALID_PROTOCOLS.has(row.protocol) ? row.protocol : "other";

    if (row.source === "merchant_sponsored") {
      if (isOk) sponsoredPassed += 1;
      else sponsoredFailed += 1;
      if (!sponsoredLatestAt || row.observed_at > sponsoredLatestAt) {
        sponsoredLatestAt = row.observed_at;
      }
      sponsoredItems.push({
        measurementId: row.measurement_id,
        scopeKind: row.scope_kind,
        groupName,
        rawModel: row.raw_model,
        protocol,
        ok: isOk,
        httpStatus: row.http_status ?? null,
        elapsedMs: row.elapsed_ms ?? null,
        ttftMs: row.ttft_ms ?? null,
        toolOk: row.tool_ok === null || row.tool_ok === undefined ? null : Number(row.tool_ok) === 1,
        cacheHit: row.cache_hit === null || row.cache_hit === undefined ? null : Number(row.cache_hit) === 1,
        failureCode: row.failure_code || "",
        observedAt: row.observed_at,
        expiresAt: row.expires_at,
      });
      continue;
    }

    if (row.source === "community_byok") {
      communityTotal += 1;
      if (isOk) communityPassed += 1;
      else communityFailed += 1;
      if (!communityLatestAt || row.observed_at > communityLatestAt) {
        communityLatestAt = row.observed_at;
      }

      const bucketKey = `${row.raw_model}\0${protocol}\0${groupName}`;
      let bucket = communityMap.get(bucketKey);
      if (!bucket) {
        bucket = {
          rawModel: row.raw_model,
          protocol,
          groupName,
          passed: 0,
          failed: 0,
          userLatestRow: new Map(),
          clusters: new Set(),
          elapsedVals: [],
          ttftVals: [],
          latestAt: row.observed_at,
        };
        communityMap.set(bucketKey, bucket);
      }

      if (isOk) bucket.passed += 1;
      else bucket.failed += 1;
      if (row.observed_at > bucket.latestAt) bucket.latestAt = row.observed_at;

      if (typeof row.elapsed_ms === "number" && Number.isFinite(row.elapsed_ms) && row.elapsed_ms >= 0) {
        bucket.elapsedVals.push(row.elapsed_ms);
      }
      if (typeof row.ttft_ms === "number" && Number.isFinite(row.ttft_ms) && row.ttft_ms >= 0) {
        bucket.ttftVals.push(row.ttft_ms);
      }

      const userKey = (row.submitter_hash || "").trim();
      if (userKey) {
        const prev = bucket.userLatestRow.get(userKey);
        if (!prev || row.observed_at > prev.observed_at) {
          bucket.userLatestRow.set(userKey, row);
        }
      }
      const clusterKey = (row.cluster_hash || "").trim();
      if (clusterKey) {
        bucket.clusters.add(clusterKey);
      }
    }
  }

  const buckets: CommunityObservationBucket[] = [];
  for (const b of communityMap.values()) {
    const distinctUsers = b.userLatestRow.size;
    // Count distinct 2-hour windows from per-user representative observations so one actor
    // re-submitting across windows cannot manufacture window diversity by themselves.
    const windowSet = new Set<number>();
    const clusterSet = new Set<string>();
    for (const rep of b.userLatestRow.values()) {
      const obsMs = Date.parse(rep.observed_at);
      if (Number.isFinite(obsMs)) {
        windowSet.add(Math.floor(obsMs / CONSENSUS_WINDOW_MS));
      }
      const ch = (rep.cluster_hash || "").trim();
      if (ch) clusterSet.add(ch);
    }

    const distinctClusters = clusterSet.size;
    const distinctWindows = windowSet.size;
    const consensusReady =
      distinctUsers >= CONSENSUS_MIN_USERS &&
      distinctClusters >= CONSENSUS_MIN_CLUSTERS &&
      distinctWindows >= CONSENSUS_MIN_WINDOWS;

    let verdict: CommunityBucketVerdict;
    let verdictLabel: string;
    if (b.passed > 0 && b.failed > 0) {
      verdict = "conflicting";
      verdictLabel = "结果有分歧";
    } else if (!consensusReady) {
      verdict = "insufficient";
      verdictLabel = "样本不足";
    } else if (b.passed > 0) {
      verdict = "passed";
      verdictLabel = "社区观察通过";
    } else {
      verdict = "failed";
      verdictLabel = "社区观察异常";
    }

    buckets.push({
      rawModel: b.rawModel,
      protocol: b.protocol,
      groupName: b.groupName,
      total: b.passed + b.failed,
      passed: b.passed,
      failed: b.failed,
      distinctUsers,
      distinctClusters,
      distinctWindows,
      consensusReady,
      verdict,
      verdictLabel,
      medianElapsedMs: computeMedian(b.elapsedVals),
      medianTtftMs: computeMedian(b.ttftVals),
      latestAt: b.latestAt,
    });
  }

  buckets.sort((a, b) => b.latestAt.localeCompare(a.latestAt));

  return {
    domain,
    asOf: asOfIso,
    merchantSponsored: {
      source: "merchant_sponsored",
      label: "站长送测",
      excludedFromRanking: true,
      total: sponsoredItems.length,
      passed: sponsoredPassed,
      failed: sponsoredFailed,
      latestAt: sponsoredLatestAt,
      items: sponsoredItems,
    },
    communityByok: {
      source: "community_byok",
      label: "社区观察",
      excludedFromRanking: true,
      consensusThreshold: {
        minDistinctUsers: CONSENSUS_MIN_USERS,
        minDistinctClusters: CONSENSUS_MIN_CLUSTERS,
        minDistinctWindows: CONSENSUS_MIN_WINDOWS,
        windowHours: CONSENSUS_WINDOW_MS / 3_600_000,
      },
      total: communityTotal,
      passed: communityPassed,
      failed: communityFailed,
      latestAt: communityLatestAt,
      buckets,
    },
  };
}
