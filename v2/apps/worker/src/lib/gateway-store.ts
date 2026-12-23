import type { Env } from "../env.js";
import { isSafePublicHttpsOrigin } from "./direct-providers.js";

export const MICRO_PER_CNY = 1_000_000;
export const MIN_HOLD_MICRO = 1_000; // ¥0.001 minimum entry hold
export const MAX_ACTIVE_KEYS_PER_USER = 20;
export const MIN_KEY_QUOTA_MICRO = 10_000; // ¥0.01
export const MAX_KEY_QUOTA_MICRO = 1_000_000_000_000; // ¥1,000,000
export const MAX_TOKEN_NAME_BYTES = 50;
export const CHANNEL_COOLDOWN_FAILURES = 3;
export const CHANNEL_COOLDOWN_MS = 60_000;

export type WalletStatus = "active" | "frozen";
export type ApiKeyStatus = "active" | "disabled" | "revoked";
export type RedemptionCodeStatus = "active" | "redeemed" | "revoked";
export type LedgerKind =
  | "redeem"
  | "online_pay"
  | "admin_credit"
  | "admin_debit"
  | "usage_hold"
  | "usage_settle"
  | "usage_refund";
export type ModelFamily = "DeepSeek" | "Claude" | "GPT" | "Gemini" | "Other";
export type ModelProtocol = "chat" | "responses" | "messages";
export type UpstreamProtocol = "openai" | "anthropic" | "both";
export type UpstreamChannelStatus = "active" | "paused" | "degraded";

const VALID_FAMILIES = new Set<ModelFamily>(["DeepSeek", "Claude", "GPT", "Gemini", "Other"]);
const VALID_MODEL_PROTOCOLS = new Set<ModelProtocol>(["chat", "responses", "messages"]);
const VALID_UPSTREAM_PROTOCOLS = new Set<UpstreamProtocol>(["openai", "anthropic", "both"]);
const VALID_CHANNEL_STATUSES = new Set<UpstreamChannelStatus>(["active", "paused", "degraded"]);
const VALID_KEY_MUTATION_STATUSES = new Set<"active" | "disabled">(["active", "disabled"]);
const VALID_CODE_STATUSES = new Set<RedemptionCodeStatus>(["active", "redeemed", "revoked"]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,79}$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{1,63}$/;
const ALLOWED_ENV_KEY_RE = /^(?:AGENTIED_SANDBOX_KEY|ODYS_SANDBOX_KEY|UPSTREAM_KEY_[A-Z0-9_]{1,48})$/;
const HEX_RE = /^[0-9a-f]+$/i;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

export class GatewayStoreError extends Error {
  readonly code: string;
  readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 503;

  constructor(
    code: string,
    message: string,
    status: 400 | 401 | 402 | 403 | 404 | 409 | 503 = 400,
  ) {
    super(message);
    this.name = "GatewayStoreError";
    this.code = code;
    this.status = status;
  }
}

export interface ApiWallet {
  username: string;
  balanceMicro: number;
  balanceCny: number;
  usedMicro: number;
  usedCny: number;
  totalRechargedMicro: number;
  totalRechargedCny: number;
  requestCount: number;
  status: WalletStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeySummary {
  id: number;
  username: string;
  name: string;
  keyPrefix: string;
  status: ApiKeyStatus;
  unlimitedQuota: boolean;
  quotaLimitMicro: number;
  quotaLimitCny: number;
  usedMicro: number;
  usedCny: number;
  allowedModels: string[] | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiModel {
  id: string;
  displayName: string;
  family: ModelFamily;
  protocols: ModelProtocol[];
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  officialInputCnyPerM: number | null;
  contextWindow: number;
  enabled: boolean;
  sortOrder: number;
  description: string;
  updatedAt: string;
}

export interface UpstreamChannelRuntime {
  id: number;
  name: string;
  baseUrl: string;
  protocol: UpstreamProtocol;
  apiKeyEnc: string;
  models: string[];
  modelMapping: Record<string, string>;
  priority: number;
  weight: number;
  status: UpstreamChannelStatus;
  timeoutMs: number;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpstreamChannelAdminView {
  id: number;
  name: string;
  baseUrl: string;
  protocol: UpstreamProtocol;
  hasApiKey: boolean;
  apiKeyMasked: string;
  models: string[];
  modelMapping: Record<string, string>;
  priority: number;
  weight: number;
  status: UpstreamChannelStatus;
  timeoutMs: number;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface UsageLogPublicItem {
  id: number;
  requestId: string;
  keyId: number;
  modelId: string;
  endpoint: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  costMicro: number;
  costCny: number;
  latencyMs: number;
  httpStatus: number;
  errorCode: string | null;
  createdAt: string;
}

export interface WalletLedgerItem {
  id: number;
  kind: LedgerKind;
  deltaMicro: number;
  deltaCny: number;
  balanceAfterMicro: number;
  balanceAfterCny: number;
  refId: string | null;
  note: string;
  createdAt: string;
}

export interface RedemptionCodeAdminItem {
  codeHint: string;
  amountMicro: number;
  amountCny: number;
  batchNote: string;
  status: RedemptionCodeStatus;
  redeemedBy: string | null;
  redeemedAt: string | null;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface TokenUsageCounts {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
}

export interface SettleUsageInput {
  requestId: string;
  username: string;
  keyId: number;
  modelId: string;
  endpoint: string;
  channelId: number | null;
  holdMicro: number;
  costMicro: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  latencyMs: number;
  httpStatus: number;
  errorCode: string | null;
}

interface WalletDbRow {
  username: string;
  balance_micro: number;
  used_micro: number;
  total_recharged_micro: number;
  request_count: number;
  status: string;
  created_at: string;
  updated_at: string;
}

interface ApiKeyDbRow {
  id: number;
  username: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  status: string;
  unlimited_quota: number;
  quota_limit_micro: number;
  used_micro: number;
  allowed_models_json: string | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ApiModelDbRow {
  id: string;
  display_name: string;
  family: string;
  protocols_json: string;
  input_cny_per_m: number;
  output_cny_per_m: number;
  cache_read_cny_per_m: number | null;
  official_input_cny_per_m: number | null;
  context_window: number;
  enabled: number;
  sort_order: number;
  description: string;
  updated_at: string;
}

interface UpstreamChannelDbRow {
  id: number;
  name: string;
  base_url: string;
  protocol: string;
  api_key_enc: string;
  models_json: string;
  model_mapping_json: string;
  priority: number;
  weight: number;
  status: string;
  timeout_ms: number;
  consecutive_failures: number;
  last_error_code: string | null;
  last_error_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface UsageLogDbRow {
  id: number;
  request_id: string;
  username: string;
  key_id: number;
  model_id: string;
  endpoint: string;
  channel_id: number | null;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  cost_micro: number;
  latency_ms: number;
  http_status: number;
  error_code: string | null;
  created_at: string;
}

interface WalletLedgerDbRow {
  id: number;
  username: string;
  kind: string;
  delta_micro: number;
  balance_after_micro: number;
  ref_id: string | null;
  note: string;
  created_at: string;
}

interface RedemptionCodeDbRow {
  code_hint: string;
  amount_micro: number;
  batch_note: string;
  status: string;
  redeemed_by: string | null;
  redeemed_at: string | null;
  expires_at: string | null;
  created_by: string;
  created_at: string;
}

export function microToCny(micro: number): number {
  if (!Number.isFinite(micro)) return 0;
  return Number((micro / MICRO_PER_CNY).toFixed(6));
}

export function cnyToMicro(cny: number): number {
  if (!Number.isFinite(cny)) return 0;
  return Math.round(cny * MICRO_PER_CNY);
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!hex || hex.length % 2 !== 0 || !HEX_RE.test(hex)) return null;
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(textEnc.encode(input)));
  return toHex(new Uint8Array(digest));
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CONTROL_CHAR_GLOBAL_RE, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || typeof raw !== "string") return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeOptionalExpiresAt(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const ms = parseSqliteUtcMs(trimmed);
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false };
  // Store in SQLite UTC format 'YYYY-MM-DD HH:MM:SS' for uniform comparison with datetime('now')
  const sqliteUtc = new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  return { ok: true, value: sqliteUtc };
}

function parseStrictInt(raw: unknown, min: number, max: number): number | null {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < min || raw > max) return null;
    return raw;
  }
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!/^-?\d+$/.test(t)) return null;
    const n = Number(t);
    if (!Number.isSafeInteger(n) || n < min || n > max) return null;
    return n;
  }
  return null;
}

function parseNonNegativeNumber(raw: unknown, max = 1_000_000): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return n;
}

function parseAmountMicroFromInput(
  body: Record<string, unknown>,
  opts: { minMicro: number; maxMicro: number; fieldPrefix?: string },
): { ok: true; micro: number } | { ok: false; message: string } {
  const microField = opts.fieldPrefix ? `${opts.fieldPrefix}Micro` : "amountMicro";
  const cnyField = opts.fieldPrefix ? `${opts.fieldPrefix}Cny` : "amountCny";

  if (body[microField] !== undefined && body[microField] !== null && body[microField] !== "") {
    const micro = parseStrictInt(body[microField], opts.minMicro, opts.maxMicro);
    if (micro === null) {
      return {
        ok: false,
        message: `金额超出允许范围（最低 ¥${microToCny(opts.minMicro)}，最高 ¥${microToCny(opts.maxMicro)}）`,
      };
    }
    return { ok: true, micro };
  }

  if (body[cnyField] !== undefined && body[cnyField] !== null && body[cnyField] !== "") {
    const cny = parseNonNegativeNumber(body[cnyField], opts.maxMicro / MICRO_PER_CNY);
    if (cny === null) {
      return { ok: false, message: "金额格式无效" };
    }
    const micro = cnyToMicro(cny);
    if (micro < opts.minMicro || micro > opts.maxMicro) {
      return {
        ok: false,
        message: `金额超出允许范围（最低 ¥${microToCny(opts.minMicro)}，最高 ¥${microToCny(opts.maxMicro)}）`,
      };
    }
    return { ok: true, micro };
  }

  return { ok: false, message: "请填写有效金额" };
}

// ================= UPSTREAM KEY ENCRYPTION & ENV REFS =================

function getGatewayMasterSecret(env: Env): string {
  return (
    env.GATEWAY_ENCRYPTION_SECRET ||
    env.SHIELD_SECRET ||
    env.ADMIN_SECRET ||
    env.INGEST_SECRET ||
    ""
  ).trim();
}

async function deriveAesGcmKey(env: Env): Promise<CryptoKey> {
  const master = getGatewayMasterSecret(env);
  if (!master) {
    throw new GatewayStoreError(
      "encryption_secret_missing",
      "服务端未配置加密密钥，无法保存或读取上游渠道凭据",
      503,
    );
  }
  const keyBytes = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(textEnc.encode(`gateway_channel_key_v1|${master}`)),
  );
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function isValidEnvKeyRef(raw: string): boolean {
  if (!raw.startsWith("env:")) return false;
  const varName = raw.slice(4).trim();
  return ALLOWED_ENV_KEY_RE.test(varName);
}

export async function encryptUpstreamApiKey(rawKey: string, env: Env): Promise<string> {
  if (typeof rawKey !== "string") {
    throw new GatewayStoreError("invalid_api_key", "上游密钥格式无效", 400);
  }
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed)) {
    throw new GatewayStoreError("invalid_api_key", "上游密钥不能为空且不能包含控制字符", 400);
  }

  if (trimmed.startsWith("env:")) {
    const varName = trimmed.slice(4).trim();
    if (!ALLOWED_ENV_KEY_RE.test(varName)) {
      throw new GatewayStoreError(
        "invalid_env_key_ref",
        "env: 密钥引用仅允许 AGENTIED_SANDBOX_KEY、ODYS_SANDBOX_KEY 或 UPSTREAM_KEY_*",
        400,
      );
    }
    return `env:${varName}`;
  }

  const aesKey = await deriveAesGcmKey(env);
  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(iv);
  const plaintext = new Uint8Array(textEnc.encode(trimmed));
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plaintext);
  return `v1:${toHex(iv)}:${toHex(new Uint8Array(cipherBuf))}`;
}

export async function decryptUpstreamApiKey(stored: string, env: Env): Promise<string> {
  if (typeof stored !== "string" || !stored.trim()) {
    throw new GatewayStoreError("upstream_key_missing", "上游渠道未配置有效密钥", 503);
  }
  const trimmed = stored.trim();
  if (trimmed.startsWith("env:")) {
    const varName = trimmed.slice(4).trim();
    if (!ALLOWED_ENV_KEY_RE.test(varName)) {
      throw new GatewayStoreError("invalid_env_key_ref", "上游密钥环境变量引用不受允许", 503);
    }
    const envVal = (env as unknown as Record<string, unknown>)[varName];
    if (typeof envVal !== "string" || !envVal.trim()) {
      throw new GatewayStoreError("upstream_key_missing", `环境变量 ${varName} 未配置`, 503);
    }
    return envVal.trim();
  }

  if (!trimmed.startsWith("v1:")) {
    throw new GatewayStoreError("invalid_encrypted_key", "上游密钥存储格式不受支持", 503);
  }
  const parts = trimmed.split(":");
  if (parts.length !== 3) {
    throw new GatewayStoreError("invalid_encrypted_key", "上游密钥密文损坏", 503);
  }
  const iv = fromHex(parts[1] ?? "");
  const ciphertext = fromHex(parts[2] ?? "");
  if (!iv || iv.byteLength !== 12 || !ciphertext || ciphertext.byteLength < 16) {
    throw new GatewayStoreError("invalid_encrypted_key", "上游密钥密文无效", 503);
  }

  const aesKey = await deriveAesGcmKey(env);
  try {
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext);
    const decoded = textDec.decode(plainBuf).trim();
    if (!decoded) {
      throw new GatewayStoreError("invalid_encrypted_key", "上游密钥解密为空", 503);
    }
    return decoded;
  } catch (err) {
    if (err instanceof GatewayStoreError) throw err;
    throw new GatewayStoreError("decrypt_failed", "上游密钥解密失败", 503);
  }
}

export function maskStoredUpstreamApiKey(stored: string): string {
  const trimmed = (stored || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("env:")) {
    const varName = trimmed.slice(4).trim();
    return ALLOWED_ENV_KEY_RE.test(varName) ? `env:${varName}` : "env:****";
  }
  if (trimmed.startsWith("v1:")) {
    return "enc:v1:****";
  }
  return "****";
}

// ================= STRICT SSRF VALIDATION FOR UPSTREAM BASE_URL =================

/**
 * Validates and normalizes `api_upstream_channels.base_url`.
 * Reuses `isSafePublicHttpsOrigin` on `url.origin` and permits clean paths like `/v1` or `/proxy/v1`
 * with zero query/hash/credentials/traversal.
 */
export function normalizeSafeUpstreamBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300 || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (!/^https:\/\//i.test(trimmed)) return null;
  if (trimmed.includes("@") || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) {
    return null;
  }
  if (/%2e|%2f|%5c/i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!isSafePublicHttpsOrigin(parsed.origin)) return null;

  // Reject raw double slashes or dot segments in the original path
  const afterScheme = trimmed.slice("https://".length);
  const firstSlash = afterScheme.indexOf("/");
  if (firstSlash !== -1) {
    const rawPath = afterScheme.slice(firstSlash);
    if (rawPath.includes("//")) return null;
    const segments = rawPath.split("/");
    for (const seg of segments) {
      if (seg === "." || seg === "..") return null;
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return cleanPath ? `${parsed.origin}${cleanPath}` : parsed.origin;
}

// ================= PRICING & COST CALCULATION =================

/**
 * Exact integer micro_cny token billing.
 * Since 1 CNY / 1,000,000 tokens === 1 micro_cny / token,
 * uncached_input * input_cny_per_m + cached * cache_price + output * output_cny_per_m
 * yields exact micro_cny with zero intermediate unit conversion drift.
 */
export function calculateTokenCostMicro(
  model: Pick<ApiModel, "inputCnyPerM" | "outputCnyPerM" | "cacheReadCnyPerM">,
  usage: TokenUsageCounts,
): number {
  const promptTokens = Math.max(0, Math.floor(Number.isFinite(usage.promptTokens) ? usage.promptTokens : 0));
  const completionTokens = Math.max(
    0,
    Math.floor(Number.isFinite(usage.completionTokens) ? usage.completionTokens : 0),
  );
  const rawCached = Math.max(0, Math.floor(Number.isFinite(usage.cachedTokens ?? 0) ? (usage.cachedTokens ?? 0) : 0));
  const cachedTokens = Math.min(promptTokens, rawCached);
  const uncachedInput = Math.max(0, promptTokens - cachedTokens);

  const cachePrice =
    model.cacheReadCnyPerM !== null && Number.isFinite(model.cacheReadCnyPerM)
      ? model.cacheReadCnyPerM
      : model.inputCnyPerM;

  const rawMicro =
    uncachedInput * model.inputCnyPerM +
    cachedTokens * cachePrice +
    completionTokens * model.outputCnyPerM;

  if (!Number.isFinite(rawMicro) || rawMicro <= 0) return 0;
  // Normalize IEEE-754 representation artifacts (e.g. 1000 * 0.11 = 110.00000000000001) before ceil
  const normalized = Number(rawMicro.toFixed(6));
  return Math.max(0, Math.ceil(normalized));
}

// ================= ROW MAPPERS =================

function mapWalletRow(row: WalletDbRow): ApiWallet {
  const balanceMicro = Math.max(0, Math.trunc(Number(row.balance_micro) || 0));
  const usedMicro = Math.max(0, Math.trunc(Number(row.used_micro) || 0));
  const totalRechargedMicro = Math.max(0, Math.trunc(Number(row.total_recharged_micro) || 0));
  return {
    username: row.username,
    balanceMicro,
    balanceCny: microToCny(balanceMicro),
    usedMicro,
    usedCny: microToCny(usedMicro),
    totalRechargedMicro,
    totalRechargedCny: microToCny(totalRechargedMicro),
    requestCount: Math.max(0, Math.trunc(Number(row.request_count) || 0)),
    status: row.status === "frozen" ? "frozen" : "active",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseJsonStringArray(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const out = parsed
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .map((x) => x.trim());
    return out;
  } catch {
    return null;
  }
}

function parseJsonStringMap(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.trim()) {
        out[k.trim()] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function mapApiKeyRow(row: ApiKeyDbRow): ApiKeySummary {
  const quotaLimitMicro = Math.max(0, Math.trunc(Number(row.quota_limit_micro) || 0));
  const usedMicro = Math.max(0, Math.trunc(Number(row.used_micro) || 0));
  const status: ApiKeyStatus =
    row.status === "disabled" ? "disabled" : row.status === "revoked" ? "revoked" : "active";
  const allowedModels = parseJsonStringArray(row.allowed_models_json);
  return {
    id: Number(row.id),
    username: row.username,
    name: row.name,
    keyPrefix: row.key_prefix,
    status,
    unlimitedQuota: Boolean(row.unlimited_quota),
    quotaLimitMicro,
    quotaLimitCny: microToCny(quotaLimitMicro),
    usedMicro,
    usedCny: microToCny(usedMicro),
    allowedModels: allowedModels && allowedModels.length > 0 ? allowedModels : null,
    lastUsedAt: row.last_used_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapApiModelRow(row: ApiModelDbRow): ApiModel {
  const rawProtocols = parseJsonStringArray(row.protocols_json) ?? ["chat"];
  const protocols = rawProtocols.filter((p): p is ModelProtocol =>
    VALID_MODEL_PROTOCOLS.has(p as ModelProtocol),
  );
  const family: ModelFamily = VALID_FAMILIES.has(row.family as ModelFamily)
    ? (row.family as ModelFamily)
    : "Other";
  return {
    id: row.id,
    displayName: row.display_name,
    family,
    protocols: protocols.length > 0 ? protocols : ["chat"],
    inputCnyPerM: Number(row.input_cny_per_m) || 0,
    outputCnyPerM: Number(row.output_cny_per_m) || 0,
    cacheReadCnyPerM:
      row.cache_read_cny_per_m !== null && row.cache_read_cny_per_m !== undefined
        ? Number(row.cache_read_cny_per_m)
        : null,
    officialInputCnyPerM:
      row.official_input_cny_per_m !== null && row.official_input_cny_per_m !== undefined
        ? Number(row.official_input_cny_per_m)
        : null,
    contextWindow: Math.max(1024, Math.trunc(Number(row.context_window) || 128000)),
    enabled: Boolean(row.enabled),
    sortOrder: Math.trunc(Number(row.sort_order) || 100),
    description: row.description ?? "",
    updatedAt: row.updated_at,
  };
}

function mapUpstreamChannelRuntime(row: UpstreamChannelDbRow): UpstreamChannelRuntime {
  const protocol: UpstreamProtocol = VALID_UPSTREAM_PROTOCOLS.has(row.protocol as UpstreamProtocol)
    ? (row.protocol as UpstreamProtocol)
    : "openai";
  const status: UpstreamChannelStatus = VALID_CHANNEL_STATUSES.has(row.status as UpstreamChannelStatus)
    ? (row.status as UpstreamChannelStatus)
    : "active";
  return {
    id: Number(row.id),
    name: row.name,
    baseUrl: row.base_url,
    protocol,
    apiKeyEnc: row.api_key_enc,
    models: parseJsonStringArray(row.models_json) ?? [],
    modelMapping: parseJsonStringMap(row.model_mapping_json),
    priority: Math.trunc(Number(row.priority) || 10),
    weight: Math.max(1, Math.trunc(Number(row.weight) || 100)),
    status,
    timeoutMs: Math.max(1000, Math.min(300_000, Math.trunc(Number(row.timeout_ms) || 60_000))),
    consecutiveFailures: Math.max(0, Math.trunc(Number(row.consecutive_failures) || 0)),
    lastErrorCode: row.last_error_code ?? null,
    lastErrorAt: row.last_error_at ?? null,
    notes: row.notes ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAdminChannelView(ch: UpstreamChannelRuntime): UpstreamChannelAdminView {
  return {
    id: ch.id,
    name: ch.name,
    baseUrl: ch.baseUrl,
    protocol: ch.protocol,
    hasApiKey: Boolean(ch.apiKeyEnc),
    apiKeyMasked: maskStoredUpstreamApiKey(ch.apiKeyEnc),
    models: ch.models,
    modelMapping: ch.modelMapping,
    priority: ch.priority,
    weight: ch.weight,
    status: ch.status,
    timeoutMs: ch.timeoutMs,
    consecutiveFailures: ch.consecutiveFailures,
    lastErrorCode: ch.lastErrorCode,
    lastErrorAt: ch.lastErrorAt,
    notes: ch.notes,
    createdAt: ch.createdAt,
    updatedAt: ch.updatedAt,
  };
}

// ================= WALLET & ATOMIC REDEMPTION =================

export async function ensureWallet(db: D1Database, username: string): Promise<ApiWallet> {
  const uname = normalizeUsername(username);
  if (!uname) {
    throw new GatewayStoreError("invalid_username", "用户名无效", 400);
  }
  await db
    .prepare("INSERT OR IGNORE INTO api_wallets (username) VALUES (?)")
    .bind(uname)
    .run();
  const row = await db
    .prepare(
      `SELECT username, balance_micro, used_micro, total_recharged_micro,
              request_count, status, created_at, updated_at
       FROM api_wallets
       WHERE username = ?
       LIMIT 1`,
    )
    .bind(uname)
    .first<WalletDbRow>();
  if (!row) {
    throw new GatewayStoreError("wallet_unavailable", "无法初始化用户钱包", 503);
  }
  return mapWalletRow(row);
}

export async function redeemCodeAtomically(
  db: D1Database,
  username: string,
  rawCode: string,
): Promise<
  | {
      ok: true;
      amountMicro: number;
      amountCny: number;
      balanceMicro: number;
      balanceCny: number;
      codeHint: string;
    }
  | { ok: false; error: string; message: string; status: 400 | 403 }
> {
  const uname = normalizeUsername(username);
  if (typeof rawCode !== "string") {
    return { ok: false, error: "invalid_code", message: "请输入有效的充值码", status: 400 };
  }
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized || normalized.length < 6 || normalized.length > 64 || CONTROL_CHAR_RE.test(normalized)) {
    return { ok: false, error: "invalid_code", message: "充值码格式无效", status: 400 };
  }

  const wallet = await ensureWallet(db, uname);
  if (wallet.status !== "active") {
    return { ok: false, error: "wallet_frozen", message: "账号钱包已被冻结，暂无法兑换充值码", status: 403 };
  }

  const codeHash = await sha256Hex(normalized);

  // Pre-read code metadata before claiming so invalid/expired/corrupt rows fail cleanly
  const preRow = await db
    .prepare(
      `SELECT amount_micro, code_hint, status, expires_at
       FROM api_redemption_codes
       WHERE code_hash = ?
       LIMIT 1`,
    )
    .bind(codeHash)
    .first<{
      amount_micro: number;
      code_hint: string;
      status: string;
      expires_at: string | null;
    }>();

  if (!preRow || preRow.status !== "active") {
    return {
      ok: false,
      error: "code_invalid_or_used",
      message: "充值码无效、已过期或已被使用",
      status: 400,
    };
  }
  if (preRow.expires_at) {
    const expMs = parseSqliteUtcMs(preRow.expires_at);
    if (expMs <= 0 || expMs <= Date.now()) {
      return {
        ok: false,
        error: "code_invalid_or_used",
        message: "充值码无效、已过期或已被使用",
        status: 400,
      };
    }
  }
  const amountMicro = Math.trunc(Number(preRow.amount_micro) || 0);
  if (amountMicro <= 0) {
    return {
      ok: false,
      error: "code_invalid_or_used",
      message: "充值码无效、已过期或已被使用",
      status: 400,
    };
  }
  const codeHint = preRow.code_hint || "RP-****";

  // Atomic conditional UPDATE prevents double-redemption under concurrency
  const claimRes = await db
    .prepare(
      `UPDATE api_redemption_codes
       SET status = 'redeemed',
           redeemed_by = ?,
           redeemed_at = datetime('now')
       WHERE code_hash = ?
         AND status = 'active'
         AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))`,
    )
    .bind(uname, codeHash)
    .run();

  if (Number(claimRes.meta?.changes ?? 0) !== 1) {
    return {
      ok: false,
      error: "code_invalid_or_used",
      message: "充值码无效、已过期或已被使用",
      status: 400,
    };
  }

  const revertClaimToActive = async () => {
    try {
      await db
        .prepare(
          `UPDATE api_redemption_codes
           SET status = 'active',
               redeemed_by = NULL,
               redeemed_at = NULL
           WHERE code_hash = ?
             AND status = 'redeemed'
             AND redeemed_by = ?`,
        )
        .bind(codeHash, uname)
        .run();
    } catch {
      // Best-effort compensating revert
    }
  };

  let balanceAfter = 0;
  try {
    // Atomic wallet credit + ledger insert in a single D1 transaction batch.
    // If anything fails here, catch reverts the redemption code back to 'active' so a paid code is never burned.
    const batchResults = await db.batch([
      db.prepare("INSERT OR IGNORE INTO api_wallets (username) VALUES (?)").bind(uname),
      db
        .prepare(
          `UPDATE api_wallets
           SET balance_micro = balance_micro + ?,
               total_recharged_micro = total_recharged_micro + ?,
               updated_at = datetime('now')
           WHERE username = ? AND status = 'active'`,
        )
        .bind(amountMicro, amountMicro, uname),
      db
        .prepare(
          `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
           SELECT ?, 'redeem', ?, balance_micro, ?, ?
           FROM api_wallets
           WHERE username = ? AND status = 'active'`,
        )
        .bind(uname, amountMicro, codeHint, "充值码兑换", uname),
      db.prepare("SELECT balance_micro FROM api_wallets WHERE username = ? LIMIT 1").bind(uname),
    ]);

    const walletUpdated = Number(batchResults[1]?.meta?.changes ?? 0);
    if (walletUpdated !== 1) {
      await revertClaimToActive();
      return {
        ok: false,
        error: "wallet_frozen",
        message: "账号钱包已被冻结，暂无法兑换充值码",
        status: 403,
      };
    }

    const row = batchResults[3]?.results?.[0] as { balance_micro?: number } | undefined;
    balanceAfter = Math.max(0, Math.trunc(Number(row?.balance_micro) || 0));
  } catch (err) {
    await revertClaimToActive();
    throw err;
  }

  return {
    ok: true,
    amountMicro,
    amountCny: microToCny(amountMicro),
    balanceMicro: balanceAfter,
    balanceCny: microToCny(balanceAfter),
    codeHint,
  };
}

export async function holdBalanceAtomically(
  db: D1Database,
  username: string,
  holdMicro = MIN_HOLD_MICRO,
): Promise<boolean> {
  const uname = normalizeUsername(username);
  const hold = Math.max(1, Math.trunc(holdMicro));
  const res = await db
    .prepare(
      `UPDATE api_wallets
       SET balance_micro = balance_micro - ?,
           updated_at = datetime('now')
       WHERE username = ?
         AND status = 'active'
         AND balance_micro >= ?`,
    )
    .bind(hold, uname, hold)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

export async function holdBalanceAndKeyQuotaAtomically(
  db: D1Database,
  username: string,
  keyId: number,
  holdMicro = MIN_HOLD_MICRO,
): Promise<
  | { ok: true }
  | { ok: false; reason: "key_quota_exceeded" | "key_inactive" | "insufficient_balance" }
> {
  const uname = normalizeUsername(username);
  const hold = Math.max(1, Math.trunc(holdMicro));

  // Step 1: Atomically reserve holdMicro against per-key quota cap (prevents concurrent bypass)
  const keyRes = await db
    .prepare(
      `UPDATE api_keys
       SET used_micro = used_micro + ?,
           updated_at = datetime('now')
       WHERE id = ?
         AND username = ?
         AND status = 'active'
         AND (unlimited_quota = 1 OR used_micro + ? <= quota_limit_micro)`,
    )
    .bind(hold, keyId, uname, hold)
    .run();

  if (Number(keyRes.meta?.changes ?? 0) !== 1) {
    const keyRow = await db
      .prepare("SELECT status FROM api_keys WHERE id = ? AND username = ? LIMIT 1")
      .bind(keyId, uname)
      .first<{ status: string }>();
    if (!keyRow || keyRow.status !== "active") {
      return { ok: false, reason: "key_inactive" };
    }
    return { ok: false, reason: "key_quota_exceeded" };
  }

  // Step 2: Atomically reserve holdMicro against wallet balance; revert key hold on failure
  const revertKeyHold = async () => {
    try {
      await db
        .prepare(
          `UPDATE api_keys
           SET used_micro = MAX(0, used_micro - ?),
               updated_at = datetime('now')
           WHERE id = ? AND username = ?`,
        )
        .bind(hold, keyId, uname)
        .run();
    } catch {
      // Best-effort revert
    }
  };

  try {
    const walletHeld = await holdBalanceAtomically(db, uname, hold);
    if (!walletHeld) {
      await revertKeyHold();
      return { ok: false, reason: "insufficient_balance" };
    }
    return { ok: true };
  } catch (err) {
    await revertKeyHold();
    throw err;
  }
}

export async function settleUsageAtomically(db: D1Database, input: SettleUsageInput): Promise<void> {
  const uname = normalizeUsername(input.username);
  const holdMicro = Math.max(0, Math.trunc(input.holdMicro));
  const latencyMs = Math.max(0, Math.trunc(input.latencyMs));
  const isError = input.httpStatus >= 400;

  if (isError) {
    // Idempotency gate: claim unique request_id BEFORE refunding so duplicate calls never double-refund
    const claimLog = await db
      .prepare(
        `INSERT OR IGNORE INTO api_usage_logs (
           request_id, username, key_id, model_id, endpoint, channel_id,
           prompt_tokens, completion_tokens, cached_tokens, cost_micro,
           latency_ms, http_status, error_code
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?)`,
      )
      .bind(
        input.requestId,
        uname,
        input.keyId,
        input.modelId,
        input.endpoint,
        input.channelId,
        latencyMs,
        input.httpStatus,
        input.errorCode,
      )
      .run();

    if (Number(claimLog.meta?.changes ?? 0) !== 1) {
      return;
    }

    if (holdMicro > 0) {
      try {
        await db.batch([
          db
            .prepare(
              `UPDATE api_wallets
               SET balance_micro = balance_micro + ?,
                   updated_at = datetime('now')
               WHERE username = ?`,
            )
            .bind(holdMicro, uname),
          db
            .prepare(
              `UPDATE api_keys
               SET used_micro = MAX(0, used_micro - ?),
                   updated_at = datetime('now')
               WHERE id = ?`,
            )
            .bind(holdMicro, input.keyId),
        ]);
      } catch (err) {
        await db.prepare("DELETE FROM api_usage_logs WHERE request_id = ?").bind(input.requestId).run().catch(() => undefined);
        throw err;
      }
    }
    return;
  }

  const requestedCostMicro = Math.max(0, Math.trunc(input.costMicro));
  const promptTokens = Math.max(0, Math.trunc(input.promptTokens));
  const completionTokens = Math.max(0, Math.trunc(input.completionTokens));
  const cachedTokens = Math.max(0, Math.trunc(input.cachedTokens));

  // Idempotency gate: claim unique request_id BEFORE touching wallet/key/ledger
  const claimLog = await db
    .prepare(
      `INSERT OR IGNORE INTO api_usage_logs (
         request_id, username, key_id, model_id, endpoint, channel_id,
         prompt_tokens, completion_tokens, cached_tokens, cost_micro,
         latency_ms, http_status, error_code
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.requestId,
      uname,
      input.keyId,
      input.modelId,
      input.endpoint,
      input.channelId,
      promptTokens,
      completionTokens,
      cachedTokens,
      requestedCostMicro,
      latencyMs,
      input.httpStatus,
      input.errorCode,
    )
    .run();

  if (Number(claimLog.meta?.changes ?? 0) !== 1) {
    return;
  }

  const ledgerNote = `${input.modelId} (${promptTokens}+${completionTokens} tok)`;

  try {
    // Single atomic D1 batch:
    // 1. Clamp actual cost_micro honestly to available (balance_micro + holdMicro)
    // 2. Adjust wallet balance by (holdMicro - actualCost) & increment used_micro/request_count
    // 3. Adjust key used_micro by (actualCost - holdMicro) since holdMicro was reserved at entry
    // 4. Write ledger with exact -actualCost and exact post-update balance_after_micro
    await db.batch([
      db
        .prepare(
          `UPDATE api_usage_logs
           SET cost_micro = MIN(
             COALESCE((SELECT balance_micro FROM api_wallets WHERE username = ?), 0) + ?,
             ?
           )
           WHERE request_id = ?`,
        )
        .bind(uname, holdMicro, requestedCostMicro, input.requestId),
      db
        .prepare(
          `UPDATE api_wallets
           SET balance_micro = MAX(
                 0,
                 balance_micro + ? - (SELECT cost_micro FROM api_usage_logs WHERE request_id = ?)
               ),
               used_micro = used_micro + (SELECT cost_micro FROM api_usage_logs WHERE request_id = ?),
               request_count = request_count + 1,
               updated_at = datetime('now')
           WHERE username = ?`,
        )
        .bind(holdMicro, input.requestId, input.requestId, uname),
      db
        .prepare(
          `UPDATE api_keys
           SET used_micro = MAX(
                 0,
                 used_micro + (SELECT cost_micro FROM api_usage_logs WHERE request_id = ?) - ?
               ),
               last_used_at = datetime('now'),
               updated_at = datetime('now')
           WHERE id = ?`,
        )
        .bind(input.requestId, holdMicro, input.keyId),
      db
        .prepare(
          `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
           VALUES (
             ?,
             'usage_settle',
             -(SELECT cost_micro FROM api_usage_logs WHERE request_id = ?),
             COALESCE((SELECT balance_micro FROM api_wallets WHERE username = ?), 0),
             ?,
             ?
           )`,
        )
        .bind(uname, input.requestId, uname, input.requestId, ledgerNote),
    ]);
  } catch (err) {
    await db.prepare("DELETE FROM api_usage_logs WHERE request_id = ?").bind(input.requestId).run().catch(() => undefined);
    throw err;
  }
}

export async function creditWalletByAdmin(
  db: D1Database,
  rawUsername: string,
  rawBody: Record<string, unknown>,
  operator: string,
): Promise<
  | {
      ok: true;
      username: string;
      amountMicro: number;
      amountCny: number;
      wallet: ApiWallet;
    }
  | { ok: false; error: string; message: string; status: 400 }
> {
  const uname = normalizeUsername(rawUsername);
  if (!uname || !USERNAME_RE.test(uname)) {
    return { ok: false, error: "invalid_username", message: "目标用户名格式无效", status: 400 };
  }

  const parsedAmt = parseAmountMicroFromInput(rawBody, {
    minMicro: MIN_KEY_QUOTA_MICRO,
    maxMicro: 100_000_000_000, // ¥100,000 per credit
  });
  if (!parsedAmt.ok) {
    return { ok: false, error: "invalid_amount", message: parsedAmt.message, status: 400 };
  }

  const note = sanitizeText(rawBody.note, 200) || `管理员加款 (${operator})`;
  const refId = sanitizeText(rawBody.refId, 80) || null;

  await ensureWallet(db, uname);
  await db
    .prepare(
      `UPDATE api_wallets
       SET balance_micro = balance_micro + ?,
           total_recharged_micro = total_recharged_micro + ?,
           updated_at = datetime('now')
       WHERE username = ?`,
    )
    .bind(parsedAmt.micro, parsedAmt.micro, uname)
    .run();

  const wallet = await ensureWallet(db, uname);
  await db
    .prepare(
      `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
       VALUES (?, 'admin_credit', ?, ?, ?, ?)`,
    )
    .bind(uname, parsedAmt.micro, wallet.balanceMicro, refId, note)
    .run();

  return {
    ok: true,
    username: uname,
    amountMicro: parsedAmt.micro,
    amountCny: microToCny(parsedAmt.micro),
    wallet,
  };
}

// ================= API KEYS =================

function validateAllowedModelsInput(
  raw: unknown,
): { ok: true; value: string[] | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: "allowedModels 必须为模型 ID 数组或 null" };
  }
  if (raw.length === 0) {
    return { ok: true, value: null };
  }
  if (raw.length > 50) {
    return { ok: false, message: "allowedModels 最多指定 50 个模型" };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, message: "allowedModels 中的模型 ID 必须为字符串" };
    }
    const id = item.trim();
    if (!id || !MODEL_ID_RE.test(id)) {
      return { ok: false, message: `模型 ID 格式无效: ${id}` };
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return { ok: true, value: out };
}

export async function mintUserApiKey(
  db: D1Database,
  username: string,
  rawBody: Record<string, unknown>,
): Promise<
  | { ok: true; key: ApiKeySummary; apiKey: string }
  | { ok: false; error: string; message: string; status: 400 | 409 }
> {
  const uname = normalizeUsername(username);
  await ensureWallet(db, uname);

  if (typeof rawBody.name !== "string") {
    return { ok: false, error: "invalid_name", message: "请填写密钥名称", status: 400 };
  }
  const name = rawBody.name.trim();
  if (!name || CONTROL_CHAR_RE.test(name)) {
    return { ok: false, error: "invalid_name", message: "密钥名称不能为空且不能包含控制字符", status: 400 };
  }
  if (textEnc.encode(name).byteLength > MAX_TOKEN_NAME_BYTES) {
    return { ok: false, error: "name_too_long", message: "密钥名称长度不能超过 50 字节", status: 400 };
  }

  let unlimitedQuota = true;
  if (rawBody.unlimitedQuota !== undefined) {
    if (typeof rawBody.unlimitedQuota !== "boolean") {
      return { ok: false, error: "invalid_unlimited_quota", message: "unlimitedQuota 必须为布尔值", status: 400 };
    }
    unlimitedQuota = rawBody.unlimitedQuota;
  }

  let quotaLimitMicro = 0;
  if (!unlimitedQuota) {
    const parsedQuota = parseAmountMicroFromInput(rawBody, {
      minMicro: MIN_KEY_QUOTA_MICRO,
      maxMicro: MAX_KEY_QUOTA_MICRO,
      fieldPrefix: "quotaLimit",
    });
    if (!parsedQuota.ok) {
      return { ok: false, error: "invalid_quota_limit", message: parsedQuota.message, status: 400 };
    }
    quotaLimitMicro = parsedQuota.micro;
  }

  const allowedRes = validateAllowedModelsInput(rawBody.allowedModels);
  if (!allowedRes.ok) {
    return { ok: false, error: "invalid_allowed_models", message: allowedRes.message, status: 400 };
  }

  const countRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM api_keys WHERE username = ? AND status = 'active'")
    .bind(uname)
    .first<{ cnt: number }>();
  if ((Number(countRow?.cnt) || 0) >= MAX_ACTIVE_KEYS_PER_USER) {
    return {
      ok: false,
      error: "key_limit_reached",
      message: `每个账号最多保留 ${MAX_ACTIVE_KEYS_PER_USER} 个启用中的 API Key`,
      status: 409,
    };
  }

  const apiKey = `sk-rp-${randomHex(24)}`;
  const keyHash = await sha256Hex(apiKey);
  const keyPrefix = `${apiKey.slice(0, 10)}...${apiKey.slice(-4)}`;
  const allowedModelsJson = allowedRes.value ? JSON.stringify(allowedRes.value) : null;

  await db
    .prepare(
      `INSERT INTO api_keys (
         username, name, key_hash, key_prefix, status,
         unlimited_quota, quota_limit_micro, used_micro, allowed_models_json
       ) VALUES (?, ?, ?, ?, 'active', ?, ?, 0, ?)`,
    )
    .bind(uname, name, keyHash, keyPrefix, unlimitedQuota ? 1 : 0, quotaLimitMicro, allowedModelsJson)
    .run();

  const created = await db
    .prepare(
      `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
              quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE key_hash = ?
       LIMIT 1`,
    )
    .bind(keyHash)
    .first<ApiKeyDbRow>();

  if (!created) {
    throw new GatewayStoreError("key_create_failed", "创建 API Key 失败", 503);
  }

  return { ok: true, key: mapApiKeyRow(created), apiKey };
}

export async function authenticateApiKey(
  db: D1Database,
  rawKey: string,
): Promise<ApiKeySummary | null> {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  if (!trimmed.startsWith("sk-rp-") || trimmed.length < 20 || trimmed.length > 128) {
    return null;
  }
  const keyHash = await sha256Hex(trimmed);
  const row = await db
    .prepare(
      `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
              quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE key_hash = ?
       LIMIT 1`,
    )
    .bind(keyHash)
    .first<ApiKeyDbRow>();
  if (!row || row.status !== "active") {
    return null;
  }
  return mapApiKeyRow(row);
}

export async function listUserApiKeys(db: D1Database, username: string): Promise<ApiKeySummary[]> {
  const uname = normalizeUsername(username);
  const res = await db
    .prepare(
      `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
              quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE username = ? AND status != 'revoked'
       ORDER BY id DESC`,
    )
    .bind(uname)
    .all<ApiKeyDbRow>();
  return (res.results ?? []).map(mapApiKeyRow);
}

export async function updateUserApiKey(
  db: D1Database,
  username: string,
  keyId: number,
  rawBody: Record<string, unknown>,
): Promise<
  | { ok: true; key: ApiKeySummary }
  | { ok: false; error: string; message: string; status: 400 | 404 | 409 }
> {
  const uname = normalizeUsername(username);
  const existing = await db
    .prepare(
      `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
              quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE id = ? AND username = ? AND status != 'revoked'
       LIMIT 1`,
    )
    .bind(keyId, uname)
    .first<ApiKeyDbRow>();

  if (!existing) {
    return { ok: false, error: "key_not_found", message: "未找到该 API Key", status: 404 };
  }

  let nextName = existing.name;
  if ("name" in rawBody && rawBody.name !== undefined) {
    if (typeof rawBody.name !== "string") {
      return { ok: false, error: "invalid_name", message: "密钥名称格式无效", status: 400 };
    }
    const trimmed = rawBody.name.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
      return { ok: false, error: "invalid_name", message: "密钥名称不能为空且不能包含控制字符", status: 400 };
    }
    if (textEnc.encode(trimmed).byteLength > MAX_TOKEN_NAME_BYTES) {
      return { ok: false, error: "name_too_long", message: "密钥名称长度不能超过 50 字节", status: 400 };
    }
    nextName = trimmed;
  }

  let nextStatus: "active" | "disabled" = existing.status === "disabled" ? "disabled" : "active";
  if ("status" in rawBody && rawBody.status !== undefined) {
    if (typeof rawBody.status !== "string" || !VALID_KEY_MUTATION_STATUSES.has(rawBody.status as "active" | "disabled")) {
      return { ok: false, error: "invalid_status", message: "密钥状态仅支持 active 或 disabled", status: 400 };
    }
    nextStatus = rawBody.status as "active" | "disabled";
  }

  if (existing.status === "disabled" && nextStatus === "active") {
    const countRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM api_keys WHERE username = ? AND status = 'active'")
      .bind(uname)
      .first<{ cnt: number }>();
    if ((Number(countRow?.cnt) || 0) >= MAX_ACTIVE_KEYS_PER_USER) {
      return {
        ok: false,
        error: "key_limit_reached",
        message: `每个账号最多同时启用 ${MAX_ACTIVE_KEYS_PER_USER} 个 API Key`,
        status: 409,
      };
    }
  }

  let nextUnlimited = Boolean(existing.unlimited_quota);
  if ("unlimitedQuota" in rawBody && rawBody.unlimitedQuota !== undefined) {
    if (typeof rawBody.unlimitedQuota !== "boolean") {
      return { ok: false, error: "invalid_unlimited_quota", message: "unlimitedQuota 必须为布尔值", status: 400 };
    }
    nextUnlimited = rawBody.unlimitedQuota;
  }

  let nextQuotaLimitMicro = Math.max(0, Math.trunc(Number(existing.quota_limit_micro) || 0));
  if (nextUnlimited) {
    nextQuotaLimitMicro = 0;
  } else if (
    rawBody.quotaLimitMicro !== undefined ||
    rawBody.quotaLimitCny !== undefined ||
    nextQuotaLimitMicro < MIN_KEY_QUOTA_MICRO
  ) {
    const parsedQuota = parseAmountMicroFromInput(rawBody, {
      minMicro: MIN_KEY_QUOTA_MICRO,
      maxMicro: MAX_KEY_QUOTA_MICRO,
      fieldPrefix: "quotaLimit",
    });
    if (!parsedQuota.ok) {
      return { ok: false, error: "invalid_quota_limit", message: parsedQuota.message, status: 400 };
    }
    nextQuotaLimitMicro = parsedQuota.micro;
  }

  let nextAllowedJson = existing.allowed_models_json;
  if ("allowedModels" in rawBody) {
    const allowedRes = validateAllowedModelsInput(rawBody.allowedModels);
    if (!allowedRes.ok) {
      return { ok: false, error: "invalid_allowed_models", message: allowedRes.message, status: 400 };
    }
    nextAllowedJson = allowedRes.value ? JSON.stringify(allowedRes.value) : null;
  }

  await db
    .prepare(
      `UPDATE api_keys
       SET name = ?,
           status = ?,
           unlimited_quota = ?,
           quota_limit_micro = ?,
           allowed_models_json = ?,
           updated_at = datetime('now')
       WHERE id = ? AND username = ? AND status != 'revoked'`,
    )
    .bind(nextName, nextStatus, nextUnlimited ? 1 : 0, nextQuotaLimitMicro, nextAllowedJson, keyId, uname)
    .run();

  const updated = await db
    .prepare(
      `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
              quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE id = ? AND username = ?
       LIMIT 1`,
    )
    .bind(keyId, uname)
    .first<ApiKeyDbRow>();

  if (!updated) {
    return { ok: false, error: "key_not_found", message: "未找到该 API Key", status: 404 };
  }
  return { ok: true, key: mapApiKeyRow(updated) };
}

export async function revokeUserApiKey(
  db: D1Database,
  username: string,
  keyId: number,
): Promise<boolean> {
  const uname = normalizeUsername(username);
  const res = await db
    .prepare(
      `UPDATE api_keys
       SET status = 'revoked',
           updated_at = datetime('now')
       WHERE id = ? AND username = ? AND status != 'revoked'`,
    )
    .bind(keyId, uname)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

// ================= MODELS CATALOG =================

export async function listModels(
  db: D1Database,
  opts?: { includeDisabled?: boolean },
): Promise<ApiModel[]> {
  const where = opts?.includeDisabled ? "" : "WHERE enabled = 1";
  const res = await db
    .prepare(
      `SELECT id, display_name, family, protocols_json,
              input_cny_per_m, output_cny_per_m, cache_read_cny_per_m,
              official_input_cny_per_m, context_window, enabled, sort_order,
              description, updated_at
       FROM api_models
       ${where}
       ORDER BY sort_order ASC, id ASC`,
    )
    .all<ApiModelDbRow>();
  return (res.results ?? []).map(mapApiModelRow);
}

export async function getModelById(
  db: D1Database,
  modelId: string,
  opts?: { onlyEnabled?: boolean },
): Promise<ApiModel | null> {
  const id = modelId.trim();
  if (!id) return null;
  const where = opts?.onlyEnabled ? "WHERE id = ? AND enabled = 1" : "WHERE id = ?";
  const row = await db
    .prepare(
      `SELECT id, display_name, family, protocols_json,
              input_cny_per_m, output_cny_per_m, cache_read_cny_per_m,
              official_input_cny_per_m, context_window, enabled, sort_order,
              description, updated_at
       FROM api_models
       ${where}
       LIMIT 1`,
    )
    .bind(id)
    .first<ApiModelDbRow>();
  return row ? mapApiModelRow(row) : null;
}

export async function upsertModel(
  db: D1Database,
  rawInput: unknown,
): Promise<{ ok: true; model: ApiModel } | { ok: false; error: string; message: string; status: 400 }> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const body = rawInput as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!id || !MODEL_ID_RE.test(id)) {
    return { ok: false, error: "invalid_model_id", message: "模型 ID 格式无效", status: 400 };
  }

  const existing = await getModelById(db, id, { onlyEnabled: false });

  let displayName = existing?.displayName ?? "";
  if (body.displayName !== undefined) {
    displayName = sanitizeText(body.displayName, 80);
  }
  if (!displayName) {
    return { ok: false, error: "invalid_display_name", message: "请填写模型展示名称", status: 400 };
  }

  let family: ModelFamily = existing?.family ?? "Other";
  if (body.family !== undefined) {
    if (typeof body.family !== "string" || !VALID_FAMILIES.has(body.family as ModelFamily)) {
      return {
        ok: false,
        error: "invalid_family",
        message: "模型系列仅支持 DeepSeek、Claude、GPT、Gemini 或 Other",
        status: 400,
      };
    }
    family = body.family as ModelFamily;
  }

  let protocols: ModelProtocol[] = existing?.protocols ?? ["chat"];
  if (body.protocols !== undefined) {
    if (!Array.isArray(body.protocols) || body.protocols.length === 0) {
      return { ok: false, error: "invalid_protocols", message: "protocols 必须为非空数组", status: 400 };
    }
    const clean: ModelProtocol[] = [];
    for (const p of body.protocols) {
      if (typeof p !== "string" || !VALID_MODEL_PROTOCOLS.has(p as ModelProtocol)) {
        return { ok: false, error: "invalid_protocols", message: "协议仅支持 chat、responses、messages", status: 400 };
      }
      if (!clean.includes(p as ModelProtocol)) clean.push(p as ModelProtocol);
    }
    protocols = clean;
  }

  let inputCnyPerM = existing?.inputCnyPerM ?? -1;
  if (body.inputCnyPerM !== undefined) {
    const v = parseNonNegativeNumber(body.inputCnyPerM, 100_000);
    if (v === null) return { ok: false, error: "invalid_input_price", message: "输入价格必须为非负数字", status: 400 };
    inputCnyPerM = v;
  }
  if (inputCnyPerM < 0) {
    return { ok: false, error: "invalid_input_price", message: "请填写有效的输入价格", status: 400 };
  }

  let outputCnyPerM = existing?.outputCnyPerM ?? -1;
  if (body.outputCnyPerM !== undefined) {
    const v = parseNonNegativeNumber(body.outputCnyPerM, 100_000);
    if (v === null) return { ok: false, error: "invalid_output_price", message: "输出价格必须为非负数字", status: 400 };
    outputCnyPerM = v;
  }
  if (outputCnyPerM < 0) {
    return { ok: false, error: "invalid_output_price", message: "请填写有效的输出价格", status: 400 };
  }

  let cacheReadCnyPerM: number | null = existing?.cacheReadCnyPerM ?? null;
  if ("cacheReadCnyPerM" in body) {
    if (body.cacheReadCnyPerM === null || body.cacheReadCnyPerM === "") {
      cacheReadCnyPerM = null;
    } else {
      const v = parseNonNegativeNumber(body.cacheReadCnyPerM, 100_000);
      if (v === null) return { ok: false, error: "invalid_cache_price", message: "缓存读取价格无效", status: 400 };
      cacheReadCnyPerM = v;
    }
  }

  let officialInputCnyPerM: number | null = existing?.officialInputCnyPerM ?? null;
  if ("officialInputCnyPerM" in body) {
    if (body.officialInputCnyPerM === null || body.officialInputCnyPerM === "") {
      officialInputCnyPerM = null;
    } else {
      const v = parseNonNegativeNumber(body.officialInputCnyPerM, 100_000);
      if (v === null) return { ok: false, error: "invalid_official_price", message: "官网输入参考价无效", status: 400 };
      officialInputCnyPerM = v;
    }
  }

  let contextWindow = existing?.contextWindow ?? 128000;
  if (body.contextWindow !== undefined) {
    const v = parseStrictInt(body.contextWindow, 1024, 10_000_000);
    if (v === null) return { ok: false, error: "invalid_context_window", message: "上下文窗口长度无效", status: 400 };
    contextWindow = v;
  }

  let enabled = existing?.enabled ?? true;
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      return { ok: false, error: "invalid_enabled", message: "enabled 必须为布尔值", status: 400 };
    }
    enabled = body.enabled;
  }

  let sortOrder = existing?.sortOrder ?? 100;
  if (body.sortOrder !== undefined) {
    const v = parseStrictInt(body.sortOrder, -9999, 99999);
    if (v === null) return { ok: false, error: "invalid_sort_order", message: "排序权重必须为整数", status: 400 };
    sortOrder = v;
  }

  let description = existing?.description ?? "";
  if (body.description !== undefined) {
    description = body.description === null ? "" : sanitizeText(body.description, 300);
  }

  await db
    .prepare(
      `INSERT INTO api_models (
         id, display_name, family, protocols_json,
         input_cny_per_m, output_cny_per_m, cache_read_cny_per_m,
         official_input_cny_per_m, context_window, enabled, sort_order,
         description, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         display_name = excluded.display_name,
         family = excluded.family,
         protocols_json = excluded.protocols_json,
         input_cny_per_m = excluded.input_cny_per_m,
         output_cny_per_m = excluded.output_cny_per_m,
         cache_read_cny_per_m = excluded.cache_read_cny_per_m,
         official_input_cny_per_m = excluded.official_input_cny_per_m,
         context_window = excluded.context_window,
         enabled = excluded.enabled,
         sort_order = excluded.sort_order,
         description = excluded.description,
         updated_at = datetime('now')`,
    )
    .bind(
      id,
      displayName,
      family,
      JSON.stringify(protocols),
      inputCnyPerM,
      outputCnyPerM,
      cacheReadCnyPerM,
      officialInputCnyPerM,
      contextWindow,
      enabled ? 1 : 0,
      sortOrder,
      description,
    )
    .run();

  const saved = await getModelById(db, id, { onlyEnabled: false });
  if (!saved) {
    throw new GatewayStoreError("model_upsert_failed", "保存模型配置失败", 503);
  }
  return { ok: true, model: saved };
}

// ================= UPSTREAM CHANNELS & ROUTING =================

function weightedShuffle<T extends { weight: number }>(items: T[]): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (pool.length > 0) {
    let totalWeight = 0;
    for (const item of pool) {
      totalWeight += Math.max(1, item.weight);
    }
    let pick = Math.random() * totalWeight;
    let chosenIdx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      pick -= Math.max(1, pool[i]!.weight);
      if (pick <= 0) {
        chosenIdx = i;
        break;
      }
    }
    out.push(pool.splice(chosenIdx, 1)[0]!);
  }
  return out;
}

export async function selectOrderedUpstreamChannels(
  db: D1Database,
  modelId: string,
  endpointProtocol: "openai" | "anthropic",
  nowMs = Date.now(),
): Promise<UpstreamChannelRuntime[]> {
  const res = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE status = 'active'
       ORDER BY priority ASC, id ASC`,
    )
    .all<UpstreamChannelDbRow>();

  const matching = (res.results ?? [])
    .map(mapUpstreamChannelRuntime)
    .filter((ch) => {
      const protoOk = ch.protocol === "both" || ch.protocol === endpointProtocol;
      if (!protoOk) return false;
      return ch.models.includes("*") || ch.models.includes(modelId);
    });

  if (matching.length <= 1) return matching;

  // Group by (isCoolingDown ? 1 : 0, priority) ascending, then weighted random shuffle among ties
  const grouped = new Map<string, { cool: number; priority: number; items: UpstreamChannelRuntime[] }>();
  for (const ch of matching) {
    const lastErrMs = parseSqliteUtcMs(ch.lastErrorAt);
    const isCoolingDown =
      ch.consecutiveFailures >= CHANNEL_COOLDOWN_FAILURES &&
      lastErrMs > 0 &&
      nowMs - lastErrMs < CHANNEL_COOLDOWN_MS;
    const cool = isCoolingDown ? 1 : 0;
    const groupKey = `${cool}|${ch.priority}`;
    let bucket = grouped.get(groupKey);
    if (!bucket) {
      bucket = { cool, priority: ch.priority, items: [] };
      grouped.set(groupKey, bucket);
    }
    bucket.items.push(ch);
  }

  const orderedBuckets = Array.from(grouped.values()).sort((a, b) => {
    if (a.cool !== b.cool) return a.cool - b.cool;
    return a.priority - b.priority;
  });

  const result: UpstreamChannelRuntime[] = [];
  for (const bucket of orderedBuckets) {
    if (bucket.items.length === 1) {
      result.push(bucket.items[0]!);
    } else {
      result.push(...weightedShuffle(bucket.items));
    }
  }
  return result;
}

export async function recordChannelSuccess(db: D1Database, channelId: number): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE api_upstream_channels
         SET consecutive_failures = 0,
             last_error_code = NULL,
             last_error_at = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND consecutive_failures > 0`,
      )
      .bind(channelId)
      .run();
  } catch {
    // Non-fatal telemetry update
  }
}

export async function recordChannelFailure(
  db: D1Database,
  channelId: number,
  errorCode: string,
): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE api_upstream_channels
         SET consecutive_failures = consecutive_failures + 1,
             last_error_code = ?,
             last_error_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(errorCode.slice(0, 64), channelId)
      .run();
  } catch {
    // Non-fatal telemetry update
  }
}

function validateChannelModelsInput(
  raw: unknown,
): { ok: true; models: string[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, message: "models 必须为模型 ID 数组（支持 * 通配）" };
  }
  if (raw.length > 200) {
    return { ok: false, message: "单渠道最多配置 200 个模型" };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, message: "models 元素必须为字符串" };
    }
    const id = item.trim();
    if (!id) continue;
    if (id !== "*" && !MODEL_ID_RE.test(id)) {
      return { ok: false, message: `渠道模型 ID 格式无效: ${id}` };
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return { ok: true, models: out };
}

function validateModelMappingInput(
  raw: unknown,
): { ok: true; mapping: Record<string, string> } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, mapping: {} };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "modelMapping 必须为键值对象" };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 200) {
    return { ok: false, message: "modelMapping 最多配置 200 项" };
  }
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    const key = k.trim();
    if (!key || !MODEL_ID_RE.test(key)) {
      return { ok: false, message: `modelMapping 键格式无效: ${k}` };
    }
    if (typeof v !== "string" || !v.trim() || v.trim().length > 120 || CONTROL_CHAR_RE.test(v)) {
      return { ok: false, message: `modelMapping 值格式无效: ${key}` };
    }
    out[key] = v.trim();
  }
  return { ok: true, mapping: out };
}

export async function listUpstreamChannelsForAdmin(
  db: D1Database,
): Promise<UpstreamChannelAdminView[]> {
  const res = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       ORDER BY priority ASC, id ASC`,
    )
    .all<UpstreamChannelDbRow>();
  return (res.results ?? []).map((row) => toAdminChannelView(mapUpstreamChannelRuntime(row)));
}

export async function upsertUpstreamChannel(
  db: D1Database,
  env: Env,
  rawInput: unknown,
): Promise<
  | { ok: true; channel: UpstreamChannelAdminView }
  | { ok: false; error: string; message: string; status: 400 | 503 }
> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const body = rawInput as Record<string, unknown>;
  const name = sanitizeText(body.name, 80);
  if (!name) {
    return { ok: false, error: "invalid_name", message: "请填写渠道名称", status: 400 };
  }

  const existingRow = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE name = ?
       LIMIT 1`,
    )
    .bind(name)
    .first<UpstreamChannelDbRow>();
  const existing = existingRow ? mapUpstreamChannelRuntime(existingRow) : null;

  let baseUrl = existing?.baseUrl ?? "";
  if (body.baseUrl !== undefined) {
    const normalized = normalizeSafeUpstreamBaseUrl(body.baseUrl);
    if (!normalized) {
      return {
        ok: false,
        error: "invalid_base_url",
        message: "上游 baseUrl 必须为合法公网 https:// 地址（禁止内网/IP/凭据/查询串/路径穿越）",
        status: 400,
      };
    }
    baseUrl = normalized;
  }
  if (!baseUrl) {
    return { ok: false, error: "invalid_base_url", message: "请填写合法公网 https:// baseUrl", status: 400 };
  }

  let protocol: UpstreamProtocol = existing?.protocol ?? "openai";
  if (body.protocol !== undefined) {
    if (typeof body.protocol !== "string" || !VALID_UPSTREAM_PROTOCOLS.has(body.protocol as UpstreamProtocol)) {
      return { ok: false, error: "invalid_protocol", message: "protocol 仅支持 openai、anthropic 或 both", status: 400 };
    }
    protocol = body.protocol as UpstreamProtocol;
  }

  let apiKeyEnc = existing?.apiKeyEnc ?? "";
  if (body.apiKey !== undefined && body.apiKey !== null && String(body.apiKey).trim() !== "") {
    try {
      apiKeyEnc = await encryptUpstreamApiKey(String(body.apiKey), env);
    } catch (err) {
      if (err instanceof GatewayStoreError) {
        return {
          ok: false,
          error: err.code,
          message: err.message,
          status: err.status === 503 ? 503 : 400,
        };
      }
      throw err;
    }
  }
  if (!apiKeyEnc) {
    return { ok: false, error: "missing_api_key", message: "新建渠道必须提供 apiKey 或 env: 密钥引用", status: 400 };
  }

  let models = existing?.models ?? [];
  if (body.models !== undefined) {
    const mRes = validateChannelModelsInput(body.models);
    if (!mRes.ok) return { ok: false, error: "invalid_models", message: mRes.message, status: 400 };
    models = mRes.models;
  }

  let modelMapping = existing?.modelMapping ?? {};
  if (body.modelMapping !== undefined) {
    const mmRes = validateModelMappingInput(body.modelMapping);
    if (!mmRes.ok) return { ok: false, error: "invalid_model_mapping", message: mmRes.message, status: 400 };
    modelMapping = mmRes.mapping;
  }

  let priority = existing?.priority ?? 10;
  if (body.priority !== undefined) {
    const v = parseStrictInt(body.priority, -9999, 99999);
    if (v === null) return { ok: false, error: "invalid_priority", message: "priority 必须为整数", status: 400 };
    priority = v;
  }

  let weight = existing?.weight ?? 100;
  if (body.weight !== undefined) {
    const v = parseStrictInt(body.weight, 1, 10000);
    if (v === null) return { ok: false, error: "invalid_weight", message: "weight 必须为 1..10000 的整数", status: 400 };
    weight = v;
  }

  let status: UpstreamChannelStatus = existing?.status ?? "active";
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !VALID_CHANNEL_STATUSES.has(body.status as UpstreamChannelStatus)) {
      return { ok: false, error: "invalid_status", message: "status 仅支持 active、paused 或 degraded", status: 400 };
    }
    status = body.status as UpstreamChannelStatus;
  }

  let timeoutMs = existing?.timeoutMs ?? 60_000;
  if (body.timeoutMs !== undefined) {
    const v = parseStrictInt(body.timeoutMs, 1000, 300_000);
    if (v === null) return { ok: false, error: "invalid_timeout_ms", message: "timeoutMs 需在 1000..300000 之间", status: 400 };
    timeoutMs = v;
  }

  let notes = existing?.notes ?? "";
  if (body.notes !== undefined) {
    notes = body.notes === null ? "" : sanitizeText(body.notes, 400);
  }

  await db
    .prepare(
      `INSERT INTO api_upstream_channels (
         name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
         priority, weight, status, timeout_ms, notes, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(name) DO UPDATE SET
         base_url = excluded.base_url,
         protocol = excluded.protocol,
         api_key_enc = excluded.api_key_enc,
         models_json = excluded.models_json,
         model_mapping_json = excluded.model_mapping_json,
         priority = excluded.priority,
         weight = excluded.weight,
         status = excluded.status,
         timeout_ms = excluded.timeout_ms,
         notes = excluded.notes,
         updated_at = datetime('now')`,
    )
    .bind(
      name,
      baseUrl,
      protocol,
      apiKeyEnc,
      JSON.stringify(models),
      JSON.stringify(modelMapping),
      priority,
      weight,
      status,
      timeoutMs,
      notes,
    )
    .run();

  const saved = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE name = ?
       LIMIT 1`,
    )
    .bind(name)
    .first<UpstreamChannelDbRow>();

  if (!saved) {
    return { ok: false, error: "channel_save_failed", message: "保存上游渠道失败", status: 503 };
  }
  return { ok: true, channel: toAdminChannelView(mapUpstreamChannelRuntime(saved)) };
}

export async function patchUpstreamChannel(
  db: D1Database,
  env: Env,
  id: number,
  rawInput: unknown,
): Promise<
  | { ok: true; channel: UpstreamChannelAdminView }
  | { ok: false; error: string; message: string; status: 400 | 404 | 503 }
> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const existingRow = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(id)
    .first<UpstreamChannelDbRow>();

  if (!existingRow) {
    return { ok: false, error: "channel_not_found", message: "未找到该上游渠道", status: 404 };
  }

  const existing = mapUpstreamChannelRuntime(existingRow);
  const body = rawInput as Record<string, unknown>;

  let nextName = existing.name;
  if (body.name !== undefined) {
    const clean = sanitizeText(body.name, 80);
    if (!clean) return { ok: false, error: "invalid_name", message: "渠道名称不能为空", status: 400 };
    nextName = clean;
  }

  let nextBaseUrl = existing.baseUrl;
  if (body.baseUrl !== undefined) {
    const normalized = normalizeSafeUpstreamBaseUrl(body.baseUrl);
    if (!normalized) {
      return { ok: false, error: "invalid_base_url", message: "上游 baseUrl 不符合安全公网 https:// 要求", status: 400 };
    }
    nextBaseUrl = normalized;
  }

  let nextProtocol = existing.protocol;
  if (body.protocol !== undefined) {
    if (typeof body.protocol !== "string" || !VALID_UPSTREAM_PROTOCOLS.has(body.protocol as UpstreamProtocol)) {
      return { ok: false, error: "invalid_protocol", message: "protocol 仅支持 openai、anthropic 或 both", status: 400 };
    }
    nextProtocol = body.protocol as UpstreamProtocol;
  }

  let nextApiKeyEnc = existing.apiKeyEnc;
  if (body.apiKey !== undefined && body.apiKey !== null && String(body.apiKey).trim() !== "") {
    try {
      nextApiKeyEnc = await encryptUpstreamApiKey(String(body.apiKey), env);
    } catch (err) {
      if (err instanceof GatewayStoreError) {
        return {
          ok: false,
          error: err.code,
          message: err.message,
          status: err.status === 503 ? 503 : 400,
        };
      }
      throw err;
    }
  }

  let nextModels = existing.models;
  if (body.models !== undefined) {
    const mRes = validateChannelModelsInput(body.models);
    if (!mRes.ok) return { ok: false, error: "invalid_models", message: mRes.message, status: 400 };
    nextModels = mRes.models;
  }

  let nextModelMapping = existing.modelMapping;
  if (body.modelMapping !== undefined) {
    const mmRes = validateModelMappingInput(body.modelMapping);
    if (!mmRes.ok) return { ok: false, error: "invalid_model_mapping", message: mmRes.message, status: 400 };
    nextModelMapping = mmRes.mapping;
  }

  let nextPriority = existing.priority;
  if (body.priority !== undefined) {
    const v = parseStrictInt(body.priority, -9999, 99999);
    if (v === null) return { ok: false, error: "invalid_priority", message: "priority 必须为整数", status: 400 };
    nextPriority = v;
  }

  let nextWeight = existing.weight;
  if (body.weight !== undefined) {
    const v = parseStrictInt(body.weight, 1, 10000);
    if (v === null) return { ok: false, error: "invalid_weight", message: "weight 必须为 1..10000 的整数", status: 400 };
    nextWeight = v;
  }

  let nextStatus = existing.status;
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !VALID_CHANNEL_STATUSES.has(body.status as UpstreamChannelStatus)) {
      return { ok: false, error: "invalid_status", message: "status 仅支持 active、paused 或 degraded", status: 400 };
    }
    nextStatus = body.status as UpstreamChannelStatus;
  }

  let nextTimeoutMs = existing.timeoutMs;
  if (body.timeoutMs !== undefined) {
    const v = parseStrictInt(body.timeoutMs, 1000, 300_000);
    if (v === null) return { ok: false, error: "invalid_timeout_ms", message: "timeoutMs 需在 1000..300000 之间", status: 400 };
    nextTimeoutMs = v;
  }

  let nextNotes = existing.notes;
  if (body.notes !== undefined) {
    nextNotes = body.notes === null ? "" : sanitizeText(body.notes, 400);
  }

  const resetFailures = body.resetFailures === true;

  try {
    await db
      .prepare(
        `UPDATE api_upstream_channels
         SET name = ?,
             base_url = ?,
             protocol = ?,
             api_key_enc = ?,
             models_json = ?,
             model_mapping_json = ?,
             priority = ?,
             weight = ?,
             status = ?,
             timeout_ms = ?,
             notes = ?,
             consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END,
             last_error_code = CASE WHEN ? = 1 THEN NULL ELSE last_error_code END,
             last_error_at = CASE WHEN ? = 1 THEN NULL ELSE last_error_at END,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(
        nextName,
        nextBaseUrl,
        nextProtocol,
        nextApiKeyEnc,
        JSON.stringify(nextModels),
        JSON.stringify(nextModelMapping),
        nextPriority,
        nextWeight,
        nextStatus,
        nextTimeoutMs,
        nextNotes,
        resetFailures ? 1 : 0,
        resetFailures ? 1 : 0,
        resetFailures ? 1 : 0,
        id,
      )
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? "");
    if (/UNIQUE constraint failed/i.test(msg)) {
      return { ok: false, error: "channel_name_conflict", message: "渠道名称已存在", status: 400 };
    }
    throw err;
  }

  const updated = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures,
              last_error_code, last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(id)
    .first<UpstreamChannelDbRow>();

  if (!updated) {
    return { ok: false, error: "channel_not_found", message: "未找到该上游渠道", status: 404 };
  }
  return { ok: true, channel: toAdminChannelView(mapUpstreamChannelRuntime(updated)) };
}

export async function deleteUpstreamChannel(db: D1Database, id: number): Promise<boolean> {
  const res = await db
    .prepare("DELETE FROM api_upstream_channels WHERE id = ?")
    .bind(id)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

// ================= REDEMPTION CODES (ADMIN) =================

function generateRedemptionCode(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars: string[] = [];
  for (let i = 0; i < 12; i++) {
    chars.push(CODE_ALPHABET[(bytes[i] ?? 0) % CODE_ALPHABET.length]!);
  }
  return `RP-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

export async function mintRedemptionCodes(
  db: D1Database,
  createdBy: string,
  rawInput: unknown,
): Promise<
  | {
      ok: true;
      count: number;
      amountMicro: number;
      amountCny: number;
      batchNote: string;
      expiresAt: string | null;
      codes: string[];
    }
  | { ok: false; error: string; message: string; status: 400 }
> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const body = rawInput as Record<string, unknown>;
  const count = body.count === undefined ? 1 : parseStrictInt(body.count, 1, 100);
  if (count === null) {
    return { ok: false, error: "invalid_count", message: "count 必须为 1..100 的整数", status: 400 };
  }

  const amtRes = parseAmountMicroFromInput(body, {
    minMicro: MIN_KEY_QUOTA_MICRO,
    maxMicro: 100_000_000_000, // ¥100,000
  });
  if (!amtRes.ok) {
    return { ok: false, error: "invalid_amount", message: amtRes.message, status: 400 };
  }

  const batchNote = sanitizeText(body.batchNote, 200);
  const expRes = normalizeOptionalExpiresAt(body.expiresAt);
  if (!expRes.ok) {
    return { ok: false, error: "invalid_expires_at", message: "expiresAt 时间格式无效", status: 400 };
  }

  const codes: string[] = [];
  const creator = sanitizeText(createdBy, 64) || "admin";
  const stmts: D1PreparedStatement[] = [];

  for (let i = 0; i < count; i++) {
    const code = generateRedemptionCode();
    const codeHash = await sha256Hex(code);
    const codeHint = `${code.slice(0, 7)}...${code.slice(-4)}`;
    stmts.push(
      db
        .prepare(
          `INSERT INTO api_redemption_codes (
             code_hash, code_hint, amount_micro, batch_note, status, expires_at, created_by
           ) VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        )
        .bind(codeHash, codeHint, amtRes.micro, batchNote, expRes.value, creator),
    );
    codes.push(code);
  }

  await db.batch(stmts);

  return {
    ok: true,
    count: codes.length,
    amountMicro: amtRes.micro,
    amountCny: microToCny(amtRes.micro),
    batchNote,
    expiresAt: expRes.value,
    codes,
  };
}

export async function listRedemptionCodesForAdmin(
  db: D1Database,
  opts?: { status?: string; limit?: number },
): Promise<RedemptionCodeAdminItem[]> {
  const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 100)));
  const rawStatus = (opts?.status || "").trim().toLowerCase();
  const useStatus = VALID_CODE_STATUSES.has(rawStatus as RedemptionCodeStatus) ? rawStatus : null;

  const stmt = useStatus
    ? db
        .prepare(
          `SELECT code_hint, amount_micro, batch_note, status, redeemed_by,
                  redeemed_at, expires_at, created_by, created_at
           FROM api_redemption_codes
           WHERE status = ?
           ORDER BY created_at DESC, code_hint ASC
           LIMIT ?`,
        )
        .bind(useStatus, limit)
    : db
        .prepare(
          `SELECT code_hint, amount_micro, batch_note, status, redeemed_by,
                  redeemed_at, expires_at, created_by, created_at
           FROM api_redemption_codes
           ORDER BY created_at DESC, code_hint ASC
           LIMIT ?`,
        )
        .bind(limit);

  const res = await stmt.all<RedemptionCodeDbRow>();
  return (res.results ?? []).map((r) => {
    const amountMicro = Math.max(0, Math.trunc(Number(r.amount_micro) || 0));
    const status: RedemptionCodeStatus =
      r.status === "redeemed" ? "redeemed" : r.status === "revoked" ? "revoked" : "active";
    return {
      codeHint: r.code_hint,
      amountMicro,
      amountCny: microToCny(amountMicro),
      batchNote: r.batch_note ?? "",
      status,
      redeemedBy: r.redeemed_by ?? null,
      redeemedAt: r.redeemed_at ?? null,
      expiresAt: r.expires_at ?? null,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  });
}

// ================= USER USAGE & LEDGER (STRICTLY ZERO CHANNEL LEAK) =================

export async function listUserUsageLogs(
  db: D1Database,
  username: string,
  limit = 50,
): Promise<UsageLogPublicItem[]> {
  const uname = normalizeUsername(username);
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const res = await db
    .prepare(
      `SELECT id, request_id, username, key_id, model_id, endpoint,
              prompt_tokens, completion_tokens, cached_tokens, cost_micro,
              latency_ms, http_status, error_code, created_at
       FROM api_usage_logs
       WHERE username = ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .bind(uname, safeLimit)
    .all<UsageLogDbRow>();

  return (res.results ?? []).map((r) => {
    const costMicro = Math.max(0, Math.trunc(Number(r.cost_micro) || 0));
    return {
      id: Number(r.id),
      requestId: r.request_id,
      keyId: Number(r.key_id),
      modelId: r.model_id,
      endpoint: r.endpoint,
      promptTokens: Math.max(0, Math.trunc(Number(r.prompt_tokens) || 0)),
      completionTokens: Math.max(0, Math.trunc(Number(r.completion_tokens) || 0)),
      cachedTokens: Math.max(0, Math.trunc(Number(r.cached_tokens) || 0)),
      costMicro,
      costCny: microToCny(costMicro),
      latencyMs: Math.max(0, Math.trunc(Number(r.latency_ms) || 0)),
      httpStatus: Math.trunc(Number(r.http_status) || 200),
      errorCode: r.error_code ?? null,
      createdAt: r.created_at,
    };
  });
}

export async function listUserLedger(
  db: D1Database,
  username: string,
  limit = 30,
): Promise<WalletLedgerItem[]> {
  const uname = normalizeUsername(username);
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const res = await db
    .prepare(
      `SELECT id, username, kind, delta_micro, balance_after_micro, ref_id, note, created_at
       FROM api_wallet_ledger
       WHERE username = ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .bind(uname, safeLimit)
    .all<WalletLedgerDbRow>();

  return (res.results ?? []).map((r) => {
    const deltaMicro = Math.trunc(Number(r.delta_micro) || 0);
    const balanceAfterMicro = Math.max(0, Math.trunc(Number(r.balance_after_micro) || 0));
    return {
      id: Number(r.id),
      kind: r.kind as LedgerKind,
      deltaMicro,
      deltaCny: microToCny(deltaMicro),
      balanceAfterMicro,
      balanceAfterCny: microToCny(balanceAfterMicro),
      refId: r.ref_id ?? null,
      note: r.note ?? "",
      createdAt: r.created_at,
    };
  });
}
