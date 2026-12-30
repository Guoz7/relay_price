import type { Env } from "../env.js";
import { isSafePublicHttpsOrigin } from "./direct-providers.js";

export const MICRO_PER_CNY = 1_000_000;
export const MIN_HOLD_MICRO = 1_000; // ¥0.001 minimum entry hold
export const MAX_OUTPUT_BOUNDED_HOLD_MICRO = 500_000; // ¥0.50 cap on output-driven hold
export const MAX_CONCURRENT_PAID_HELD_ORDERS = 5; // Prevent single-user low-balance concurrent overdraft & upstream flooding
export const MAX_ACTIVE_KEYS_PER_USER = 20;
export const MIN_KEY_QUOTA_MICRO = 10_000; // ¥0.01
export const MAX_KEY_QUOTA_MICRO = 1_000_000_000_000; // ¥1,000,000
export const MAX_TOKEN_NAME_BYTES = 50;
export const CHANNEL_COOLDOWN_FAILURES = 3;
export const CHANNEL_COOLDOWN_MS = 60_000;
export const CIRCUIT_WINDOW_MS = 300_000; // 5-minute sliding window
export const CIRCUIT_BASE_OPEN_MS = 60_000; // 60s initial cooldown
export const CIRCUIT_MAX_OPEN_MS = 900_000; // 15m exponential backoff cap
export const CIRCUIT_HALF_OPEN_LEASE_MS = 30_000; // 30s single-probe lease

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
export type ModelFamily =
  | "DeepSeek"
  | "Claude"
  | "GPT"
  | "Gemini"
  | "Qwen"
  | "GLM"
  | "Kimi"
  | "MiniMax"
  | "Grok"
  | "Doubao"
  | "Llama"
  | "Mistral"
  | "Other";
export type ModelSupplyStatus = "available" | "recruiting";
export type ModelProtocol = "chat" | "responses" | "messages";
export type UpstreamProtocol = "openai" | "anthropic" | "both";
export type UpstreamChannelStatus = "active" | "paused" | "degraded";
export type RoutingProfile = "balanced" | "verified" | "economy" | "stable" | "fast";
export type ChannelQualityTier = "verified" | "standard" | "economy";
export type HealthEventOutcome = "ok" | "attributable_fail" | "client_error";
export type CircuitState = "closed" | "open" | "half_open";

const CORE_DB_FAMILIES = new Set<string>(["DeepSeek", "Claude", "GPT", "Gemini", "Other"]);
const VALID_FAMILIES = new Set<ModelFamily>([
  "DeepSeek",
  "Claude",
  "GPT",
  "Gemini",
  "Qwen",
  "GLM",
  "Kimi",
  "MiniMax",
  "Grok",
  "Doubao",
  "Llama",
  "Mistral",
  "Other",
]);
const VALID_MODEL_PROTOCOLS = new Set<ModelProtocol>(["chat", "responses", "messages"]);
const VALID_UPSTREAM_PROTOCOLS = new Set<UpstreamProtocol>(["openai", "anthropic", "both"]);
const VALID_CHANNEL_STATUSES = new Set<UpstreamChannelStatus>(["active", "paused", "degraded"]);
const VALID_KEY_MUTATION_STATUSES = new Set<"active" | "disabled">(["active", "disabled"]);
const VALID_CODE_STATUSES = new Set<RedemptionCodeStatus>(["active", "redeemed", "revoked"]);
const VALID_ROUTING_PROFILES = new Set<RoutingProfile>([
  "balanced",
  "verified",
  "economy",
  "stable",
  "fast",
]);
const VALID_QUALITY_TIERS = new Set<ChannelQualityTier>(["verified", "standard", "economy"]);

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
  routingProfile: RoutingProfile;
  maxPriceMultiplier: number | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiModelLongContextTier {
  thresholdTokens: number;
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  cacheWriteCnyPerM: number | null;
}

export type GatewayModelHeartbeatBucket = "ok" | "slow" | "fail";

export interface GatewayModelTelemetryPublic {
  calls24h: number;
  successRate24hPct: number | null;
  avgTtftMs24h: number | null;
  cacheHitRate7dPct: number | null;
  recentBuckets: GatewayModelHeartbeatBucket[];
  activeRouteCount: number;
}

export interface ApiModel {
  id: string;
  displayName: string;
  family: ModelFamily;
  protocols: ModelProtocol[];
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  cacheWriteCnyPerM: number | null;
  officialInputCnyPerM: number | null;
  officialOutputCnyPerM: number | null;
  longContextTier?: ApiModelLongContextTier | null;
  supplyStatus?: ModelSupplyStatus;
  recruitNote?: string | null;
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
  supplierSlug: string;
  qualityTier: ChannelQualityTier;
  costInputMicro: number | null;
  costOutputMicro: number | null;
  costCacheReadMicro: number | null;
  costCacheWriteMicro: number | null;
  observedTtftMs: number | null;
  observedCacheHitBps: number | null;
  isHalfOpenProbe?: boolean;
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
  supplierSlug: string;
  qualityTier: ChannelQualityTier;
  costInputCnyPerM: number | null;
  costOutputCnyPerM: number | null;
  costCacheReadCnyPerM: number | null;
  costCacheWriteCnyPerM: number | null;
  observedTtftMs: number | null;
  observedCacheHitBps: number | null;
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
  cacheWriteTokens: number;
  isFreeTrial: boolean;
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
  cacheWriteTokens?: number;
}

export interface HoldOrderContext {
  requestId: string;
  modelId: string;
  endpoint: string;
  routingProfile?: RoutingProfile;
  /** Optional upper target budget (micro CNY) to exclusively reserve up to available wallet/key funds. */
  desiredHoldMicro?: number;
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
  purchaseMicro?: number | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  isFreeTrial?: boolean;
  freeCampaignId?: string | null;
  bjDay?: string | null;
  routingProfile?: RoutingProfile;
  latencyMs: number;
  httpStatus: number;
  errorCode: string | null;
}

export interface GatewayAttemptInput {
  requestId: string;
  seq: number;
  channelId: number;
  result: string;
  httpStatus: number | null;
  errorCode: string | null;
  ttftMs: number | null;
  latencyMs: number;
  purchaseMicro: number | null;
}

export interface HealthEventInput {
  channelId: number;
  modelId: string;
  protocol: "openai" | "anthropic";
  username: string;
  ipCluster: string;
  outcome: HealthEventOutcome;
  errorCode?: string | null;
  ttftMs?: number | null;
  latencyMs?: number;
  isHalfOpenProbe?: boolean;
  nowMs?: number;
}

export interface GatewayFreeCampaignPublic {
  id: string;
  modelId: string;
  modelDisplayName: string;
  displayTitle: string;
  dailyCalls: number;
  dailyTokens: number;
  remainingPercent: number;
  resetNote: string;
  endsAt: string;
}

export interface GatewayFreeQuotaView {
  bjDay: string;
  campaign: GatewayFreeCampaignPublic | null;
  dailyCallsUsed: number;
  dailyCallsRemaining: number;
  dailyAttemptsUsed: number;
  dailyAttemptsLimit: number;
  dailyTokensUsed: number;
  dailyTokensLimit: number;
  bonusTokensRemaining: number;
  hasActiveKey: boolean;
}

export interface GatewayApiEndpoint {
  id: string;
  label: string;
  baseUrl: string;
  rootUrl: string;
  recommended?: boolean;
}

export interface GatewayPublicStatus {
  overall: "healthy" | "degraded";
  updatedAt: string;
  successRate24hPct: number | null;
  avgTtftMs24h: number | null;
  activeModelCount: number;
  endpoints: GatewayApiEndpoint[];
}

export interface AdminEconomicsWindow {
  orderCount: number;
  settledCount: number;
  freeTrialCount: number;
  revenueMicro: number;
  revenueCny: number;
  purchaseCostMicro: number;
  purchaseCostCny: number;
  grossMarginMicro: number;
  grossMarginCny: number;
  unpricedRevenueMicro?: number;
  unpricedRevenueCny?: number;
  freeTrialCostMicro: number;
  freeTrialCostCny: number;
}

export interface AdminChannelEconomicsHealth {
  channelId: number;
  name: string;
  supplierSlug: string;
  qualityTier: ChannelQualityTier;
  status: UpstreamChannelStatus;
  requests24h: number;
  ok24h: number;
  fail24h: number;
  successRate24hPct: number | null;
  avgTtftMs24h: number | null;
  openCircuits: number;
  revenueMicro24h: number;
  purchaseCostMicro24h: number;
  grossMarginMicro24h: number;
  unpricedRevenueMicro24h?: number;
}

export interface AdminGatewayEconomicsReport {
  window24h: AdminEconomicsWindow;
  window7d: AdminEconomicsWindow;
  channels: AdminChannelEconomicsHealth[];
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
  routing_profile?: string | null;
  max_price_multiplier?: number | null;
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
  cache_write_cny_per_m?: number | null;
  official_input_cny_per_m: number | null;
  official_output_cny_per_m?: number | null;
  tier_threshold_tokens?: number | null;
  tier_long_input_cny_per_m?: number | null;
  tier_long_output_cny_per_m?: number | null;
  tier_long_cache_read_cny_per_m?: number | null;
  tier_long_cache_write_cny_per_m?: number | null;
  supply_vendor_family?: string | null;
  supply_status?: string | null;
  supply_recruit_note?: string | null;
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
  supplier_slug?: string | null;
  quality_tier?: string | null;
  cost_input_micro?: number | null;
  cost_output_micro?: number | null;
  cost_cache_read_micro?: number | null;
  cost_cache_write_micro?: number | null;
  observed_ttft_ms?: number | null;
  observed_cache_hit_bps?: number | null;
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
  cache_write_tokens?: number | null;
  is_free_trial?: number | null;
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

// ================= PRICING & COST CALCULATION (EXACT BIGINT 4-PRICE) =================

export function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no such table|SQLITE_ERROR.*no such table/i.test(msg);
}

export function getBeijingDayString(nowMs = Date.now()): string {
  const bj = new Date(nowMs + 8 * 3600_000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, "0");
  const d = String(bj.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function cnyPerMToMicroRateBigInt(cnyPerM: number): bigint {
  if (!Number.isFinite(cnyPerM) || cnyPerM <= 0) return 0n;
  return BigInt(Math.round(cnyPerM * MICRO_PER_CNY));
}

function ceilDivNanoToMicro(totalNano: bigint): number {
  if (totalNano <= 0n) return 0;
  const micro = (totalNano + 999_999n) / 1_000_000n;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  return Number(micro > maxSafe ? maxSafe : micro);
}

function splitFourBucketTokens(usage: TokenUsageCounts): {
  uncachedInput: bigint;
  cachedRead: bigint;
  cacheWrite: bigint;
  completion: bigint;
} {
  const prompt = BigInt(
    Math.max(0, Math.floor(Number.isFinite(usage.promptTokens) ? usage.promptTokens : 0)),
  );
  const completion = BigInt(
    Math.max(0, Math.floor(Number.isFinite(usage.completionTokens) ? usage.completionTokens : 0)),
  );
  const rawCached = BigInt(
    Math.max(0, Math.floor(Number.isFinite(usage.cachedTokens ?? 0) ? (usage.cachedTokens ?? 0) : 0)),
  );
  const rawCacheWrite = BigInt(
    Math.max(
      0,
      Math.floor(Number.isFinite(usage.cacheWriteTokens ?? 0) ? (usage.cacheWriteTokens ?? 0) : 0),
    ),
  );
  const cachedRead = rawCached > prompt ? prompt : rawCached;
  const remAfterRead = prompt - cachedRead;
  const cacheWrite = rawCacheWrite > remAfterRead ? remAfterRead : rawCacheWrite;
  const uncachedInput = remAfterRead - cacheWrite;
  return { uncachedInput, cachedRead, cacheWrite, completion };
}

export type BillableModelPricing = Pick<
  ApiModel,
  "inputCnyPerM" | "outputCnyPerM" | "cacheReadCnyPerM"
> & {
  cacheWriteCnyPerM?: number | null;
  longContextTier?: ApiModelLongContextTier | null;
};

export function resolveEffectiveModelRates(
  model: BillableModelPricing,
  promptTokens: number,
): {
  inputCnyPerM: number;
  outputCnyPerM: number;
  cacheReadCnyPerM: number | null;
  cacheWriteCnyPerM: number | null;
} {
  const tier = model.longContextTier;
  if (
    tier &&
    Number.isFinite(tier.thresholdTokens) &&
    tier.thresholdTokens > 0 &&
    promptTokens > tier.thresholdTokens
  ) {
    return {
      inputCnyPerM: tier.inputCnyPerM,
      outputCnyPerM: tier.outputCnyPerM,
      cacheReadCnyPerM: tier.cacheReadCnyPerM,
      cacheWriteCnyPerM: tier.cacheWriteCnyPerM,
    };
  }
  return {
    inputCnyPerM: model.inputCnyPerM,
    outputCnyPerM: model.outputCnyPerM,
    cacheReadCnyPerM: model.cacheReadCnyPerM,
    cacheWriteCnyPerM: model.cacheWriteCnyPerM ?? null,
  };
}

/**
 * Exact BigInt 4-price integer micro_cny token billing (with optional long-context tier switching).
 * Each price in CNY/1M tokens is scaled to integer micro_cny/1M tokens (exact for up to 6 decimals),
 * multiplied by exact token counts in BigInt, summed, and ceiling-divided by 1,000,000n.
 * Zero IEEE-754 floating-point drift.
 */
export function calculateTokenCostMicro(
  model: BillableModelPricing,
  usage: TokenUsageCounts,
): number {
  const { uncachedInput, cachedRead, cacheWrite, completion } = splitFourBucketTokens(usage);
  const effective = resolveEffectiveModelRates(
    model,
    Math.max(0, Math.floor(Number.isFinite(usage.promptTokens) ? usage.promptTokens : 0)),
  );
  const inputRate = cnyPerMToMicroRateBigInt(effective.inputCnyPerM);
  const outputRate = cnyPerMToMicroRateBigInt(effective.outputCnyPerM);
  const cacheReadRate =
    effective.cacheReadCnyPerM !== null && Number.isFinite(effective.cacheReadCnyPerM)
      ? cnyPerMToMicroRateBigInt(effective.cacheReadCnyPerM)
      : inputRate;
  const cacheWriteRate =
    effective.cacheWriteCnyPerM !== null &&
    effective.cacheWriteCnyPerM !== undefined &&
    Number.isFinite(effective.cacheWriteCnyPerM)
      ? cnyPerMToMicroRateBigInt(effective.cacheWriteCnyPerM)
      : inputRate;

  const totalNano =
    uncachedInput * inputRate +
    cachedRead * cacheReadRate +
    cacheWrite * cacheWriteRate +
    completion * outputRate;
  return ceilDivNanoToMicro(totalNano);
}

/**
 * Exact BigInt 4-price upstream purchase cost calculation.
 * Returns `null` when the channel has no configured purchase cost rates.
 */
export function calculatePurchaseCostMicro(
  channel:
    | Pick<
        UpstreamChannelRuntime,
        "costInputMicro" | "costOutputMicro" | "costCacheReadMicro" | "costCacheWriteMicro"
      >
    | null
    | undefined,
  usage: TokenUsageCounts,
): number | null {
  if (!channel) return null;
  if (channel.costInputMicro === null && channel.costOutputMicro === null) {
    return null;
  }
  const { uncachedInput, cachedRead, cacheWrite, completion } = splitFourBucketTokens(usage);
  const inputRate = BigInt(Math.max(0, Math.trunc(channel.costInputMicro ?? 0)));
  const outputRate = BigInt(Math.max(0, Math.trunc(channel.costOutputMicro ?? 0)));
  const cacheReadRate = BigInt(
    Math.max(0, Math.trunc(channel.costCacheReadMicro ?? channel.costInputMicro ?? 0)),
  );
  const cacheWriteRate = BigInt(
    Math.max(0, Math.trunc(channel.costCacheWriteMicro ?? channel.costInputMicro ?? 0)),
  );

  const totalNano =
    uncachedInput * inputRate +
    cachedRead * cacheReadRate +
    cacheWrite * cacheWriteRate +
    completion * outputRate;
  return ceilDivNanoToMicro(totalNano);
}

function estimateSerializedCharLen(val: unknown, depth = 0, cap = 50_000_000): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === "string") return Math.min(val.length, cap);
  if (typeof val === "number" || typeof val === "boolean") return 4;
  if (depth >= 16) {
    try {
      const serialized = JSON.stringify(val);
      return Math.min(cap, serialized ? serialized.length : 0);
    } catch {
      return cap;
    }
  }
  let total = 2;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      total += estimateSerializedCharLen(val[i], depth + 1, cap - total) + 1;
      if (total >= cap) return cap;
    }
    return total;
  }
  if (typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
      const [k, v] = entries[i]!;
      total += k.length + 3 + estimateSerializedCharLen(v, depth + 1, cap - total);
      if (total >= cap) return cap;
    }
    return total;
  }
  return 0;
}

export function estimatePromptTokensFromBody(body: Record<string, unknown>): number {
  let promptCharLen = 0;
  let sawPromptField = false;
  for (const field of ["messages", "input", "system", "instructions", "tools", "prompt"] as const) {
    if (body[field] !== undefined && body[field] !== null) {
      sawPromptField = true;
      promptCharLen += estimateSerializedCharLen(body[field]);
    }
  }
  if (!sawPromptField) {
    promptCharLen = estimateSerializedCharLen(body);
  }
  return Math.max(1, Math.ceil(promptCharLen / 3));
}

/**
 * Dynamic bounded entry hold using exact BigInt math.
 * - Estimates prompt tokens from serialized input (`Math.ceil(promptCharLen / 3)`)
 * - Accounts for `max_tokens` / `max_completion_tokens` / `max_output_tokens` AND Anthropic `thinking.budget_tokens`
 * - Bounds output tokens to `Math.min(requestedMaxTokens || 256, 8192)`
 * - Floors at `MIN_HOLD_MICRO` (¥0.001) and caps output-driven hold at `MAX_OUTPUT_BOUNDED_HOLD_MICRO` (¥0.50),
 *   while allowing very large prompts to reserve up to their estimated input cost.
 */
export function estimateRequestHoldMicro(
  model: BillableModelPricing,
  body: Record<string, unknown>,
): number {
  const estPromptTokens = estimatePromptTokensFromBody(body);

  const rawMaxOut =
    body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens;
  let requestedMaxTokens = 0;
  if (typeof rawMaxOut === "number" && Number.isFinite(rawMaxOut) && rawMaxOut > 0) {
    requestedMaxTokens = Math.floor(rawMaxOut);
  } else if (typeof rawMaxOut === "string" && /^\d+$/.test(rawMaxOut.trim())) {
    requestedMaxTokens = Number(rawMaxOut.trim());
  }

  // Include Anthropic extended thinking budget_tokens so thinking output cannot bypass entry hold
  if (body.thinking && typeof body.thinking === "object" && !Array.isArray(body.thinking)) {
    const rawBudget = (body.thinking as Record<string, unknown>).budget_tokens;
    if (typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget > 0) {
      requestedMaxTokens = Math.max(requestedMaxTokens, Math.floor(rawBudget));
    } else if (typeof rawBudget === "string" && /^\d+$/.test(rawBudget.trim())) {
      requestedMaxTokens = Math.max(requestedMaxTokens, Number(rawBudget.trim()));
    }
  }

  const boundedOutTokens = Math.min(requestedMaxTokens > 0 ? requestedMaxTokens : 256, 8192);
  const effectiveForHold = resolveEffectiveModelRates(model, estPromptTokens);

  const estInputMicro = calculateTokenCostMicro(effectiveForHold, {
    promptTokens: estPromptTokens,
    completionTokens: 0,
  });
  const estOutputMicro = calculateTokenCostMicro(effectiveForHold, {
    promptTokens: 0,
    completionTokens: boundedOutTokens,
  });
  const estTotalMicro = estInputMicro + estOutputMicro;
  const holdCeiling = Math.max(MAX_OUTPUT_BOUNDED_HOLD_MICRO, estInputMicro);
  return Math.max(MIN_HOLD_MICRO, Math.min(estTotalMicro, holdCeiling));
}

export function buildGatewayApiEndpoints(
  env: Env,
  fallbackOrigin: string,
): { primaryOrigin: string; endpoints: GatewayApiEndpoint[] } {
  const rec = env as unknown as Record<string, unknown>;
  const parseSafeOrigin = (raw: unknown): string | null => {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return u.origin;
    } catch {
      return null;
    }
  };

  const cleanFallback = parseSafeOrigin(fallbackOrigin) ?? "https://agentied.work";
  const primaryOrigin = parseSafeOrigin(rec.GATEWAY_API_ORIGIN) ?? cleanFallback;
  const backupOrigin = parseSafeOrigin(rec.GATEWAY_BACKUP_API_ORIGIN);

  const endpoints: GatewayApiEndpoint[] = [
    {
      id: "primary",
      label: "主线路",
      baseUrl: `${primaryOrigin}/v1`,
      rootUrl: primaryOrigin,
      recommended: true,
    },
  ];

  if (backupOrigin && backupOrigin !== primaryOrigin) {
    endpoints.push({
      id: "backup",
      label: "备用线路",
      baseUrl: `${backupOrigin}/v1`,
      rootUrl: backupOrigin,
    });
  }

  return { primaryOrigin, endpoints };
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
  const rawProfile = typeof row.routing_profile === "string" ? row.routing_profile.trim() : "";
  const routingProfile: RoutingProfile = VALID_ROUTING_PROFILES.has(rawProfile as RoutingProfile)
    ? (rawProfile as RoutingProfile)
    : "balanced";
  const rawMult = row.max_price_multiplier;
  const maxPriceMultiplier =
    rawMult !== null && rawMult !== undefined && Number.isFinite(Number(rawMult)) && Number(rawMult) > 0
      ? Number(rawMult)
      : null;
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
    routingProfile,
    maxPriceMultiplier,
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
  const rawFamily = (row.supply_vendor_family || row.family || "").trim();
  const family: ModelFamily = VALID_FAMILIES.has(rawFamily as ModelFamily)
    ? (rawFamily as ModelFamily)
    : "Other";
  const enabled = Boolean(row.enabled);
  const supplyStatus: ModelSupplyStatus =
    row.supply_status === "recruiting" || (!enabled && row.supply_status !== "available")
      ? row.supply_status === "recruiting"
        ? "recruiting"
        : enabled
          ? "available"
          : "recruiting"
      : "available";
  const recruitNote =
    typeof row.supply_recruit_note === "string" && row.supply_recruit_note.trim()
      ? row.supply_recruit_note.trim()
      : null;
  const tierThreshold =
    row.tier_threshold_tokens !== null && row.tier_threshold_tokens !== undefined
      ? Math.trunc(Number(row.tier_threshold_tokens))
      : 0;
  const longContextTier: ApiModelLongContextTier | null =
    tierThreshold > 0 &&
    row.tier_long_input_cny_per_m !== null &&
    row.tier_long_input_cny_per_m !== undefined &&
    row.tier_long_output_cny_per_m !== null &&
    row.tier_long_output_cny_per_m !== undefined
      ? {
          thresholdTokens: tierThreshold,
          inputCnyPerM: Number(row.tier_long_input_cny_per_m) || 0,
          outputCnyPerM: Number(row.tier_long_output_cny_per_m) || 0,
          cacheReadCnyPerM:
            row.tier_long_cache_read_cny_per_m !== null &&
            row.tier_long_cache_read_cny_per_m !== undefined
              ? Number(row.tier_long_cache_read_cny_per_m)
              : null,
          cacheWriteCnyPerM:
            row.tier_long_cache_write_cny_per_m !== null &&
            row.tier_long_cache_write_cny_per_m !== undefined
              ? Number(row.tier_long_cache_write_cny_per_m)
              : null,
        }
      : null;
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
    cacheWriteCnyPerM:
      row.cache_write_cny_per_m !== null && row.cache_write_cny_per_m !== undefined
        ? Number(row.cache_write_cny_per_m)
        : null,
    officialInputCnyPerM:
      row.official_input_cny_per_m !== null && row.official_input_cny_per_m !== undefined
        ? Number(row.official_input_cny_per_m)
        : null,
    officialOutputCnyPerM:
      row.official_output_cny_per_m !== null && row.official_output_cny_per_m !== undefined
        ? Number(row.official_output_cny_per_m)
        : null,
    longContextTier,
    supplyStatus,
    recruitNote,
    contextWindow: Math.max(1024, Math.trunc(Number(row.context_window) || 128000)),
    enabled: Boolean(row.enabled),
    sortOrder: Math.trunc(Number(row.sort_order) || 100),
    description: row.description ?? "",
    updatedAt: row.updated_at,
  };
}

function parseNullableNonNegInt(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function mapUpstreamChannelRuntime(row: UpstreamChannelDbRow): UpstreamChannelRuntime {
  const protocol: UpstreamProtocol = VALID_UPSTREAM_PROTOCOLS.has(row.protocol as UpstreamProtocol)
    ? (row.protocol as UpstreamProtocol)
    : "openai";
  const status: UpstreamChannelStatus = VALID_CHANNEL_STATUSES.has(row.status as UpstreamChannelStatus)
    ? (row.status as UpstreamChannelStatus)
    : "active";
  const rawTier = typeof row.quality_tier === "string" ? row.quality_tier.trim() : "";
  const qualityTier: ChannelQualityTier = VALID_QUALITY_TIERS.has(rawTier as ChannelQualityTier)
    ? (rawTier as ChannelQualityTier)
    : "standard";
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
    supplierSlug: typeof row.supplier_slug === "string" ? row.supplier_slug : "",
    qualityTier,
    costInputMicro: parseNullableNonNegInt(row.cost_input_micro),
    costOutputMicro: parseNullableNonNegInt(row.cost_output_micro),
    costCacheReadMicro: parseNullableNonNegInt(row.cost_cache_read_micro),
    costCacheWriteMicro: parseNullableNonNegInt(row.cost_cache_write_micro),
    observedTtftMs: parseNullableNonNegInt(row.observed_ttft_ms),
    observedCacheHitBps: parseNullableNonNegInt(row.observed_cache_hit_bps),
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
    supplierSlug: ch.supplierSlug,
    qualityTier: ch.qualityTier,
    costInputCnyPerM: ch.costInputMicro !== null ? microToCny(ch.costInputMicro) : null,
    costOutputCnyPerM: ch.costOutputMicro !== null ? microToCny(ch.costOutputMicro) : null,
    costCacheReadCnyPerM: ch.costCacheReadMicro !== null ? microToCny(ch.costCacheReadMicro) : null,
    costCacheWriteCnyPerM: ch.costCacheWriteMicro !== null ? microToCny(ch.costCacheWriteMicro) : null,
    observedTtftMs: ch.observedTtftMs,
    observedCacheHitBps: ch.observedCacheHitBps,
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
  const redeemNowMs = Date.now();
  const redeemNowSql = new Date(redeemNowMs).toISOString().slice(0, 19).replace("T", " ");

  if (preRow.expires_at) {
    const expMs = parseSqliteUtcMs(preRow.expires_at);
    if (expMs <= 0 || expMs <= parseSqliteUtcMs(redeemNowSql)) {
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

  // Single-transaction atomic redemption using ONE consistent trusted UTC timestamp (`redeemNowSql`)
  // across wallet credit, ledger insert, and code redemption so an expiry second boundary cannot split statements.
  const batchResults = await db.batch([
    db.prepare("INSERT OR IGNORE INTO api_wallets (username) VALUES (?)").bind(uname),
    db
      .prepare(
        `UPDATE api_wallets
         SET balance_micro = balance_micro + ?,
             total_recharged_micro = total_recharged_micro + ?,
             updated_at = ?
         WHERE username = ?
           AND status = 'active'
           AND EXISTS (
             SELECT 1 FROM api_redemption_codes
             WHERE code_hash = ?
               AND status = 'active'
               AND (expires_at IS NULL OR datetime(expires_at) > datetime(?))
           )`,
      )
      .bind(amountMicro, amountMicro, redeemNowSql, uname, codeHash, redeemNowSql),
    db
      .prepare(
        `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
         SELECT ?, 'redeem', ?, balance_micro, ?, ?
         FROM api_wallets
         WHERE username = ?
           AND status = 'active'
           AND EXISTS (
             SELECT 1 FROM api_redemption_codes
             WHERE code_hash = ?
               AND status = 'active'
               AND (expires_at IS NULL OR datetime(expires_at) > datetime(?))
           )`,
      )
      .bind(uname, amountMicro, codeHint, "充值码兑换", uname, codeHash, redeemNowSql),
    db
      .prepare(
        `UPDATE api_redemption_codes
         SET status = 'redeemed',
             redeemed_by = ?,
             redeemed_at = ?
         WHERE code_hash = ?
           AND status = 'active'
           AND (expires_at IS NULL OR datetime(expires_at) > datetime(?))
           AND EXISTS (
             SELECT 1 FROM api_wallets
             WHERE username = ? AND status = 'active'
           )`,
      )
      .bind(uname, redeemNowSql, codeHash, redeemNowSql, uname),
    db.prepare("SELECT balance_micro, status FROM api_wallets WHERE username = ? LIMIT 1").bind(uname),
  ]);

  const walletUpdated = Number(batchResults[1]?.meta?.changes ?? 0);
  const ledgerInserted = Number(batchResults[2]?.meta?.changes ?? 0);
  const codeClaimed = Number(batchResults[3]?.meta?.changes ?? 0);
  const walletRow = batchResults[4]?.results?.[0] as { balance_micro?: number; status?: string } | undefined;

  if (codeClaimed !== 1 || walletUpdated !== 1 || ledgerInserted !== 1) {
    if (walletRow && walletRow.status !== "active") {
      return {
        ok: false,
        error: "wallet_frozen",
        message: "账号钱包已被冻结，暂无法兑换充值码",
        status: 403,
      };
    }
    return {
      ok: false,
      error: "code_invalid_or_used",
      message: "充值码无效、已过期或已被使用",
      status: 400,
    };
  }

  const balanceAfter = Math.max(0, Math.trunc(Number(walletRow?.balance_micro) || 0));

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
  orderCtx?: HoldOrderContext,
): Promise<
  | { ok: true; reservedMicro: number }
  | {
      ok: false;
      reason:
        | "key_quota_exceeded"
        | "key_inactive"
        | "insufficient_balance"
        | "too_many_concurrent";
    }
> {
  const uname = normalizeUsername(username);
  const hold = Math.max(1, Math.trunc(holdMicro));
  const desiredHold = Math.max(hold, Math.trunc(orderCtx?.desiredHoldMicro ?? hold));

  // Preferred Phase 1 single-transaction atomic hold:
  // Atomically locks `MIN(desiredHold, wallet.balance_micro, keyRemaining)` (requiring >= min `hold`)
  // across Wallet + Key Quota + Concurrency Cap + gw_orders in ONE db.batch(), returning the exact
  // exclusively reserved budget so concurrent requests can never double-allocate the same balance.
  if (orderCtx) {
    const routingProfile: RoutingProfile = orderCtx.routingProfile ?? "balanced";
    const holdNowSql = new Date().toISOString().slice(0, 19).replace("T", " ");
    try {
      const batchRes = await db.batch([
        db
          .prepare(
            `INSERT INTO gw_orders (
               request_id, username, key_id, model_id, endpoint, routing_profile,
               is_free_trial, hold_micro, state, expires_at
             )
             SELECT
               ?, ?, ?, ?, ?, ?, 0,
               MIN(
                 ?,
                 w.balance_micro,
                 CASE
                   WHEN k.unlimited_quota = 1 THEN ?
                   ELSE MAX(0, k.quota_limit_micro - k.used_micro)
                 END
               ),
               'held',
               datetime(?, '+15 minutes')
             FROM api_wallets w
             JOIN api_keys k ON k.id = ? AND k.username = w.username
             WHERE w.username = ?
               AND w.status = 'active'
               AND k.status = 'active'
               AND w.balance_micro >= ?
               AND (k.unlimited_quota = 1 OR k.used_micro + ? <= k.quota_limit_micro)
               AND (
                 SELECT COUNT(*) FROM gw_orders
                 WHERE username = ? AND state = 'held' AND is_free_trial = 0
                   AND datetime(expires_at) > datetime(?)
               ) < ?`,
          )
          .bind(
            orderCtx.requestId,
            uname,
            keyId,
            orderCtx.modelId,
            orderCtx.endpoint,
            routingProfile,
            desiredHold,
            desiredHold,
            holdNowSql,
            keyId,
            uname,
            hold,
            hold,
            uname,
            holdNowSql,
            MAX_CONCURRENT_PAID_HELD_ORDERS,
          ),
        db
          .prepare(
            `UPDATE api_wallets
             SET balance_micro = balance_micro - COALESCE((SELECT hold_micro FROM gw_orders WHERE request_id = ? AND state = 'held'), 0),
                 updated_at = ?
             WHERE username = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(orderCtx.requestId, holdNowSql, uname, orderCtx.requestId),
        db
          .prepare(
            `UPDATE api_keys
             SET used_micro = used_micro + COALESCE((SELECT hold_micro FROM gw_orders WHERE request_id = ? AND state = 'held'), 0),
                 updated_at = ?
             WHERE id = ? AND username = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(orderCtx.requestId, holdNowSql, keyId, uname, orderCtx.requestId),
        db
          .prepare("SELECT hold_micro FROM gw_orders WHERE request_id = ? AND state = 'held' LIMIT 1")
          .bind(orderCtx.requestId),
      ]);

      if (
        Number(batchRes[0]?.meta?.changes ?? 0) === 1 &&
        Number(batchRes[1]?.meta?.changes ?? 0) === 1 &&
        Number(batchRes[2]?.meta?.changes ?? 0) === 1
      ) {
        const orderRow = batchRes[3]?.results?.[0] as { hold_micro?: number } | undefined;
        const reservedMicro = Math.max(hold, Math.trunc(Number(orderRow?.hold_micro) || hold));
        return { ok: true, reservedMicro };
      }

      // Diagnose exact denial reason without any partial writes having occurred
      const [keyRow, walletRow, inflightRow] = await Promise.all([
        db
          .prepare(
            "SELECT status, unlimited_quota, quota_limit_micro, used_micro FROM api_keys WHERE id = ? AND username = ? LIMIT 1",
          )
          .bind(keyId, uname)
          .first<{
            status: string;
            unlimited_quota: number;
            quota_limit_micro: number;
            used_micro: number;
          }>(),
        db
          .prepare("SELECT status, balance_micro FROM api_wallets WHERE username = ? LIMIT 1")
          .bind(uname)
          .first<{ status: string; balance_micro: number }>(),
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM gw_orders
             WHERE username = ? AND state = 'held' AND is_free_trial = 0
               AND datetime(expires_at) > datetime(?)`,
          )
          .bind(uname, holdNowSql)
          .first<{ cnt: number }>(),
      ]);
      if (!keyRow || keyRow.status !== "active") {
        return { ok: false, reason: "key_inactive" };
      }
      if (
        !keyRow.unlimited_quota &&
        Math.trunc(Number(keyRow.used_micro) || 0) + hold > Math.trunc(Number(keyRow.quota_limit_micro) || 0)
      ) {
        return { ok: false, reason: "key_quota_exceeded" };
      }
      if (!walletRow || walletRow.status !== "active" || Math.trunc(Number(walletRow.balance_micro) || 0) < hold) {
        return { ok: false, reason: "insufficient_balance" };
      }
      if (Number(inflightRow?.cnt ?? 0) >= MAX_CONCURRENT_PAID_HELD_ORDERS) {
        return { ok: false, reason: "too_many_concurrent" };
      }
      return { ok: false, reason: "insufficient_balance" };
    } catch (err) {
      if (!isMissingTableError(err)) {
        throw err;
      }
      // Graceful fallback to 0016-only hold when gw_orders table does not exist
    }
  }

  // Legacy 0016 fallback (when gw_orders is absent or called via 4-arg direct helper)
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
    return { ok: true, reservedMicro: hold };
  } catch (err) {
    await revertKeyHold();
    throw err;
  }
}

export async function settleUsageAtomically(db: D1Database, input: SettleUsageInput): Promise<void> {
  const uname = normalizeUsername(input.username);
  const isFreeTrial = input.isFreeTrial === true;
  const holdMicro = isFreeTrial ? 0 : Math.max(0, Math.trunc(input.holdMicro));
  const latencyMs = Math.max(0, Math.trunc(input.latencyMs));
  const isError = input.httpStatus >= 400;
  const promptTokens = isError ? 0 : Math.max(0, Math.trunc(input.promptTokens));
  const completionTokens = isError ? 0 : Math.max(0, Math.trunc(input.completionTokens));
  const cachedTokens = isError ? 0 : Math.max(0, Math.trunc(input.cachedTokens));
  const cacheWriteTokens = isError ? 0 : Math.max(0, Math.trunc(input.cacheWriteTokens ?? 0));
  const requestedCostMicro = isError || isFreeTrial ? 0 : Math.max(0, Math.trunc(input.costMicro));
  const purchaseMicro =
    input.purchaseMicro !== undefined && input.purchaseMicro !== null && Number.isFinite(input.purchaseMicro)
      ? Math.max(0, Math.trunc(input.purchaseMicro))
      : null;
  const routingProfile: RoutingProfile = input.routingProfile ?? "balanced";
  const totalFreeTokens = promptTokens + completionTokens;

  // Preferred Phase 1 single-transaction atomic settlement via gw_orders state machine
  try {
    const stmts: D1PreparedStatement[] = [
      // Ensure a 'held' gw_orders row exists for legacy 4-arg direct callers ONLY if not already logged
      db
        .prepare(
          `INSERT OR IGNORE INTO gw_orders (
             request_id, username, key_id, model_id, endpoint, routing_profile,
             is_free_trial, hold_micro, state, expires_at
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'held', datetime('now', '+15 minutes')
           WHERE NOT EXISTS (SELECT 1 FROM api_usage_logs WHERE request_id = ?)`,
        )
        .bind(
          input.requestId,
          uname,
          input.keyId,
          input.modelId,
          input.endpoint,
          routingProfile,
          isFreeTrial ? 1 : 0,
          holdMicro,
          input.requestId,
        ),
    ];

    if (isError) {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO api_usage_logs (
               request_id, username, key_id, model_id, endpoint, channel_id,
               prompt_tokens, completion_tokens, cached_tokens, cost_micro,
               latency_ms, http_status, error_code
             )
             SELECT ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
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
            input.requestId,
          ),
      );

      if (!isFreeTrial && holdMicro > 0) {
        stmts.push(
          db
            .prepare(
              `UPDATE api_wallets
               SET balance_micro = balance_micro + ?,
                   updated_at = datetime('now')
               WHERE username = ?
                 AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
            )
            .bind(holdMicro, uname, input.requestId),
          db
            .prepare(
              `UPDATE api_keys
               SET used_micro = MAX(0, used_micro - ?),
                   updated_at = datetime('now')
               WHERE id = ?
                 AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
            )
            .bind(holdMicro, input.keyId, input.requestId),
        );
      }

      if (isFreeTrial && input.freeCampaignId && input.bjDay) {
        // Release inflight slot while KEEPING attempts incremented to deter abuse
        stmts.push(
          db
            .prepare(
              `UPDATE gw_free_daily_usage
               SET inflight = MAX(0, inflight - 1),
                   updated_at = datetime('now')
               WHERE campaign_id = ? AND username = ? AND bj_day = ?
                 AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held' AND is_free_trial = 1)`,
            )
            .bind(input.freeCampaignId, uname, input.bjDay, input.requestId),
        );
      }

      stmts.push(
        db
          .prepare(
            `UPDATE gw_orders
             SET state = 'released',
                 channel_id = ?,
                 charge_micro = 0,
                 purchase_micro = ?,
                 gross_margin_micro = CASE WHEN ? IS NULL THEN NULL ELSE -? END,
                 prompt_tokens = 0,
                 completion_tokens = 0,
                 cached_tokens = 0,
                 cache_write_tokens = 0,
                 http_status = ?,
                 error_code = ?,
                 latency_ms = ?,
                 settled_at = datetime('now')
             WHERE request_id = ? AND state = 'held'`,
          )
          .bind(
            input.channelId,
            purchaseMicro,
            purchaseMicro,
            purchaseMicro,
            input.httpStatus,
            input.errorCode,
            latencyMs,
            input.requestId,
          ),
      );

      await db.batch(stmts);
      return;
    }

    // 2xx Success settlement:
    // 1. Insert api_usage_logs with cost_micro clamped honestly to BOTH (wallet.balance + holdMicro)
    //    AND remaining Key quota (key.quota_limit_micro - MAX(0, key.used_micro - holdMicro)) when unlimited_quota = 0.
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO api_usage_logs (
             request_id, username, key_id, model_id, endpoint, channel_id,
             prompt_tokens, completion_tokens, cached_tokens, cost_micro,
             latency_ms, http_status, error_code
           )
           SELECT
             ?, ?, ?, ?, ?, ?, ?, ?, ?,
             CASE
               WHEN ? = 1 THEN 0
               ELSE MIN(
                 ?,
                 MAX(0, COALESCE((SELECT balance_micro FROM api_wallets WHERE username = ?), 0) + ?),
                 COALESCE(
                   (SELECT CASE
                      WHEN unlimited_quota = 1 THEN ?
                      ELSE MAX(0, quota_limit_micro - MAX(0, used_micro - ?))
                    END
                    FROM api_keys WHERE id = ?),
                   ?
                 )
               )
             END,
             ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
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
          isFreeTrial ? 1 : 0,
          requestedCostMicro,
          uname,
          holdMicro,
          requestedCostMicro,
          holdMicro,
          input.keyId,
          requestedCostMicro,
          latencyMs,
          input.httpStatus,
          input.errorCode,
          input.requestId,
        ),
    );

    if (isFreeTrial) {
      stmts.push(
        db
          .prepare(
            `UPDATE api_wallets
             SET request_count = request_count + 1,
                 updated_at = datetime('now')
             WHERE username = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(uname, input.requestId),
        db
          .prepare(
            `UPDATE api_keys
             SET last_used_at = datetime('now'),
                 updated_at = datetime('now')
             WHERE id = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(input.keyId, input.requestId),
      );

      if (input.freeCampaignId && input.bjDay) {
        if (totalFreeTokens > 0) {
          // Debit bonus tokens ONLY when daily free quota was already exceeded before this completion
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO gw_free_bonus_ledger (username, delta_tokens, ref_id, note)
                 SELECT
                   ?,
                   -MIN(
                     COALESCE((SELECT SUM(delta_tokens) FROM gw_free_bonus_ledger WHERE username = ?), 0),
                     ?
                   ),
                   ?,
                   ?
                 WHERE EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held' AND is_free_trial = 1)
                   AND EXISTS (
                     SELECT 1 FROM gw_free_daily_usage u
                     JOIN gw_free_campaigns c ON c.id = u.campaign_id
                     WHERE u.campaign_id = ? AND u.username = ? AND u.bj_day = ?
                       AND (u.successes >= c.daily_calls OR u.used_tokens >= c.daily_tokens)
                   )
                   AND COALESCE((SELECT SUM(delta_tokens) FROM gw_free_bonus_ledger WHERE username = ?), 0) > 0`,
              )
              .bind(
                uname,
                uname,
                totalFreeTokens,
                input.requestId,
                `免费赠送包扣减 (${input.modelId})`,
                input.requestId,
                input.freeCampaignId,
                uname,
                input.bjDay,
                uname,
              ),
          );
        }

        stmts.push(
          db
            .prepare(
              `UPDATE gw_free_daily_usage
               SET successes = successes + 1,
                   inflight = MAX(0, inflight - 1),
                   used_tokens = used_tokens + ?,
                   updated_at = datetime('now')
               WHERE campaign_id = ? AND username = ? AND bj_day = ?
                 AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held' AND is_free_trial = 1)`,
            )
            .bind(totalFreeTokens, input.freeCampaignId, uname, input.bjDay, input.requestId),
          db
            .prepare(
              `UPDATE gw_free_campaigns
               SET used_tokens = used_tokens + ?,
                   updated_at = datetime('now')
               WHERE id = ?
                 AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held' AND is_free_trial = 1)`,
            )
            .bind(totalFreeTokens, input.freeCampaignId, input.requestId),
        );
      }
    } else {
      const ledgerNote = `${input.modelId} (${promptTokens}+${completionTokens} tok)`;
      stmts.push(
        db
          .prepare(
            `UPDATE api_wallets
             SET balance_micro = MAX(
                   0,
                   balance_micro + ? - COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0)
                 ),
                 used_micro = used_micro + COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0),
                 request_count = request_count + 1,
                 updated_at = datetime('now')
             WHERE username = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(holdMicro, input.requestId, input.requestId, uname, input.requestId),
        db
          .prepare(
            `UPDATE api_keys
             SET used_micro = MAX(
                   0,
                   used_micro + COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0) - ?
                 ),
                 last_used_at = datetime('now'),
                 updated_at = datetime('now')
             WHERE id = ?
               AND EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(input.requestId, holdMicro, input.keyId, input.requestId),
        db
          .prepare(
            `INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note)
             SELECT
               ?,
               'usage_settle',
               -COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0),
               COALESCE((SELECT balance_micro FROM api_wallets WHERE username = ?), 0),
               ?,
               ?
             WHERE EXISTS (SELECT 1 FROM gw_orders WHERE request_id = ? AND state = 'held')`,
          )
          .bind(uname, input.requestId, uname, input.requestId, ledgerNote, input.requestId),
      );
    }

    // Final statement in transaction: transition gw_orders from 'held' -> 'settled'
    stmts.push(
      db
        .prepare(
          `UPDATE gw_orders
           SET state = 'settled',
               channel_id = ?,
               charge_micro = COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0),
               purchase_micro = ?,
               gross_margin_micro = CASE
                 WHEN ? IS NULL THEN NULL
                 ELSE COALESCE((SELECT cost_micro FROM api_usage_logs WHERE request_id = ?), 0) - ?
               END,
               prompt_tokens = ?,
               completion_tokens = ?,
               cached_tokens = ?,
               cache_write_tokens = ?,
               http_status = ?,
               error_code = ?,
               latency_ms = ?,
               settled_at = datetime('now')
           WHERE request_id = ? AND state = 'held'`,
        )
        .bind(
          input.channelId,
          input.requestId,
          purchaseMicro,
          purchaseMicro,
          input.requestId,
          purchaseMicro,
          promptTokens,
          completionTokens,
          cachedTokens,
          cacheWriteTokens,
          input.httpStatus,
          input.errorCode,
          latencyMs,
          input.requestId,
        ),
    );

    await db.batch(stmts);
    return;
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
    // Graceful fallback to 0016-only settlement when 0019 tables are absent
  }

  if (isError) {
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
        await db
          .prepare("DELETE FROM api_usage_logs WHERE request_id = ?")
          .bind(input.requestId)
          .run()
          .catch(() => undefined);
        throw err;
      }
    }
    return;
  }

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
    await db.batch([
      db
        .prepare(
          `UPDATE api_usage_logs
           SET cost_micro = MIN(
             ?,
             MAX(0, COALESCE((SELECT balance_micro FROM api_wallets WHERE username = ?), 0) + ?),
             COALESCE(
               (SELECT CASE
                  WHEN unlimited_quota = 1 THEN ?
                  ELSE MAX(0, quota_limit_micro - MAX(0, used_micro - ?))
                END
                FROM api_keys WHERE id = ?),
               ?
             )
           )
           WHERE request_id = ?`,
        )
        .bind(
          requestedCostMicro,
          uname,
          holdMicro,
          requestedCostMicro,
          holdMicro,
          input.keyId,
          requestedCostMicro,
          input.requestId,
        ),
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
    await db
      .prepare("DELETE FROM api_usage_logs WHERE request_id = ?")
      .bind(input.requestId)
      .run()
      .catch(() => undefined);
    throw err;
  }
}

export async function reapExpiredHeldOrdersForUser(
  db: D1Database,
  username: string,
  limit = 10,
): Promise<number> {
  const uname = normalizeUsername(username);
  if (!uname) return 0;
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(Number.isFinite(limit) ? limit : 10)));

  let expiredRows: Array<{
    request_id: string;
    key_id: number;
    model_id: string;
    endpoint: string;
    is_free_trial: number;
    hold_micro: number;
    created_at: string;
  }>;
  try {
    const res = await db
      .prepare(
        `SELECT request_id, key_id, model_id, endpoint, is_free_trial, hold_micro, created_at
         FROM gw_orders
         WHERE username = ?
           AND state = 'held'
           AND datetime(expires_at) <= datetime('now')
         ORDER BY expires_at ASC
         LIMIT ?`,
      )
      .bind(uname, safeLimit)
      .all<{
        request_id: string;
        key_id: number;
        model_id: string;
        endpoint: string;
        is_free_trial: number;
        hold_micro: number;
        created_at: string;
      }>();
    expiredRows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    console.error("[gateway-store] reapExpiredHeldOrdersForUser select failed", {
      username: uname,
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }

  if (expiredRows.length === 0) return 0;

  const stmts: D1PreparedStatement[] = [];
  const orderUpdateStmtIndices: number[] = [];

  for (const row of expiredRows) {
    const reqId = row.request_id;
    const keyId = Math.trunc(Number(row.key_id) || 0);
    const isFree = Boolean(row.is_free_trial);
    const holdMicro = isFree ? 0 : Math.max(0, Math.trunc(Number(row.hold_micro) || 0));

    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO api_usage_logs (
             request_id, username, key_id, model_id, endpoint, channel_id,
             prompt_tokens, completion_tokens, cached_tokens, cost_micro,
             latency_ms, http_status, error_code
           )
           SELECT ?, ?, ?, ?, ?, NULL, 0, 0, 0, 0, 0, 504, 'hold_expired'
           WHERE EXISTS (
             SELECT 1 FROM gw_orders
             WHERE request_id = ? AND state = 'held' AND datetime(expires_at) <= datetime('now')
           )`,
        )
        .bind(reqId, uname, keyId, row.model_id, row.endpoint, reqId),
    );

    if (!isFree && holdMicro > 0) {
      stmts.push(
        db
          .prepare(
            `UPDATE api_wallets
             SET balance_micro = balance_micro + ?,
                 updated_at = datetime('now')
             WHERE username = ?
               AND EXISTS (
                 SELECT 1 FROM gw_orders
                 WHERE request_id = ? AND state = 'held' AND datetime(expires_at) <= datetime('now')
               )`,
          )
          .bind(holdMicro, uname, reqId),
        db
          .prepare(
            `UPDATE api_keys
             SET used_micro = MAX(0, used_micro - ?),
                 updated_at = datetime('now')
             WHERE id = ? AND username = ?
               AND EXISTS (
                 SELECT 1 FROM gw_orders
                 WHERE request_id = ? AND state = 'held' AND datetime(expires_at) <= datetime('now')
               )`,
          )
          .bind(holdMicro, keyId, uname, reqId),
      );
    }

    if (isFree) {
      const createdMs = parseSqliteUtcMs(row.created_at) || Date.now();
      const orderBjDay = getBeijingDayString(createdMs);
      stmts.push(
        db
          .prepare(
            `UPDATE gw_free_daily_usage
             SET inflight = MAX(0, inflight - 1),
                 updated_at = datetime('now')
             WHERE username = ?
               AND bj_day = ?
               AND inflight > 0
               AND campaign_id = (
                 SELECT u2.campaign_id
                 FROM gw_free_daily_usage u2
                 JOIN gw_free_campaigns c2 ON c2.id = u2.campaign_id
                 WHERE u2.username = ? AND u2.bj_day = ? AND u2.inflight > 0 AND c2.model_id = ?
                 ORDER BY c2.enabled DESC, c2.id ASC
                 LIMIT 1
               )
               AND EXISTS (
                 SELECT 1 FROM gw_orders
                 WHERE request_id = ? AND state = 'held' AND is_free_trial = 1
                   AND datetime(expires_at) <= datetime('now')
               )`,
          )
          .bind(uname, orderBjDay, uname, orderBjDay, row.model_id, reqId),
      );
    }

    orderUpdateStmtIndices.push(stmts.length);
    stmts.push(
      db
        .prepare(
          `UPDATE gw_orders
           SET state = 'released',
               charge_micro = 0,
               http_status = 504,
               error_code = 'hold_expired',
               settled_at = datetime('now')
           WHERE request_id = ?
             AND state = 'held'
             AND datetime(expires_at) <= datetime('now')`,
        )
        .bind(reqId),
    );
  }

  try {
    const batchRes = await db.batch(stmts);
    let reaped = 0;
    for (const idx of orderUpdateStmtIndices) {
      if (Number(batchRes[idx]?.meta?.changes ?? 0) === 1) {
        reaped += 1;
      }
    }
    return reaped;
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    console.error("[gateway-store] reapExpiredHeldOrdersForUser batch failed", {
      username: uname,
      candidateCount: expiredRows.length,
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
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

function validateKeyPolicyInput(
  rawBody: Record<string, unknown>,
  defaults?: { routingProfile: RoutingProfile; maxPriceMultiplier: number | null },
):
  | {
      ok: true;
      hasPolicyField: boolean;
      routingProfile: RoutingProfile;
      maxPriceMultiplier: number | null;
    }
  | { ok: false; error: string; message: string } {
  let hasPolicyField = false;
  let routingProfile: RoutingProfile = defaults?.routingProfile ?? "balanced";
  if ("routingProfile" in rawBody && rawBody.routingProfile !== undefined) {
    hasPolicyField = true;
    if (typeof rawBody.routingProfile !== "string") {
      return {
        ok: false,
        error: "invalid_routing_profile",
        message: "routingProfile 必须为 balanced、verified、economy、stable 或 fast",
      };
    }
    const norm = rawBody.routingProfile.trim().toLowerCase() as RoutingProfile;
    if (!VALID_ROUTING_PROFILES.has(norm)) {
      return {
        ok: false,
        error: "invalid_routing_profile",
        message: "routingProfile 必须为 balanced、verified、economy、stable 或 fast",
      };
    }
    routingProfile = norm;
  }

  let maxPriceMultiplier: number | null = defaults?.maxPriceMultiplier ?? null;
  if ("maxPriceMultiplier" in rawBody && rawBody.maxPriceMultiplier !== undefined) {
    hasPolicyField = true;
    if (rawBody.maxPriceMultiplier === null || rawBody.maxPriceMultiplier === "") {
      maxPriceMultiplier = null;
    } else {
      const n =
        typeof rawBody.maxPriceMultiplier === "number"
          ? rawBody.maxPriceMultiplier
          : typeof rawBody.maxPriceMultiplier === "string"
            ? Number(rawBody.maxPriceMultiplier.trim())
            : NaN;
      if (!Number.isFinite(n) || n < 0.05 || n > 20) {
        return {
          ok: false,
          error: "invalid_max_price_multiplier",
          message: "maxPriceMultiplier 必须为 0.05 到 20 之间的数字或 null",
        };
      }
      maxPriceMultiplier = Number(n.toFixed(6));
    }
  }

  return { ok: true, hasPolicyField, routingProfile, maxPriceMultiplier };
}

async function upsertKeyPolicyGraceful(
  db: D1Database,
  keyId: number,
  routingProfile: RoutingProfile,
  maxPriceMultiplier: number | null,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO gw_key_policies (key_id, routing_profile, max_price_multiplier, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(key_id) DO UPDATE SET
           routing_profile = excluded.routing_profile,
           max_price_multiplier = excluded.max_price_multiplier,
           updated_at = datetime('now')`,
      )
      .bind(keyId, routingProfile, maxPriceMultiplier)
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

async function fetchApiKeyRowByWhere(
  db: D1Database,
  whereSql: string,
  bindings: unknown[],
): Promise<ApiKeyDbRow | null> {
  try {
    return await db
      .prepare(
        `SELECT k.id, k.username, k.name, k.key_hash, k.key_prefix, k.status, k.unlimited_quota,
                k.quota_limit_micro, k.used_micro, k.allowed_models_json,
                p.routing_profile, p.max_price_multiplier,
                k.last_used_at, k.created_at, k.updated_at
         FROM api_keys k
         LEFT JOIN gw_key_policies p ON p.key_id = k.id
         WHERE ${whereSql}
         LIMIT 1`,
      )
      .bind(...bindings)
      .first<ApiKeyDbRow>();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const legacyWhere = whereSql.replace(/\bk\./g, "");
    return db
      .prepare(
        `SELECT id, username, name, key_hash, key_prefix, status, unlimited_quota,
                quota_limit_micro, used_micro, allowed_models_json, last_used_at, created_at, updated_at
         FROM api_keys
         WHERE ${legacyWhere}
         LIMIT 1`,
      )
      .bind(...bindings)
      .first<ApiKeyDbRow>();
  }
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

  const policyRes = validateKeyPolicyInput(rawBody);
  if (!policyRes.ok) {
    return { ok: false, error: policyRes.error, message: policyRes.message, status: 400 };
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

  const baseCreated = await fetchApiKeyRowByWhere(db, "k.key_hash = ?", [keyHash]);
  if (!baseCreated) {
    throw new GatewayStoreError("key_create_failed", "创建 API Key 失败", 503);
  }

  if (policyRes.hasPolicyField) {
    await upsertKeyPolicyGraceful(
      db,
      Number(baseCreated.id),
      policyRes.routingProfile,
      policyRes.maxPriceMultiplier,
    );
  }

  const created = (await fetchApiKeyRowByWhere(db, "k.id = ?", [baseCreated.id])) ?? baseCreated;
  return { ok: true, key: mapApiKeyRow(created), apiKey };
}

export type ApiKeyAuthResult =
  | { status: "active"; key: ApiKeySummary }
  | { status: "inactive" }
  | { status: "not_found" };

export async function authenticateApiKeyWithStatus(
  db: D1Database,
  rawKey: string,
): Promise<ApiKeyAuthResult> {
  if (typeof rawKey !== "string") return { status: "not_found" };
  const trimmed = rawKey.trim();
  if (!trimmed.startsWith("sk-rp-") || trimmed.length < 20 || trimmed.length > 128) {
    return { status: "not_found" };
  }
  const keyHash = await sha256Hex(trimmed);
  const row = await fetchApiKeyRowByWhere(db, "k.key_hash = ?", [keyHash]);
  if (!row) {
    return { status: "not_found" };
  }
  if (row.status !== "active") {
    return { status: "inactive" };
  }
  return { status: "active", key: mapApiKeyRow(row) };
}

export async function authenticateApiKey(
  db: D1Database,
  rawKey: string,
): Promise<ApiKeySummary | null> {
  const res = await authenticateApiKeyWithStatus(db, rawKey);
  return res.status === "active" ? res.key : null;
}

export async function listUserApiKeys(db: D1Database, username: string): Promise<ApiKeySummary[]> {
  const uname = normalizeUsername(username);
  try {
    const res = await db
      .prepare(
        `SELECT k.id, k.username, k.name, k.key_hash, k.key_prefix, k.status, k.unlimited_quota,
                k.quota_limit_micro, k.used_micro, k.allowed_models_json,
                p.routing_profile, p.max_price_multiplier,
                k.last_used_at, k.created_at, k.updated_at
         FROM api_keys k
         LEFT JOIN gw_key_policies p ON p.key_id = k.id
         WHERE k.username = ? AND k.status != 'revoked'
         ORDER BY k.id DESC`,
      )
      .bind(uname)
      .all<ApiKeyDbRow>();
    return (res.results ?? []).map(mapApiKeyRow);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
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
  const existing = await fetchApiKeyRowByWhere(
    db,
    "k.id = ? AND k.username = ? AND k.status != 'revoked'",
    [keyId, uname],
  );

  if (!existing) {
    return { ok: false, error: "key_not_found", message: "未找到该 API Key", status: 404 };
  }
  const existingSummary = mapApiKeyRow(existing);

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

  const policyRes = validateKeyPolicyInput(rawBody, {
    routingProfile: existingSummary.routingProfile,
    maxPriceMultiplier: existingSummary.maxPriceMultiplier,
  });
  if (!policyRes.ok) {
    return { ok: false, error: policyRes.error, message: policyRes.message, status: 400 };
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

  if (policyRes.hasPolicyField) {
    await upsertKeyPolicyGraceful(
      db,
      keyId,
      policyRes.routingProfile,
      policyRes.maxPriceMultiplier,
    );
  }

  const updated = await fetchApiKeyRowByWhere(db, "k.id = ? AND k.username = ?", [keyId, uname]);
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
  opts?: { includeDisabled?: boolean; includeRecruiting?: boolean },
): Promise<ApiModel[]> {
  const supplyWhere = opts?.includeDisabled
    ? ""
    : opts?.includeRecruiting
      ? "WHERE (m.enabled = 1 OR s.supply_status = 'recruiting')"
      : "WHERE m.enabled = 1";
  const where = opts?.includeDisabled ? "" : "WHERE m.enabled = 1";
  try {
    const res = await db
      .prepare(
        `SELECT m.id, m.display_name, m.family, m.protocols_json,
                m.input_cny_per_m, m.output_cny_per_m, m.cache_read_cny_per_m,
                r.cache_write_cny_per_m,
                m.official_input_cny_per_m, r.official_output_cny_per_m,
                t.threshold_tokens AS tier_threshold_tokens,
                t.long_input_cny_per_m AS tier_long_input_cny_per_m,
                t.long_output_cny_per_m AS tier_long_output_cny_per_m,
                t.long_cache_read_cny_per_m AS tier_long_cache_read_cny_per_m,
                t.long_cache_write_cny_per_m AS tier_long_cache_write_cny_per_m,
                s.vendor_family AS supply_vendor_family,
                s.supply_status AS supply_status,
                s.recruit_note AS supply_recruit_note,
                m.context_window, m.enabled, m.sort_order,
                m.description, m.updated_at
         FROM api_models m
         LEFT JOIN gw_model_refs r ON r.model_id = m.id
         LEFT JOIN gw_model_tiers t ON t.model_id = m.id
         LEFT JOIN gw_model_supply s ON s.model_id = m.id
         ${supplyWhere}
         ORDER BY CASE WHEN m.enabled = 1 THEN 0 ELSE 1 END ASC, m.sort_order ASC, m.id ASC`,
      )
      .all<ApiModelDbRow>();
    return (res.results ?? []).map(mapApiModelRow);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
  try {
    const res = await db
      .prepare(
        `SELECT m.id, m.display_name, m.family, m.protocols_json,
                m.input_cny_per_m, m.output_cny_per_m, m.cache_read_cny_per_m,
                r.cache_write_cny_per_m,
                m.official_input_cny_per_m, r.official_output_cny_per_m,
                t.threshold_tokens AS tier_threshold_tokens,
                t.long_input_cny_per_m AS tier_long_input_cny_per_m,
                t.long_output_cny_per_m AS tier_long_output_cny_per_m,
                t.long_cache_read_cny_per_m AS tier_long_cache_read_cny_per_m,
                t.long_cache_write_cny_per_m AS tier_long_cache_write_cny_per_m,
                m.context_window, m.enabled, m.sort_order,
                m.description, m.updated_at
         FROM api_models m
         LEFT JOIN gw_model_refs r ON r.model_id = m.id
         LEFT JOIN gw_model_tiers t ON t.model_id = m.id
         ${where}
         ORDER BY m.sort_order ASC, m.id ASC`,
      )
      .all<ApiModelDbRow>();
    return (res.results ?? []).map(mapApiModelRow);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
  try {
    const res = await db
      .prepare(
        `SELECT m.id, m.display_name, m.family, m.protocols_json,
                m.input_cny_per_m, m.output_cny_per_m, m.cache_read_cny_per_m,
                r.cache_write_cny_per_m,
                m.official_input_cny_per_m, r.official_output_cny_per_m,
                m.context_window, m.enabled, m.sort_order,
                m.description, m.updated_at
         FROM api_models m
         LEFT JOIN gw_model_refs r ON r.model_id = m.id
         ${where}
         ORDER BY m.sort_order ASC, m.id ASC`,
      )
      .all<ApiModelDbRow>();
    return (res.results ?? []).map(mapApiModelRow);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const legacyWhere = opts?.includeDisabled ? "" : "WHERE enabled = 1";
    const res = await db
      .prepare(
        `SELECT id, display_name, family, protocols_json,
                input_cny_per_m, output_cny_per_m, cache_read_cny_per_m,
                official_input_cny_per_m, context_window, enabled, sort_order,
                description, updated_at
         FROM api_models
         ${legacyWhere}
         ORDER BY sort_order ASC, id ASC`,
      )
      .all<ApiModelDbRow>();
    return (res.results ?? []).map(mapApiModelRow);
  }
}

export async function getModelById(
  db: D1Database,
  modelId: string,
  opts?: { onlyEnabled?: boolean },
): Promise<ApiModel | null> {
  const id = modelId.trim();
  if (!id) return null;
  const where = opts?.onlyEnabled ? "WHERE m.id = ? AND m.enabled = 1" : "WHERE m.id = ?";
  try {
    const row = await db
      .prepare(
        `SELECT m.id, m.display_name, m.family, m.protocols_json,
                m.input_cny_per_m, m.output_cny_per_m, m.cache_read_cny_per_m,
                r.cache_write_cny_per_m,
                m.official_input_cny_per_m, r.official_output_cny_per_m,
                t.threshold_tokens AS tier_threshold_tokens,
                t.long_input_cny_per_m AS tier_long_input_cny_per_m,
                t.long_output_cny_per_m AS tier_long_output_cny_per_m,
                t.long_cache_read_cny_per_m AS tier_long_cache_read_cny_per_m,
                t.long_cache_write_cny_per_m AS tier_long_cache_write_cny_per_m,
                s.vendor_family AS supply_vendor_family,
                s.supply_status AS supply_status,
                s.recruit_note AS supply_recruit_note,
                m.context_window, m.enabled, m.sort_order,
                m.description, m.updated_at
         FROM api_models m
         LEFT JOIN gw_model_refs r ON r.model_id = m.id
         LEFT JOIN gw_model_tiers t ON t.model_id = m.id
         LEFT JOIN gw_model_supply s ON s.model_id = m.id
         ${where}
         LIMIT 1`,
      )
      .bind(id)
      .first<ApiModelDbRow>();
    return row ? mapApiModelRow(row) : null;
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
  try {
    const row = await db
      .prepare(
        `SELECT m.id, m.display_name, m.family, m.protocols_json,
                m.input_cny_per_m, m.output_cny_per_m, m.cache_read_cny_per_m,
                r.cache_write_cny_per_m,
                m.official_input_cny_per_m, r.official_output_cny_per_m,
                m.context_window, m.enabled, m.sort_order,
                m.description, m.updated_at
         FROM api_models m
         LEFT JOIN gw_model_refs r ON r.model_id = m.id
         ${where}
         LIMIT 1`,
      )
      .bind(id)
      .first<ApiModelDbRow>();
    return row ? mapApiModelRow(row) : null;
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const legacyWhere = opts?.onlyEnabled ? "WHERE id = ? AND enabled = 1" : "WHERE id = ?";
    const row = await db
      .prepare(
        `SELECT id, display_name, family, protocols_json,
                input_cny_per_m, output_cny_per_m, cache_read_cny_per_m,
                official_input_cny_per_m, context_window, enabled, sort_order,
                description, updated_at
         FROM api_models
         ${legacyWhere}
         LIMIT 1`,
      )
      .bind(id)
      .first<ApiModelDbRow>();
    return row ? mapApiModelRow(row) : null;
  }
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

  let officialOutputCnyPerM: number | null = existing?.officialOutputCnyPerM ?? null;
  let hasModelRefField = false;
  if ("officialOutputCnyPerM" in body) {
    hasModelRefField = true;
    if (body.officialOutputCnyPerM === null || body.officialOutputCnyPerM === "") {
      officialOutputCnyPerM = null;
    } else {
      const v = parseNonNegativeNumber(body.officialOutputCnyPerM, 100_000);
      if (v === null) return { ok: false, error: "invalid_official_output_price", message: "官网输出参考价无效", status: 400 };
      officialOutputCnyPerM = v;
    }
  }

  let cacheWriteCnyPerM: number | null = existing?.cacheWriteCnyPerM ?? null;
  if ("cacheWriteCnyPerM" in body) {
    hasModelRefField = true;
    if (body.cacheWriteCnyPerM === null || body.cacheWriteCnyPerM === "") {
      cacheWriteCnyPerM = null;
    } else {
      const v = parseNonNegativeNumber(body.cacheWriteCnyPerM, 100_000);
      if (v === null) return { ok: false, error: "invalid_cache_write_price", message: "缓存写入价格无效", status: 400 };
      cacheWriteCnyPerM = v;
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

  const dbCoreFamily = CORE_DB_FAMILIES.has(family) ? family : "Other";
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
      dbCoreFamily,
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

  if (dbCoreFamily !== family || body.supplyStatus !== undefined || body.recruitNote !== undefined) {
    const supplyStatus: ModelSupplyStatus =
      body.supplyStatus === "recruiting" ? "recruiting" : "available";
    const recruitNote =
      typeof body.recruitNote === "string" && body.recruitNote.trim()
        ? sanitizeText(body.recruitNote, 160)
        : null;
    try {
      await db
        .prepare(
          `INSERT INTO gw_model_supply (model_id, vendor_family, supply_status, recruit_note, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(model_id) DO UPDATE SET
             vendor_family = excluded.vendor_family,
             supply_status = excluded.supply_status,
             recruit_note = excluded.recruit_note,
             updated_at = datetime('now')`,
        )
        .bind(id, family, supplyStatus, recruitNote)
        .run();
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  if (hasModelRefField) {
    try {
      await db
        .prepare(
          `INSERT INTO gw_model_refs (model_id, official_output_cny_per_m, cache_write_cny_per_m, updated_at)
           VALUES (?, ?, ?, datetime('now'))
           ON CONFLICT(model_id) DO UPDATE SET
             official_output_cny_per_m = excluded.official_output_cny_per_m,
             cache_write_cny_per_m = excluded.cache_write_cny_per_m,
             updated_at = datetime('now')`,
        )
        .bind(id, officialOutputCnyPerM, cacheWriteCnyPerM)
        .run();
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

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

interface CircuitStateDbRow {
  channel_id: number;
  state: string;
  revision: number;
  open_until: number | null;
  half_open_lease_until: number | null;
  fail_reason: string | null;
  updated_at: number;
}

interface ChannelHealthAggDbRow {
  channel_id: number;
  ok_cnt: number;
  fail_cnt: number;
  avg_ttft_ms: number | null;
}

function qualityTierRank(tier: ChannelQualityTier): number {
  if (tier === "verified") return 0;
  if (tier === "standard") return 1;
  return 2;
}

function sortByBucketAndWeightedShuffle<T extends { weight: number; priority: number }>(
  items: T[],
  getKey: (item: T) => number,
  direction: "asc" | "desc",
): T[] {
  const grouped = new Map<string, { score: number; priority: number; items: T[] }>();
  for (const item of items) {
    const score = getKey(item);
    const groupKey = `${score}|${item.priority}`;
    let bucket = grouped.get(groupKey);
    if (!bucket) {
      bucket = { score, priority: item.priority, items: [] };
      grouped.set(groupKey, bucket);
    }
    bucket.items.push(item);
  }
  const ordered = Array.from(grouped.values()).sort((a, b) => {
    if (a.score !== b.score) {
      return direction === "asc" ? a.score - b.score : b.score - a.score;
    }
    return a.priority - b.priority;
  });
  const out: T[] = [];
  for (const bucket of ordered) {
    if (bucket.items.length === 1) {
      out.push(bucket.items[0]!);
    } else {
      out.push(...weightedShuffle(bucket.items));
    }
  }
  return out;
}

export async function selectOrderedUpstreamChannels(
  db: D1Database,
  modelId: string,
  endpointProtocol: "openai" | "anthropic",
  nowOrOpts:
    | number
    | {
        nowMs?: number;
        routingProfile?: RoutingProfile;
        allowClaimHalfOpenProbe?: boolean;
      } = Date.now(),
): Promise<UpstreamChannelRuntime[]> {
  const nowMs = typeof nowOrOpts === "number" ? nowOrOpts : (nowOrOpts.nowMs ?? Date.now());
  const routingProfile: RoutingProfile =
    typeof nowOrOpts === "number" ? "balanced" : (nowOrOpts.routingProfile ?? "balanced");
  const allowClaimHalfOpenProbe =
    typeof nowOrOpts === "number" ? true : (nowOrOpts.allowClaimHalfOpenProbe ?? true);

  let hasEconomicsTables = true;
  let rows: UpstreamChannelDbRow[];
  try {
    const res = await db
      .prepare(
        `SELECT c.id, c.name, c.base_url, c.protocol, c.api_key_enc, c.models_json, c.model_mapping_json,
                c.priority, c.weight, c.status, c.timeout_ms, c.consecutive_failures,
                c.last_error_code, c.last_error_at, c.notes,
                e.supplier_slug, e.quality_tier, e.cost_input_micro, e.cost_output_micro,
                e.cost_cache_read_micro, e.cost_cache_write_micro,
                e.observed_ttft_ms, e.observed_cache_hit_bps,
                c.created_at, c.updated_at
         FROM api_upstream_channels c
         LEFT JOIN gw_channel_economics e ON e.channel_id = c.id
         WHERE c.status = 'active'
         ORDER BY c.priority ASC, c.id ASC`,
      )
      .all<UpstreamChannelDbRow>();
    rows = res.results ?? [];
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    hasEconomicsTables = false;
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
    rows = res.results ?? [];
  }

  const matching = rows
    .map(mapUpstreamChannelRuntime)
    .filter((ch) => {
      const protoOk = ch.protocol === "both" || ch.protocol === endpointProtocol;
      if (!protoOk) return false;
      return ch.models.includes("*") || ch.models.includes(modelId);
    });

  if (matching.length === 0) return [];

  // Legacy 0016-only path: use simple consecutive_failures cooldown + priority + weighted shuffle
  if (!hasEconomicsTables) {
    if (matching.length === 1) return matching;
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

  // Phase 1 path: Multi-source circuit breaker filtering + single half-open CAS probe + 5-tier routing
  const circuitMap = new Map<number, CircuitStateDbRow>();
  try {
    const csRes = await db
      .prepare(
        `SELECT channel_id, state, revision, open_until, half_open_lease_until, fail_reason, updated_at
         FROM gw_circuit_states
         WHERE model_id = ? AND protocol = ?`,
      )
      .bind(modelId, endpointProtocol)
      .all<CircuitStateDbRow>();
    for (const row of csRes.results ?? []) {
      circuitMap.set(Number(row.channel_id), row);
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const eligible: UpstreamChannelRuntime[] = [];
  const probes: UpstreamChannelRuntime[] = [];

  for (const ch of matching) {
    const cs = circuitMap.get(ch.id);
    if (!cs || cs.state === "closed") {
      eligible.push(ch);
      continue;
    }

    if (cs.state === "open") {
      const openUntil = Number(cs.open_until ?? 0);
      if (openUntil > nowMs) {
        // Circuit is actively open -> exclude from routing
        continue;
      }
      if (!allowClaimHalfOpenProbe) {
        // Pre-check mode: report availability without CAS-claiming the half_open lease
        probes.push({ ...ch, isHalfOpenProbe: false });
        continue;
      }
      // Cooldown elapsed -> attempt single half_open probe via CAS on revision
      const leaseUntil = nowMs + CIRCUIT_HALF_OPEN_LEASE_MS;
      const casRes = await db
        .prepare(
          `UPDATE gw_circuit_states
           SET state = 'half_open',
               revision = revision + 1,
               half_open_lease_until = ?,
               updated_at = ?
           WHERE channel_id = ? AND model_id = ? AND protocol = ?
             AND state = 'open' AND revision = ?`,
        )
        .bind(leaseUntil, nowMs, ch.id, modelId, endpointProtocol, cs.revision)
        .run();
      if (Number(casRes.meta?.changes ?? 0) === 1) {
        probes.push({ ...ch, isHalfOpenProbe: true });
      }
      continue;
    }

    if (cs.state === "half_open") {
      const leaseUntil = Number(cs.half_open_lease_until ?? 0);
      if (leaseUntil > nowMs) {
        // Another request currently holds the half_open probe lease -> skip
        continue;
      }
      if (!allowClaimHalfOpenProbe) {
        // Pre-check mode: report availability without mutating the expired lease
        probes.push({ ...ch, isHalfOpenProbe: false });
        continue;
      }
      // Expired lease -> atomically reclaim half_open probe via CAS on revision
      const nextLease = nowMs + CIRCUIT_HALF_OPEN_LEASE_MS;
      const casRes = await db
        .prepare(
          `UPDATE gw_circuit_states
           SET revision = revision + 1,
               half_open_lease_until = ?,
               updated_at = ?
           WHERE channel_id = ? AND model_id = ? AND protocol = ?
             AND state = 'half_open' AND revision = ?`,
        )
        .bind(nextLease, nowMs, ch.id, modelId, endpointProtocol, cs.revision)
        .run();
      if (Number(casRes.meta?.changes ?? 0) === 1) {
        probes.push({ ...ch, isHalfOpenProbe: true });
      }
    }
  }

  if (eligible.length === 0 && probes.length === 0) {
    return [];
  }

  // Load 24h channel health metrics for intelligent profile ranking
  const healthMap = new Map<number, { okCnt: number; failCnt: number; avgTtftMs: number | null }>();
  const since24h = nowMs - 86_400_000;
  try {
    const modelHealthRes = await db
      .prepare(
        `SELECT channel_id,
                SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS ok_cnt,
                SUM(CASE WHEN outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_cnt,
                AVG(CASE WHEN outcome = 'ok' AND ttft_ms IS NOT NULL THEN ttft_ms END) AS avg_ttft_ms
         FROM gw_channel_health_events
         WHERE model_id = ? AND protocol = ? AND created_at >= ?
         GROUP BY channel_id`,
      )
      .bind(modelId, endpointProtocol, since24h)
      .all<ChannelHealthAggDbRow>();
    for (const r of modelHealthRes.results ?? []) {
      healthMap.set(Number(r.channel_id), {
        okCnt: Math.max(0, Math.trunc(Number(r.ok_cnt) || 0)),
        failCnt: Math.max(0, Math.trunc(Number(r.fail_cnt) || 0)),
        avgTtftMs:
          r.avg_ttft_ms !== null && r.avg_ttft_ms !== undefined && Number.isFinite(Number(r.avg_ttft_ms))
            ? Math.round(Number(r.avg_ttft_ms))
            : null,
      });
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const getSuccessRate = (ch: UpstreamChannelRuntime): number | null => {
    const h = healthMap.get(ch.id);
    if (!h) return null;
    const tot = h.okCnt + h.failCnt;
    return tot > 0 ? h.okCnt / tot : null;
  };

  const getTtftMs = (ch: UpstreamChannelRuntime): number | null => {
    const h = healthMap.get(ch.id);
    if (h?.avgTtftMs !== null && h?.avgTtftMs !== undefined) return h.avgTtftMs;
    return ch.observedTtftMs;
  };

  let rankedEligible: UpstreamChannelRuntime[];
  if (eligible.length <= 1) {
    rankedEligible = eligible;
  } else if (routingProfile === "verified") {
    rankedEligible = sortByBucketAndWeightedShuffle(
      eligible,
      (ch) => {
        const tier = qualityTierRank(ch.qualityTier);
        const sr = getSuccessRate(ch);
        const srPenalty = sr !== null ? Math.round((1 - sr) * 100) : 5;
        return tier * 1000 + srPenalty;
      },
      "asc",
    );
  } else if (routingProfile === "economy") {
    rankedEligible = sortByBucketAndWeightedShuffle(
      eligible,
      (ch) => (ch.costInputMicro !== null ? ch.costInputMicro : Number.MAX_SAFE_INTEGER),
      "asc",
    );
  } else if (routingProfile === "stable") {
    rankedEligible = sortByBucketAndWeightedShuffle(
      eligible,
      (ch) => {
        const sr = getSuccessRate(ch);
        return Math.round((sr !== null ? sr : 0.9) * 10_000);
      },
      "desc",
    );
  } else if (routingProfile === "fast") {
    rankedEligible = sortByBucketAndWeightedShuffle(
      eligible,
      (ch) => {
        const ttft = getTtftMs(ch);
        return ttft !== null ? ttft : Number.MAX_SAFE_INTEGER;
      },
      "asc",
    );
  } else {
    // balanced: composite 0.35*P + 0.45*S + 0.20*L; falls back cleanly to priority when cold
    const costs = eligible
      .map((c) => c.costInputMicro)
      .filter((v): v is number => v !== null);
    const ttfts = eligible
      .map((c) => getTtftMs(c))
      .filter((v): v is number => v !== null);
    const hasAnyHealth = eligible.some((c) => getSuccessRate(c) !== null);
    const isCold = costs.length === 0 && ttfts.length === 0 && !hasAnyHealth;

    if (isCold) {
      rankedEligible = sortByBucketAndWeightedShuffle(eligible, (ch) => ch.priority, "asc");
    } else {
      const minCost = costs.length > 0 ? Math.min(...costs) : 0;
      const maxCost = costs.length > 0 ? Math.max(...costs) : 0;
      const minTtft = ttfts.length > 0 ? Math.min(...ttfts) : 0;
      const maxTtft = ttfts.length > 0 ? Math.max(...ttfts) : 0;

      rankedEligible = sortByBucketAndWeightedShuffle(
        eligible,
        (ch) => {
          const P =
            ch.costInputMicro === null
              ? 0.5
              : maxCost === minCost
                ? 1
                : (maxCost - ch.costInputMicro) / (maxCost - minCost);
          const sr = getSuccessRate(ch);
          const baseS = sr !== null ? sr : 0.9;
          const S = Math.min(1, baseS + (ch.qualityTier === "verified" ? 0.05 : 0));
          const ttft = getTtftMs(ch);
          const L =
            ttft === null
              ? 0.5
              : maxTtft === minTtft
                ? 1
                : (maxTtft - ttft) / (maxTtft - minTtft);
          const composite = 0.35 * P + 0.45 * S + 0.2 * L;
          return Math.round(composite * 1000);
        },
        "desc",
      );
    }
  }

  // Place any claimed half_open probe channel first so the single probe actually executes
  // (with seamless failover to rankedEligible if the probe fails).
  return probes.length > 0 ? [...probes, ...rankedEligible] : rankedEligible;
}

export async function recordGatewayAttempt(
  db: D1Database,
  input: GatewayAttemptInput,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO gw_attempts (
           request_id, seq, channel_id, result, http_status, error_code,
           ttft_ms, latency_ms, purchase_micro
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.requestId,
        Math.max(1, Math.trunc(input.seq)),
        input.channelId,
        input.result.slice(0, 64),
        input.httpStatus,
        input.errorCode ? input.errorCode.slice(0, 64) : null,
        input.ttftMs !== null && Number.isFinite(input.ttftMs) ? Math.max(0, Math.round(input.ttftMs)) : null,
        Math.max(0, Math.round(input.latencyMs)),
        input.purchaseMicro !== null && Number.isFinite(input.purchaseMicro)
          ? Math.max(0, Math.trunc(input.purchaseMicro))
          : null,
      )
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) {
      // Non-fatal attempt log failure
    }
  }
}

export async function recordChannelHealthEventAndEvaluateCircuit(
  db: D1Database,
  input: HealthEventInput,
): Promise<void> {
  const nowMs = input.nowMs ?? Date.now();
  const ttftMs =
    input.ttftMs !== undefined && input.ttftMs !== null && Number.isFinite(input.ttftMs)
      ? Math.max(0, Math.round(input.ttftMs))
      : null;
  const latencyMs = Math.max(0, Math.round(input.latencyMs ?? 0));
  const errorCode = input.errorCode ? input.errorCode.slice(0, 64) : null;

  try {
    await db
      .prepare(
        `INSERT INTO gw_channel_health_events (
           channel_id, model_id, protocol, username, ip_cluster,
           outcome, error_code, ttft_ms, latency_ms, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.channelId,
        input.modelId,
        input.protocol,
        normalizeUsername(input.username),
        input.ipCluster.slice(0, 64),
        input.outcome,
        errorCode,
        ttftMs,
        latencyMs,
        nowMs,
      )
      .run();

    if (input.outcome === "ok") {
      if (ttftMs !== null) {
        await db
          .prepare(
            `UPDATE gw_channel_economics
             SET observed_ttft_ms = CASE
                   WHEN observed_ttft_ms IS NULL THEN ?
                   ELSE CAST(ROUND(observed_ttft_ms * 0.7 + ? * 0.3) AS INTEGER)
                 END,
                 updated_at = datetime('now')
             WHERE channel_id = ?`,
          )
          .bind(ttftMs, ttftMs, input.channelId)
          .run()
          .catch(() => undefined);
      }

      // Close circuit ONLY on verified half_open probe completion or after an open circuit's cooldown elapsed.
      // A stale pre-outage `ok` MUST NOT close an actively open or probing circuit.
      await db
        .prepare(
          `UPDATE gw_circuit_states
           SET state = 'closed',
               revision = 1,
               open_until = NULL,
               half_open_lease_until = NULL,
               fail_reason = NULL,
               updated_at = ?
           WHERE channel_id = ? AND model_id = ? AND protocol = ?
             AND ((state = 'half_open' AND ? = 1) OR (state = 'open' AND open_until <= ?))`,
        )
        .bind(
          nowMs,
          input.channelId,
          input.modelId,
          input.protocol,
          input.isHalfOpenProbe ? 1 : 0,
          nowMs,
        )
        .run();
      return;
    }

    if (input.outcome !== "attributable_fail") {
      // client_error never trips circuit breaker
      return;
    }

    const existingCircuit = await db
      .prepare(
        `SELECT channel_id, state, revision, open_until, half_open_lease_until, fail_reason, updated_at
         FROM gw_circuit_states
         WHERE channel_id = ? AND model_id = ? AND protocol = ?
         LIMIT 1`,
      )
      .bind(input.channelId, input.modelId, input.protocol)
      .first<CircuitStateDbRow>();

    // Only a genuine half_open probe failure may take the half_open -> open fast-path.
    // Non-probe stale failures MUST NOT poison an active half_open probe!
    if (input.isHalfOpenProbe === true) {
      const prevRev = existingCircuit ? Math.max(1, Math.trunc(Number(existingCircuit.revision) || 1)) : 1;
      const exponent = Math.min(4, Math.floor(Math.max(0, prevRev - 1) / 2));
      const backoffMs = Math.min(CIRCUIT_MAX_OPEN_MS, CIRCUIT_BASE_OPEN_MS * Math.pow(2, exponent));
      const openUntil = nowMs + backoffMs;
      await db
        .prepare(
          `INSERT INTO gw_circuit_states (
             channel_id, model_id, protocol, state, revision, open_until,
             half_open_lease_until, fail_reason, updated_at
           ) VALUES (?, ?, ?, 'open', 2, ?, NULL, ?, ?)
           ON CONFLICT(channel_id, model_id, protocol) DO UPDATE SET
             state = 'open',
             revision = revision + 1,
             open_until = excluded.open_until,
             half_open_lease_until = NULL,
             fail_reason = excluded.fail_reason,
             updated_at = excluded.updated_at
           WHERE gw_circuit_states.state = 'half_open'
              OR gw_circuit_states.state = 'closed'
              OR (gw_circuit_states.state = 'open' AND gw_circuit_states.open_until <= excluded.updated_at)`,
        )
        .bind(
          input.channelId,
          input.modelId,
          input.protocol,
          openUntil,
          errorCode || "half_open_probe_failed",
          nowMs,
        )
        .run();
      return;
    }

    // If circuit is currently half_open or actively open, non-probe failures must not overwrite it
    if (
      existingCircuit?.state === "half_open" ||
      (existingCircuit?.state === "open" && Number(existingCircuit.open_until ?? 0) > nowMs)
    ) {
      return;
    }

    // Multi-source anti-poison-pill evaluation over the last 5 minutes:
    // Require attributable_fails >= 3 AND distinct_usernames >= 2
    // AND attributable_fail rate >= 50% (a single user switching networks cannot solo-trip).
    const windowStart = nowMs - CIRCUIT_WINDOW_MS;
    const agg = await db
      .prepare(
        `SELECT
           SUM(CASE WHEN outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_cnt,
           SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS ok_cnt,
           COUNT(DISTINCT CASE WHEN outcome = 'attributable_fail' THEN username END) AS distinct_users
         FROM gw_channel_health_events
         WHERE channel_id = ? AND model_id = ? AND protocol = ? AND created_at >= ?`,
      )
      .bind(input.channelId, input.modelId, input.protocol, windowStart)
      .first<{
        fail_cnt: number;
        ok_cnt: number;
        distinct_users: number;
      }>();

    const failCnt = Math.max(0, Math.trunc(Number(agg?.fail_cnt) || 0));
    const okCnt = Math.max(0, Math.trunc(Number(agg?.ok_cnt) || 0));
    const distinctUsers = Math.max(0, Math.trunc(Number(agg?.distinct_users) || 0));
    const denom = failCnt + okCnt;

    if (
      failCnt >= 3 &&
      distinctUsers >= 2 &&
      denom > 0 &&
      failCnt / denom >= 0.5
    ) {
      const prevRev = existingCircuit ? Math.max(1, Math.trunc(Number(existingCircuit.revision) || 1)) : 1;
      const exponent = Math.min(4, Math.floor(Math.max(0, prevRev - 1) / 2));
      const backoffMs = Math.min(CIRCUIT_MAX_OPEN_MS, CIRCUIT_BASE_OPEN_MS * Math.pow(2, exponent));
      const openUntil = nowMs + backoffMs;
      await db
        .prepare(
          `INSERT INTO gw_circuit_states (
             channel_id, model_id, protocol, state, revision, open_until,
             half_open_lease_until, fail_reason, updated_at
           ) VALUES (?, ?, ?, 'open', 2, ?, NULL, ?, ?)
           ON CONFLICT(channel_id, model_id, protocol) DO UPDATE SET
             state = 'open',
             revision = revision + 1,
             open_until = excluded.open_until,
             half_open_lease_until = NULL,
             fail_reason = excluded.fail_reason,
             updated_at = excluded.updated_at
           WHERE gw_circuit_states.state = 'closed'
              OR (gw_circuit_states.state = 'open' AND gw_circuit_states.open_until <= excluded.updated_at)`,
        )
        .bind(
          input.channelId,
          input.modelId,
          input.protocol,
          openUntil,
          errorCode || "multi_source_fail_threshold",
          nowMs,
        )
        .run();
    }
  } catch (err) {
    if (!isMissingTableError(err)) {
      // Non-fatal health/circuit telemetry update
    }
  }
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

interface ChannelEconomicsPatch {
  hasAnyField: boolean;
  supplierSlug: string;
  qualityTier: ChannelQualityTier;
  costInputMicro: number | null;
  costOutputMicro: number | null;
  costCacheReadMicro: number | null;
  costCacheWriteMicro: number | null;
}

function parseOptionalRateMicro(
  body: Record<string, unknown>,
  cnyField: string,
  microField: string,
  fallback: number | null,
): { ok: true; present: boolean; value: number | null } | { ok: false; message: string } {
  const hasCny = cnyField in body && body[cnyField] !== undefined;
  const hasMicro = microField in body && body[microField] !== undefined;
  if (!hasCny && !hasMicro) {
    return { ok: true, present: false, value: fallback };
  }
  const raw = hasCny ? body[cnyField] : body[microField];
  if (raw === null || raw === "") {
    return { ok: true, present: true, value: null };
  }
  if (hasCny) {
    const n = parseNonNegativeNumber(raw, 100_000);
    if (n === null) {
      return { ok: false, message: `${cnyField} 必须为非负数字或 null` };
    }
    return { ok: true, present: true, value: cnyToMicro(n) };
  }
  const m = parseStrictInt(raw, 0, 100_000_000_000);
  if (m === null) {
    return { ok: false, message: `${microField} 必须为非负整数或 null` };
  }
  return { ok: true, present: true, value: m };
}

function validateChannelEconomicsInput(
  body: Record<string, unknown>,
  existing?: UpstreamChannelRuntime | null,
): { ok: true; value: ChannelEconomicsPatch } | { ok: false; error: string; message: string } {
  let hasAnyField = false;
  let supplierSlug = existing?.supplierSlug ?? "";
  if ("supplierSlug" in body && body.supplierSlug !== undefined) {
    hasAnyField = true;
    supplierSlug = body.supplierSlug === null ? "" : sanitizeText(body.supplierSlug, 64);
  }

  let qualityTier: ChannelQualityTier = existing?.qualityTier ?? "standard";
  if ("qualityTier" in body && body.qualityTier !== undefined) {
    hasAnyField = true;
    if (typeof body.qualityTier !== "string") {
      return {
        ok: false,
        error: "invalid_quality_tier",
        message: "qualityTier 仅支持 verified、standard 或 economy",
      };
    }
    const norm = body.qualityTier.trim().toLowerCase() as ChannelQualityTier;
    if (!VALID_QUALITY_TIERS.has(norm)) {
      return {
        ok: false,
        error: "invalid_quality_tier",
        message: "qualityTier 仅支持 verified、standard 或 economy",
      };
    }
    qualityTier = norm;
  }

  const cIn = parseOptionalRateMicro(
    body,
    "costInputCnyPerM",
    "costInputMicro",
    existing?.costInputMicro ?? null,
  );
  if (!cIn.ok) return { ok: false, error: "invalid_cost_input", message: cIn.message };
  if (cIn.present) hasAnyField = true;

  const cOut = parseOptionalRateMicro(
    body,
    "costOutputCnyPerM",
    "costOutputMicro",
    existing?.costOutputMicro ?? null,
  );
  if (!cOut.ok) return { ok: false, error: "invalid_cost_output", message: cOut.message };
  if (cOut.present) hasAnyField = true;

  const cRead = parseOptionalRateMicro(
    body,
    "costCacheReadCnyPerM",
    "costCacheReadMicro",
    existing?.costCacheReadMicro ?? null,
  );
  if (!cRead.ok) return { ok: false, error: "invalid_cost_cache_read", message: cRead.message };
  if (cRead.present) hasAnyField = true;

  const cWrite = parseOptionalRateMicro(
    body,
    "costCacheWriteCnyPerM",
    "costCacheWriteMicro",
    existing?.costCacheWriteMicro ?? null,
  );
  if (!cWrite.ok) return { ok: false, error: "invalid_cost_cache_write", message: cWrite.message };
  if (cWrite.present) hasAnyField = true;

  return {
    ok: true,
    value: {
      hasAnyField,
      supplierSlug,
      qualityTier,
      costInputMicro: cIn.value,
      costOutputMicro: cOut.value,
      costCacheReadMicro: cRead.value,
      costCacheWriteMicro: cWrite.value,
    },
  };
}

async function upsertChannelEconomicsGraceful(
  db: D1Database,
  channelId: number,
  econ: ChannelEconomicsPatch,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO gw_channel_economics (
           channel_id, supplier_slug, quality_tier,
           cost_input_micro, cost_output_micro, cost_cache_read_micro, cost_cache_write_micro,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(channel_id) DO UPDATE SET
           supplier_slug = excluded.supplier_slug,
           quality_tier = excluded.quality_tier,
           cost_input_micro = excluded.cost_input_micro,
           cost_output_micro = excluded.cost_output_micro,
           cost_cache_read_micro = excluded.cost_cache_read_micro,
           cost_cache_write_micro = excluded.cost_cache_write_micro,
           updated_at = datetime('now')`,
      )
      .bind(
        channelId,
        econ.supplierSlug,
        econ.qualityTier,
        econ.costInputMicro,
        econ.costOutputMicro,
        econ.costCacheReadMicro,
        econ.costCacheWriteMicro,
      )
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

async function fetchChannelWithEconomicsByWhere(
  db: D1Database,
  whereSql: string,
  bindings: unknown[],
): Promise<UpstreamChannelDbRow | null> {
  try {
    return await db
      .prepare(
        `SELECT c.id, c.name, c.base_url, c.protocol, c.api_key_enc, c.models_json, c.model_mapping_json,
                c.priority, c.weight, c.status, c.timeout_ms, c.consecutive_failures,
                c.last_error_code, c.last_error_at, c.notes,
                e.supplier_slug, e.quality_tier, e.cost_input_micro, e.cost_output_micro,
                e.cost_cache_read_micro, e.cost_cache_write_micro,
                e.observed_ttft_ms, e.observed_cache_hit_bps,
                c.created_at, c.updated_at
         FROM api_upstream_channels c
         LEFT JOIN gw_channel_economics e ON e.channel_id = c.id
         WHERE ${whereSql}
         LIMIT 1`,
      )
      .bind(...bindings)
      .first<UpstreamChannelDbRow>();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const legacyWhere = whereSql.replace(/\bc\./g, "");
    return db
      .prepare(
        `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
                priority, weight, status, timeout_ms, consecutive_failures,
                last_error_code, last_error_at, notes, created_at, updated_at
         FROM api_upstream_channels
         WHERE ${legacyWhere}
         LIMIT 1`,
      )
      .bind(...bindings)
      .first<UpstreamChannelDbRow>();
  }
}

export async function listUpstreamChannelsForAdmin(
  db: D1Database,
): Promise<UpstreamChannelAdminView[]> {
  try {
    const res = await db
      .prepare(
        `SELECT c.id, c.name, c.base_url, c.protocol, c.api_key_enc, c.models_json, c.model_mapping_json,
                c.priority, c.weight, c.status, c.timeout_ms, c.consecutive_failures,
                c.last_error_code, c.last_error_at, c.notes,
                e.supplier_slug, e.quality_tier, e.cost_input_micro, e.cost_output_micro,
                e.cost_cache_read_micro, e.cost_cache_write_micro,
                e.observed_ttft_ms, e.observed_cache_hit_bps,
                c.created_at, c.updated_at
         FROM api_upstream_channels c
         LEFT JOIN gw_channel_economics e ON e.channel_id = c.id
         ORDER BY c.priority ASC, c.id ASC`,
      )
      .all<UpstreamChannelDbRow>();
    return (res.results ?? []).map((row) => toAdminChannelView(mapUpstreamChannelRuntime(row)));
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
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

  const existingRow = await fetchChannelWithEconomicsByWhere(db, "c.name = ?", [name]);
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

  const econRes = validateChannelEconomicsInput(body, existing);
  if (!econRes.ok) {
    return { ok: false, error: econRes.error, message: econRes.message, status: 400 };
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

  const baseSaved = await fetchChannelWithEconomicsByWhere(db, "c.name = ?", [name]);
  if (!baseSaved) {
    return { ok: false, error: "channel_save_failed", message: "保存上游渠道失败", status: 503 };
  }

  if (econRes.value.hasAnyField) {
    await upsertChannelEconomicsGraceful(db, Number(baseSaved.id), econRes.value);
  }

  const saved = (await fetchChannelWithEconomicsByWhere(db, "c.id = ?", [baseSaved.id])) ?? baseSaved;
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
  const existingRow = await fetchChannelWithEconomicsByWhere(db, "c.id = ?", [id]);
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

  const econRes = validateChannelEconomicsInput(body, existing);
  if (!econRes.ok) {
    return { ok: false, error: econRes.error, message: econRes.message, status: 400 };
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

  if (econRes.value.hasAnyField) {
    await upsertChannelEconomicsGraceful(db, id, econRes.value);
  }

  if (resetFailures) {
    await db
      .prepare(
        `UPDATE gw_circuit_states
         SET state = 'closed', revision = 1, open_until = NULL,
             half_open_lease_until = NULL, fail_reason = NULL, updated_at = ?
         WHERE channel_id = ?`,
      )
      .bind(Date.now(), id)
      .run()
      .catch(() => undefined);
  }

  const updated = await fetchChannelWithEconomicsByWhere(db, "c.id = ?", [id]);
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
  opts?: { status?: string; batchNote?: string; limit?: number },
): Promise<RedemptionCodeAdminItem[]> {
  const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 100)));
  const rawStatus = (opts?.status || "").trim().toLowerCase();
  const useStatus = VALID_CODE_STATUSES.has(rawStatus as RedemptionCodeStatus) ? rawStatus : null;
  const batchNote = sanitizeText(opts?.batchNote, 200);

  const clauses: string[] = [];
  const params: unknown[] = [];
  if (useStatus) {
    clauses.push("status = ?");
    params.push(useStatus);
  }
  if (batchNote) {
    clauses.push("batch_note = ?");
    params.push(batchNote);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(limit);

  const stmt = db
    .prepare(
      `SELECT code_hint, amount_micro, batch_note, status, redeemed_by,
              redeemed_at, expires_at, created_by, created_at
       FROM api_redemption_codes
       ${whereSql}
       ORDER BY created_at DESC, code_hint ASC
       LIMIT ?`,
    )
    .bind(...params);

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

export async function revokeRedemptionCodesForAdmin(
  db: D1Database,
  rawInput: unknown,
): Promise<
  | {
      ok: true;
      scope: "batch" | "code" | "hash";
      target: string;
      revokedCount: number;
    }
  | { ok: false; error: string; message: string; status: 400 }
> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const body = rawInput as Record<string, unknown>;
  const rawCode = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  const rawHash = typeof body.codeHash === "string" ? body.codeHash.trim().toLowerCase() : "";
  const batchNote = sanitizeText(body.batchNote, 200);

  const provided = [rawCode ? 1 : 0, rawHash ? 1 : 0, batchNote ? 1 : 0].reduce((a, b) => a + b, 0);
  if (provided !== 1) {
    return {
      ok: false,
      error: "invalid_revoke_target",
      message: "请仅指定 code、codeHash 或 batchNote 其中一项",
      status: 400,
    };
  }

  if (rawCode) {
    if (rawCode.length < 8 || rawCode.length > 64) {
      return { ok: false, error: "invalid_code", message: "充值码格式无效", status: 400 };
    }
    const hash = await sha256Hex(rawCode);
    const res = await db
      .prepare(
        `UPDATE api_redemption_codes
         SET status = 'revoked'
         WHERE code_hash = ? AND status = 'active'`,
      )
      .bind(hash)
      .run();
    const revokedCount = Number(res.meta?.changes ?? 0);
    return {
      ok: true,
      scope: "code",
      target: `${rawCode.slice(0, 7)}...${rawCode.slice(-4)}`,
      revokedCount,
    };
  }

  if (rawHash) {
    if (!/^[0-9a-f]{64}$/.test(rawHash)) {
      return { ok: false, error: "invalid_code_hash", message: "codeHash 必须为 64 位十六进制 SHA-256", status: 400 };
    }
    const res = await db
      .prepare(
        `UPDATE api_redemption_codes
         SET status = 'revoked'
         WHERE code_hash = ? AND status = 'active'`,
      )
      .bind(rawHash)
      .run();
    const revokedCount = Number(res.meta?.changes ?? 0);
    return {
      ok: true,
      scope: "hash",
      target: `${rawHash.slice(0, 12)}...`,
      revokedCount,
    };
  }

  const res = await db
    .prepare(
      `UPDATE api_redemption_codes
       SET status = 'revoked'
       WHERE batch_note = ? AND status = 'active'`,
    )
    .bind(batchNote)
    .run();
  const revokedCount = Number(res.meta?.changes ?? 0);
  return {
    ok: true,
    scope: "batch",
    target: batchNote,
    revokedCount,
  };
}

// ================= USER USAGE & LEDGER (STRICTLY ZERO CHANNEL LEAK) =================

export async function listUserUsageLogs(
  db: D1Database,
  username: string,
  limit = 50,
): Promise<UsageLogPublicItem[]> {
  const uname = normalizeUsername(username);
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  let rows: UsageLogDbRow[];
  try {
    const res = await db
      .prepare(
        `SELECT l.id, l.request_id, l.username, l.key_id, l.model_id, l.endpoint,
                l.prompt_tokens, l.completion_tokens, l.cached_tokens,
                COALESCE(o.cache_write_tokens, 0) AS cache_write_tokens,
                COALESCE(o.is_free_trial, 0) AS is_free_trial,
                l.cost_micro, l.latency_ms, l.http_status, l.error_code, l.created_at
         FROM api_usage_logs l
         LEFT JOIN gw_orders o ON o.request_id = l.request_id
         WHERE l.username = ?
         ORDER BY l.id DESC
         LIMIT ?`,
      )
      .bind(uname, safeLimit)
      .all<UsageLogDbRow>();
    rows = res.results ?? [];
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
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
    rows = res.results ?? [];
  }

  return rows.map((r) => {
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
      cacheWriteTokens: Math.max(0, Math.trunc(Number(r.cache_write_tokens) || 0)),
      isFreeTrial: Boolean(r.is_free_trial),
      costMicro,
      costCny: microToCny(costMicro),
      latencyMs: Math.max(0, Math.trunc(Number(r.latency_ms) || 0)),
      httpStatus: Math.trunc(Number(r.http_status) || 200),
      errorCode: r.error_code ?? null,
      createdAt: r.created_at,
    };
  });
}

// ================= FREE TRIAL QUOTA SYSTEM =================

interface FreeCampaignDbRow {
  id: string;
  model_id: string;
  model_display_name?: string | null;
  display_title: string;
  daily_calls: number;
  daily_tokens: number;
  total_budget_tokens: number;
  used_tokens: number;
  enabled: number;
  starts_at: string;
  ends_at: string;
}

function mapFreeCampaignPublic(row: FreeCampaignDbRow): GatewayFreeCampaignPublic {
  const totalBudget = Math.max(1, Math.trunc(Number(row.total_budget_tokens) || 1));
  const used = Math.max(0, Math.trunc(Number(row.used_tokens) || 0));
  const remPct = Math.max(
    0,
    Math.min(100, Number((((totalBudget - used) / totalBudget) * 100).toFixed(1))),
  );
  return {
    id: row.id,
    modelId: row.model_id,
    modelDisplayName:
      (typeof row.model_display_name === "string" && row.model_display_name.trim()) ||
      row.display_title ||
      row.model_id,
    displayTitle: row.display_title || row.model_id,
    dailyCalls: Math.max(1, Math.trunc(Number(row.daily_calls) || 1)),
    dailyTokens: Math.max(1, Math.trunc(Number(row.daily_tokens) || 1)),
    remainingPercent: remPct,
    resetNote: "北京时间 0 点重置",
    endsAt: row.ends_at,
  };
}

export async function getActiveFreeCampaignForModel(
  db: D1Database,
  modelId: string,
): Promise<GatewayFreeCampaignPublic | null> {
  try {
    const row = await db
      .prepare(
        `SELECT c.id, c.model_id, m.display_name AS model_display_name, c.display_title,
                c.daily_calls, c.daily_tokens, c.total_budget_tokens, c.used_tokens,
                c.enabled, c.starts_at, c.ends_at
         FROM gw_free_campaigns c
         LEFT JOIN api_models m ON m.id = c.model_id
         WHERE c.model_id = ?
           AND c.enabled = 1
           AND datetime(c.starts_at) <= datetime('now')
           AND datetime(c.ends_at) > datetime('now')
           AND c.used_tokens < c.total_budget_tokens
         ORDER BY c.id ASC
         LIMIT 1`,
      )
      .bind(modelId.trim())
      .first<FreeCampaignDbRow>();
    return row ? mapFreeCampaignPublic(row) : null;
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

export async function getPrimaryActiveFreeCampaign(
  db: D1Database,
): Promise<GatewayFreeCampaignPublic | null> {
  try {
    const row = await db
      .prepare(
        `SELECT c.id, c.model_id, m.display_name AS model_display_name, c.display_title,
                c.daily_calls, c.daily_tokens, c.total_budget_tokens, c.used_tokens,
                c.enabled, c.starts_at, c.ends_at
         FROM gw_free_campaigns c
         LEFT JOIN api_models m ON m.id = c.model_id
         WHERE c.enabled = 1
           AND datetime(c.starts_at) <= datetime('now')
           AND datetime(c.ends_at) > datetime('now')
           AND c.used_tokens < c.total_budget_tokens
         ORDER BY c.id ASC
         LIMIT 1`,
      )
      .first<FreeCampaignDbRow>();
    return row ? mapFreeCampaignPublic(row) : null;
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

export async function reserveFreeTrialSlotAtomically(
  db: D1Database,
  input: {
    campaignId: string;
    requestId: string;
    username: string;
    keyId: number;
    modelId: string;
    endpoint: string;
    routingProfile?: RoutingProfile;
    bjDay?: string;
  },
): Promise<{ reserved: true; campaignId: string; bjDay: string } | { reserved: false }> {
  const uname = normalizeUsername(input.username);
  const bjDay = input.bjDay ?? getBeijingDayString();
  const routingProfile: RoutingProfile = input.routingProfile ?? "balanced";

  try {
    const batchRes = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO gw_free_daily_usage (campaign_id, username, bj_day)
           VALUES (?, ?, ?)`,
        )
        .bind(input.campaignId, uname, bjDay),
      db
        .prepare(
          `INSERT INTO gw_orders (
             request_id, username, key_id, model_id, endpoint, routing_profile,
             is_free_trial, hold_micro, state, expires_at
           )
           SELECT ?, ?, ?, ?, ?, ?, 1, 0, 'held', datetime('now', '+15 minutes')
           WHERE EXISTS (
             SELECT 1
             FROM gw_free_campaigns c
             JOIN gw_free_daily_usage u
               ON u.campaign_id = c.id AND u.username = ? AND u.bj_day = ?
             WHERE c.id = ?
               AND c.enabled = 1
               AND datetime(c.starts_at) <= datetime('now')
               AND datetime(c.ends_at) > datetime('now')
               AND c.used_tokens < c.total_budget_tokens
               AND u.attempts < (c.daily_calls * 3)
               AND (
                 (u.successes + u.inflight < c.daily_calls AND u.used_tokens < c.daily_tokens)
                 OR (
                   u.inflight < 1
                   AND COALESCE((SELECT SUM(delta_tokens) FROM gw_free_bonus_ledger WHERE username = ?), 0) > 0
                 )
               )
           )`,
        )
        .bind(
          input.requestId,
          uname,
          input.keyId,
          input.modelId,
          input.endpoint,
          routingProfile,
          uname,
          bjDay,
          input.campaignId,
          uname,
        ),
      db
        .prepare(
          `UPDATE gw_free_daily_usage
           SET attempts = attempts + 1,
               inflight = inflight + 1,
               updated_at = datetime('now')
           WHERE campaign_id = ? AND username = ? AND bj_day = ?
             AND EXISTS (
               SELECT 1 FROM gw_orders
               WHERE request_id = ? AND state = 'held' AND is_free_trial = 1
             )`,
        )
        .bind(input.campaignId, uname, bjDay, input.requestId),
    ]);

    if (Number(batchRes[1]?.meta?.changes ?? 0) === 1) {
      return { reserved: true, campaignId: input.campaignId, bjDay };
    }
    return { reserved: false };
  } catch (err) {
    if (isMissingTableError(err)) return { reserved: false };
    throw err;
  }
}

export async function getUserFreeQuotaView(
  db: D1Database,
  username: string,
  nowMs = Date.now(),
): Promise<GatewayFreeQuotaView> {
  const uname = normalizeUsername(username);
  await reapExpiredHeldOrdersForUser(db, uname).catch(() => 0);
  const bjDay = getBeijingDayString(nowMs);
  const [campaign, keyCountRow] = await Promise.all([
    getPrimaryActiveFreeCampaign(db),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM api_keys WHERE username = ? AND status = 'active'")
      .bind(uname)
      .first<{ cnt: number }>(),
  ]);

  const hasActiveKey = (Number(keyCountRow?.cnt) || 0) > 0;
  let bonusTokensRemaining = 0;
  try {
    const bonusRow = await db
      .prepare("SELECT COALESCE(SUM(delta_tokens), 0) AS total FROM gw_free_bonus_ledger WHERE username = ?")
      .bind(uname)
      .first<{ total: number }>();
    bonusTokensRemaining = Math.max(0, Math.trunc(Number(bonusRow?.total) || 0));
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  if (!campaign) {
    return {
      bjDay,
      campaign: null,
      dailyCallsUsed: 0,
      dailyCallsRemaining: 0,
      dailyAttemptsUsed: 0,
      dailyAttemptsLimit: 0,
      dailyTokensUsed: 0,
      dailyTokensLimit: 0,
      bonusTokensRemaining,
      hasActiveKey,
    };
  }

  let attempts = 0;
  let successes = 0;
  let inflight = 0;
  let usedTokens = 0;
  try {
    const uRow = await db
      .prepare(
        `SELECT attempts, successes, inflight, used_tokens
         FROM gw_free_daily_usage
         WHERE campaign_id = ? AND username = ? AND bj_day = ?
         LIMIT 1`,
      )
      .bind(campaign.id, uname, bjDay)
      .first<{ attempts: number; successes: number; inflight: number; used_tokens: number }>();
    if (uRow) {
      attempts = Math.max(0, Math.trunc(Number(uRow.attempts) || 0));
      successes = Math.max(0, Math.trunc(Number(uRow.successes) || 0));
      inflight = Math.max(0, Math.trunc(Number(uRow.inflight) || 0));
      usedTokens = Math.max(0, Math.trunc(Number(uRow.used_tokens) || 0));
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  return {
    bjDay,
    campaign,
    dailyCallsUsed: successes,
    dailyCallsRemaining: Math.max(0, campaign.dailyCalls - successes - inflight),
    dailyAttemptsUsed: attempts,
    dailyAttemptsLimit: campaign.dailyCalls * 3,
    dailyTokensUsed: usedTokens,
    dailyTokensLimit: campaign.dailyTokens,
    bonusTokensRemaining,
    hasActiveKey,
  };
}

// ================= PUBLIC GATEWAY STATUS (ZERO SUPPLIER LEAK) =================

export async function getGatewayPublicStatus(
  db: D1Database,
  endpoints: GatewayApiEndpoint[],
  nowMs = Date.now(),
): Promise<GatewayPublicStatus> {
  const since24h = nowMs - 86_400_000;
  const since1h = nowMs - 3_600_000;
  const [modelCntRow, chCntRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS cnt FROM api_models WHERE enabled = 1").first<{ cnt: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM api_upstream_channels WHERE status = 'active'")
      .first<{ cnt: number }>(),
  ]);

  const activeModelCount = Math.max(0, Math.trunc(Number(modelCntRow?.cnt) || 0));
  const activeChannelCount = Math.max(0, Math.trunc(Number(chCntRow?.cnt) || 0));

  let okCnt = 0;
  let failCnt = 0;
  let recent1hOk = 0;
  let recent1hFail = 0;
  let avgTtftMs24h: number | null = null;
  let openCircuitChannels = 0;

  try {
    const healthRow = await db
      .prepare(
        `SELECT
           SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS ok_cnt,
           SUM(CASE WHEN outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_cnt,
           SUM(CASE WHEN created_at >= ? AND outcome = 'ok' THEN 1 ELSE 0 END) AS ok_1h,
           SUM(CASE WHEN created_at >= ? AND outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_1h,
           AVG(CASE WHEN outcome = 'ok' AND ttft_ms IS NOT NULL THEN ttft_ms END) AS avg_ttft_ms,
           AVG(CASE WHEN created_at >= ? AND outcome = 'ok' AND ttft_ms IS NOT NULL THEN ttft_ms END) AS avg_ttft_1h
         FROM gw_channel_health_events
         WHERE created_at >= ?`,
      )
      .bind(since1h, since1h, since1h, since24h)
      .first<{
        ok_cnt: number;
        fail_cnt: number;
        ok_1h: number;
        fail_1h: number;
        avg_ttft_ms: number | null;
        avg_ttft_1h: number | null;
      }>();

    okCnt = Math.max(0, Math.trunc(Number(healthRow?.ok_cnt) || 0));
    failCnt = Math.max(0, Math.trunc(Number(healthRow?.fail_cnt) || 0));
    recent1hOk = Math.max(0, Math.trunc(Number(healthRow?.ok_1h) || 0));
    recent1hFail = Math.max(0, Math.trunc(Number(healthRow?.fail_1h) || 0));
    const chosenTtft =
      recent1hOk >= 5 &&
      healthRow?.avg_ttft_1h !== null &&
      healthRow?.avg_ttft_1h !== undefined &&
      Number.isFinite(Number(healthRow.avg_ttft_1h))
        ? Number(healthRow.avg_ttft_1h)
        : healthRow?.avg_ttft_ms !== null &&
            healthRow?.avg_ttft_ms !== undefined &&
            Number.isFinite(Number(healthRow.avg_ttft_ms))
          ? Number(healthRow.avg_ttft_ms)
          : null;
    if (chosenTtft !== null) {
      avgTtftMs24h = Math.round(chosenTtft);
    }

    // Use P50 median across recent successful requests so multi-second silent thinking models
    // do not skew the gateway's baseline responsiveness KPI.
    const recentTtftRes = await db
      .prepare(
        `SELECT ttft_ms
         FROM gw_channel_health_events
         WHERE created_at >= ? AND outcome = 'ok' AND ttft_ms IS NOT NULL AND ttft_ms > 0
         ORDER BY id DESC
         LIMIT 60`,
      )
      .bind(since24h)
      .all<{ ttft_ms: number }>();
    const samples = (recentTtftRes.results ?? [])
      .map((r) => Math.trunc(Number(r.ttft_ms) || 0))
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    if (samples.length >= 3) {
      const p50 = samples[Math.floor((samples.length - 1) / 2)]!;
      avgTtftMs24h = Math.round(p50);
    }

    const openRow = await db
      .prepare(
        `SELECT COUNT(DISTINCT channel_id) AS cnt
         FROM gw_circuit_states
         WHERE state = 'open' AND (open_until IS NULL OR open_until > ?)`,
      )
      .bind(nowMs)
      .first<{ cnt: number }>();
    openCircuitChannels = Math.max(0, Math.trunc(Number(openRow?.cnt) || 0));
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const total = okCnt + failCnt;
  const successRate24hPct =
    total > 0 ? Number(((okCnt / total) * 100).toFixed(2)) : null;

  const recent1hTotal = recent1hOk + recent1hFail;
  const recent1hPct = recent1hTotal > 0 ? (recent1hOk / recent1hTotal) * 100 : null;
  const activelyFailing =
    recent1hTotal >= 3
      ? (recent1hPct ?? 100) < 85
      : successRate24hPct !== null && total >= 5 && successRate24hPct < 90;

  const isDegraded =
    activeModelCount === 0 ||
    activelyFailing ||
    (activeChannelCount > 0 && openCircuitChannels >= activeChannelCount);

  return {
    overall: isDegraded ? "degraded" : "healthy",
    updatedAt: new Date(nowMs).toISOString(),
    successRate24hPct:
      recent1hTotal >= 5 && recent1hPct !== null && recent1hPct > (successRate24hPct ?? 0)
        ? Number(recent1hPct.toFixed(2))
        : successRate24hPct,
    avgTtftMs24h,
    activeModelCount,
    endpoints,
  };
}

export async function getGatewayPerModelTelemetry(
  db: D1Database,
  models: ReadonlyArray<Pick<ApiModel, "id" | "enabled">>,
  nowMs = Date.now(),
): Promise<Map<string, GatewayModelTelemetryPublic>> {
  const out = new Map<string, GatewayModelTelemetryPublic>();
  if (models.length === 0) return out;
  const since24h = nowMs - 86_400_000;

  // 1. Active route count per model (zero supplier identity leaked)
  const routeCountMap = new Map<string, number>();
  try {
    const chRes = await db
      .prepare(
        "SELECT models_json, model_mapping_json FROM api_upstream_channels WHERE status = 'active'",
      )
      .all<{ models_json: string; model_mapping_json: string }>();
    for (const row of chRes.results ?? []) {
      const list = parseJsonStringArray(row.models_json) ?? [];
      let mappingKeys: string[] = [];
      try {
        const parsed = JSON.parse(row.model_mapping_json || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          mappingKeys = Object.keys(parsed as Record<string, unknown>);
        }
      } catch {
        // ignore invalid JSON
      }
      const wildcard = list.includes("*");
      const supported = new Set<string>([...list, ...mappingKeys]);
      for (const m of models) {
        if (!m.enabled) continue;
        if (wildcard || supported.has(m.id)) {
          routeCountMap.set(m.id, (routeCountMap.get(m.id) ?? 0) + 1);
        }
      }
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  // 2. 24h per-model health aggregates & recent 12 buckets
  const aggMap = new Map<string, { ok: number; fail: number; avgTtft: number | null }>();
  const bucketsMap = new Map<string, GatewayModelHeartbeatBucket[]>();
  const ttftSamplesMap = new Map<string, number[]>();
  try {
    const [aggRes, recentRes] = await Promise.all([
      db
        .prepare(
          `SELECT model_id,
                  SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS ok_cnt,
                  SUM(CASE WHEN outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_cnt,
                  AVG(CASE WHEN outcome = 'ok' AND ttft_ms IS NOT NULL AND ttft_ms <= 25000 THEN ttft_ms END) AS fast_ttft,
                  AVG(CASE WHEN outcome = 'ok' AND ttft_ms IS NOT NULL THEN ttft_ms END) AS raw_ttft
           FROM gw_channel_health_events
           WHERE created_at >= ?
           GROUP BY model_id`,
        )
        .bind(since24h)
        .all<{
          model_id: string;
          ok_cnt: number;
          fail_cnt: number;
          fast_ttft: number | null;
          raw_ttft: number | null;
        }>(),
      db
        .prepare(
          `SELECT model_id, outcome, ttft_ms, latency_ms
           FROM gw_channel_health_events
           WHERE outcome IN ('ok', 'attributable_fail')
             AND created_at >= ?
           ORDER BY id DESC
           LIMIT 640`,
        )
        .bind(nowMs - 7 * 86_400_000)
        .all<{
          model_id: string;
          outcome: string;
          ttft_ms: number | null;
          latency_ms: number;
        }>(),
    ]);

    for (const r of aggRes.results ?? []) {
      const ok = Math.max(0, Math.trunc(Number(r.ok_cnt) || 0));
      const fail = Math.max(0, Math.trunc(Number(r.fail_cnt) || 0));
      const rawT = r.fast_ttft ?? r.raw_ttft;
      const avgTtft =
        rawT !== null && rawT !== undefined && Number.isFinite(Number(rawT))
          ? Math.round(Number(rawT))
          : null;
      aggMap.set(r.model_id, { ok, fail, avgTtft });
    }

    for (const r of recentRes.results ?? []) {
      if (r.outcome === "ok" && r.ttft_ms != null && Number(r.ttft_ms) > 0) {
        const sArr = ttftSamplesMap.get(r.model_id) ?? [];
        if (sArr.length < 15) {
          sArr.push(Math.round(Number(r.ttft_ms)));
          ttftSamplesMap.set(r.model_id, sArr);
        }
      }
      const arr = bucketsMap.get(r.model_id) ?? [];
      if (arr.length >= 12) continue;
      let bucket: GatewayModelHeartbeatBucket = "ok";
      if (r.outcome !== "ok") {
        bucket = "fail";
      } else {
        const ms = Number(r.ttft_ms ?? r.latency_ms ?? 0);
        if (ms > 18_000) bucket = "slow";
      }
      arr.push(bucket);
      bucketsMap.set(r.model_id, arr);
    }
    for (const [k, arr] of bucketsMap.entries()) {
      arr.reverse(); // chronological left -> right
      bucketsMap.set(k, arr);
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  // 3. 7-day real prompt cache hit ratio from settled usage logs
  const cacheMap = new Map<string, number>();
  try {
    const cacheRes = await db
      .prepare(
        `SELECT model_id,
                SUM(prompt_tokens) AS sum_prompt,
                SUM(cached_tokens) AS sum_cached
         FROM api_usage_logs
         WHERE http_status < 400
           AND created_at >= datetime('now', '-7 days')
         GROUP BY model_id`,
      )
      .all<{ model_id: string; sum_prompt: number; sum_cached: number }>();
    for (const r of cacheRes.results ?? []) {
      const sumP = Number(r.sum_prompt) || 0;
      const sumC = Number(r.sum_cached) || 0;
      if (sumP >= 500 && sumC > 0) {
        cacheMap.set(r.model_id, Math.min(99.9, Number(((sumC / sumP) * 100).toFixed(1))));
      }
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  for (const m of models) {
    const agg = aggMap.get(m.id);
    const calls24h = agg ? agg.ok + agg.fail : 0;
    const successRate24hPct =
      agg && calls24h > 0 ? Number(((agg.ok / calls24h) * 100).toFixed(1)) : null;
    const samples = (ttftSamplesMap.get(m.id) ?? []).slice().sort((a, b) => a - b);
    const medianTtft =
      samples.length >= 2
        ? samples[Math.floor((samples.length - 1) / 2)]!
        : agg?.avgTtft ?? samples[0] ?? null;
    out.set(m.id, {
      calls24h,
      successRate24hPct,
      avgTtftMs24h: medianTtft,
      cacheHitRate7dPct: cacheMap.get(m.id) ?? null,
      recentBuckets: bucketsMap.get(m.id) ?? [],
      activeRouteCount: routeCountMap.get(m.id) ?? 0,
    });
  }

  return out;
}

export interface AdminChannelProbeResultItem {
  modelId: string;
  ok: boolean;
  httpStatus: number;
  ttftMs: number;
  errorCode: string | null;
}

export interface AdminChannelProbeReport {
  channelId: number;
  channelName: string;
  directoryOk: boolean;
  directoryStatus: number;
  upstreamModelCount: number;
  configuredModels: string[];
  availableConfiguredModels: string[];
  missingFromUpstreamDirectory: string[];
  probes: AdminChannelProbeResultItem[];
}

export async function probeUpstreamChannelForAdmin(
  db: D1Database,
  env: Env,
  channelId: number,
  opts?: { probeModels?: string[]; recordHealth?: boolean },
): Promise<
  | { ok: true; report: AdminChannelProbeReport }
  | { ok: false; error: string; message: string; status: 400 | 404 | 503 }
> {
  const row = await db
    .prepare(
      `SELECT id, name, base_url, protocol, api_key_enc, models_json, model_mapping_json,
              priority, weight, status, timeout_ms, consecutive_failures, last_error_code,
              last_error_at, notes, created_at, updated_at
       FROM api_upstream_channels
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(channelId)
    .first<UpstreamChannelDbRow>();
  if (!row) {
    return { ok: false, error: "channel_not_found", message: "未找到该上游渠道", status: 404 };
  }
  const ch = mapUpstreamChannelRuntime(row);
  let apiKey = "";
  try {
    apiKey = await decryptUpstreamApiKey(ch.apiKeyEnc, env);
  } catch (err) {
    return {
      ok: false,
      error: "decrypt_failed",
      message: err instanceof Error ? err.message : "上游密钥解密失败",
      status: 503,
    };
  }

  const cleanBase = ch.baseUrl.replace(/\/+$/, "");
  const modelsUrl = cleanBase.endsWith("/v1") ? `${cleanBase}/models` : `${cleanBase}/v1/models`;

  let directoryOk = false;
  let directoryStatus = 0;
  const upstreamSet = new Set<string>();
  try {
    const dirRes = await fetch(modelsUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    directoryStatus = dirRes.status;
    if (dirRes.ok) {
      const json = (await dirRes.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null;
      if (json && Array.isArray(json.data)) {
        directoryOk = true;
        for (const item of json.data) {
          if (item && typeof item.id === "string" && item.id.trim()) {
            upstreamSet.add(item.id.trim());
          }
        }
      }
    }
  } catch {
    directoryStatus = 0;
  }

  const configuredModels = ch.models.filter((m) => m !== "*");
  const availableConfiguredModels: string[] = [];
  const missingFromUpstreamDirectory: string[] = [];
  for (const m of configuredModels) {
    const mapped = ch.modelMapping[m] ?? m;
    if (!directoryOk || upstreamSet.has(mapped)) {
      availableConfiguredModels.push(m);
    } else {
      missingFromUpstreamDirectory.push(m);
    }
  }

  const requestedProbes = Array.isArray(opts?.probeModels)
    ? opts!.probeModels.filter((x): x is string => typeof x === "string" && MODEL_ID_RE.test(x.trim())).slice(0, 8)
    : [];
  const probes: AdminChannelProbeResultItem[] = [];
  const chatUrl = cleanBase.endsWith("/v1")
    ? `${cleanBase}/chat/completions`
    : `${cleanBase}/v1/chat/completions`;

  for (const modelId of requestedProbes) {
    const upstreamModel = ch.modelMapping[modelId] ?? modelId;
    const t0 = Date.now();
    let pOk = false;
    let pStatus = 0;
    let pErr: string | null = null;
    try {
      const pRes = await fetch(chatUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: upstreamModel,
          messages: [{ role: "user", content: "Reply 1" }],
          max_tokens: 8,
          stream: false,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(18_000),
      });
      pStatus = pRes.status;
      await pRes.text().catch(() => "");
      pOk = pRes.status >= 200 && pRes.status < 300;
      if (!pOk) pErr = `upstream_${pRes.status}`;
    } catch {
      pStatus = 504;
      pErr = "upstream_timeout";
    }
    const elapsed = Math.max(1, Date.now() - t0);
    probes.push({
      modelId,
      ok: pOk,
      httpStatus: pStatus,
      ttftMs: elapsed,
      errorCode: pErr,
    });
    if (opts?.recordHealth !== false) {
      await recordChannelHealthEventAndEvaluateCircuit(db, {
        channelId: ch.id,
        modelId,
        protocol: "openai",
        username: "system_probe",
        ipCluster: "probe_internal",
        outcome: pOk ? "ok" : "attributable_fail",
        errorCode: pErr,
        ttftMs: pOk ? elapsed : null,
        latencyMs: elapsed,
      }).catch(() => undefined);
    }
  }

  return {
    ok: true,
    report: {
      channelId: ch.id,
      channelName: ch.name,
      directoryOk,
      directoryStatus,
      upstreamModelCount: upstreamSet.size,
      configuredModels,
      availableConfiguredModels,
      missingFromUpstreamDirectory,
      probes,
    },
  };
}

// ================= ADMIN ECONOMICS & CHANNEL HEALTH =================

function emptyAdminEconomicsWindow(): AdminEconomicsWindow {
  return {
    orderCount: 0,
    settledCount: 0,
    freeTrialCount: 0,
    revenueMicro: 0,
    revenueCny: 0,
    purchaseCostMicro: 0,
    purchaseCostCny: 0,
    grossMarginMicro: 0,
    grossMarginCny: 0,
    unpricedRevenueMicro: 0,
    unpricedRevenueCny: 0,
    freeTrialCostMicro: 0,
    freeTrialCostCny: 0,
  };
}

interface OrderWindowAggRow {
  order_count: number;
  settled_count: number;
  free_trial_count: number;
  revenue_micro: number;
  purchase_cost_micro: number;
  gross_margin_micro: number;
  unpriced_revenue_micro?: number;
  free_trial_cost_micro: number;
}

function mapOrderWindowAgg(row: OrderWindowAggRow | null): AdminEconomicsWindow {
  if (!row) return emptyAdminEconomicsWindow();
  const revenueMicro = Math.max(0, Math.trunc(Number(row.revenue_micro) || 0));
  const purchaseCostMicro = Math.max(0, Math.trunc(Number(row.purchase_cost_micro) || 0));
  const grossMarginMicro = Math.trunc(Number(row.gross_margin_micro) || 0);
  const unpricedRevenueMicro = Math.max(0, Math.trunc(Number(row.unpriced_revenue_micro) || 0));
  const freeTrialCostMicro = Math.max(0, Math.trunc(Number(row.free_trial_cost_micro) || 0));
  return {
    orderCount: Math.max(0, Math.trunc(Number(row.order_count) || 0)),
    settledCount: Math.max(0, Math.trunc(Number(row.settled_count) || 0)),
    freeTrialCount: Math.max(0, Math.trunc(Number(row.free_trial_count) || 0)),
    revenueMicro,
    revenueCny: microToCny(revenueMicro),
    purchaseCostMicro,
    purchaseCostCny: microToCny(purchaseCostMicro),
    grossMarginMicro,
    grossMarginCny: microToCny(grossMarginMicro),
    unpricedRevenueMicro,
    unpricedRevenueCny: microToCny(unpricedRevenueMicro),
    freeTrialCostMicro,
    freeTrialCostCny: microToCny(freeTrialCostMicro),
  };
}

export async function getAdminGatewayEconomics(
  db: D1Database,
  nowMs = Date.now(),
): Promise<AdminGatewayEconomicsReport> {
  const since24hMs = nowMs - 86_400_000;
  const queryWindow = async (sqliteInterval: string): Promise<AdminEconomicsWindow> => {
    const row = await db
      .prepare(
        `SELECT
           COUNT(*) AS order_count,
           SUM(CASE WHEN state = 'settled' THEN 1 ELSE 0 END) AS settled_count,
           SUM(CASE WHEN state = 'settled' AND is_free_trial = 1 THEN 1 ELSE 0 END) AS free_trial_count,
           COALESCE(SUM(CASE WHEN state = 'settled' THEN COALESCE(charge_micro, 0) ELSE 0 END), 0) AS revenue_micro,
           COALESCE(SUM(CASE WHEN state IN ('settled', 'released') THEN COALESCE(purchase_micro, 0) ELSE 0 END), 0) AS purchase_cost_micro,
           COALESCE(SUM(CASE WHEN state = 'settled' AND purchase_micro IS NOT NULL THEN COALESCE(gross_margin_micro, COALESCE(charge_micro, 0) - purchase_micro) WHEN state = 'released' AND purchase_micro IS NOT NULL THEN COALESCE(gross_margin_micro, -purchase_micro) ELSE 0 END), 0) AS gross_margin_micro,
           COALESCE(SUM(CASE WHEN state = 'settled' AND purchase_micro IS NULL THEN COALESCE(charge_micro, 0) ELSE 0 END), 0) AS unpriced_revenue_micro,
           COALESCE(SUM(CASE WHEN state = 'settled' AND is_free_trial = 1 THEN COALESCE(purchase_micro, 0) ELSE 0 END), 0) AS free_trial_cost_micro
         FROM gw_orders
         WHERE created_at >= datetime('now', ?)`,
      )
      .bind(sqliteInterval)
      .first<OrderWindowAggRow>();
    return mapOrderWindowAgg(row);
  };

  try {
    const [window24h, window7d, channels, healthRes, circuitRes, orderChRes] = await Promise.all([
      queryWindow("-24 hours"),
      queryWindow("-7 days"),
      listUpstreamChannelsForAdmin(db),
      db
        .prepare(
          `SELECT channel_id,
                  SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS ok_cnt,
                  SUM(CASE WHEN outcome = 'attributable_fail' THEN 1 ELSE 0 END) AS fail_cnt,
                  AVG(CASE WHEN outcome = 'ok' AND ttft_ms IS NOT NULL THEN ttft_ms END) AS avg_ttft_ms
           FROM gw_channel_health_events
           WHERE created_at >= ?
           GROUP BY channel_id`,
        )
        .bind(since24hMs)
        .all<ChannelHealthAggDbRow>(),
      db
        .prepare(
          `SELECT channel_id, COUNT(*) AS cnt
           FROM gw_circuit_states
           WHERE state = 'open' AND (open_until IS NULL OR open_until > ?)
           GROUP BY channel_id`,
        )
        .bind(nowMs)
        .all<{ channel_id: number; cnt: number }>(),
      db
        .prepare(
          `SELECT channel_id,
                  COALESCE(SUM(CASE WHEN state = 'settled' THEN COALESCE(charge_micro, 0) ELSE 0 END), 0) AS rev_micro,
                  COALESCE(SUM(CASE WHEN state IN ('settled', 'released') THEN COALESCE(purchase_micro, 0) ELSE 0 END), 0) AS pur_micro,
                  COALESCE(SUM(CASE WHEN state = 'settled' AND purchase_micro IS NOT NULL THEN COALESCE(gross_margin_micro, COALESCE(charge_micro, 0) - purchase_micro) WHEN state = 'released' AND purchase_micro IS NOT NULL THEN COALESCE(gross_margin_micro, -purchase_micro) ELSE 0 END), 0) AS mar_micro,
                  COALESCE(SUM(CASE WHEN state = 'settled' AND purchase_micro IS NULL THEN COALESCE(charge_micro, 0) ELSE 0 END), 0) AS unpriced_rev_micro
           FROM gw_orders
           WHERE channel_id IS NOT NULL AND created_at >= datetime('now', '-24 hours')
           GROUP BY channel_id`,
        )
        .all<{ channel_id: number; rev_micro: number; pur_micro: number; mar_micro: number; unpriced_rev_micro: number }>(),
    ]);

    const hMap = new Map<number, ChannelHealthAggDbRow>();
    for (const r of healthRes.results ?? []) {
      hMap.set(Number(r.channel_id), r);
    }
    const cMap = new Map<number, number>();
    for (const r of circuitRes.results ?? []) {
      cMap.set(Number(r.channel_id), Math.max(0, Math.trunc(Number(r.cnt) || 0)));
    }
    const oMap = new Map<number, { rev: number; pur: number; mar: number; unpricedRev: number }>();
    for (const r of orderChRes.results ?? []) {
      oMap.set(Number(r.channel_id), {
        rev: Math.max(0, Math.trunc(Number(r.rev_micro) || 0)),
        pur: Math.max(0, Math.trunc(Number(r.pur_micro) || 0)),
        mar: Math.trunc(Number(r.mar_micro) || 0),
        unpricedRev: Math.max(0, Math.trunc(Number(r.unpriced_rev_micro) || 0)),
      });
    }

    const channelHealth: AdminChannelEconomicsHealth[] = channels.map((ch) => {
      const h = hMap.get(ch.id);
      const ok24h = Math.max(0, Math.trunc(Number(h?.ok_cnt) || 0));
      const fail24h = Math.max(0, Math.trunc(Number(h?.fail_cnt) || 0));
      const requests24h = ok24h + fail24h;
      const successRate24hPct =
        requests24h > 0 ? Number(((ok24h / requests24h) * 100).toFixed(2)) : null;
      const avgTtftMs24h =
        h?.avg_ttft_ms !== null && h?.avg_ttft_ms !== undefined && Number.isFinite(Number(h.avg_ttft_ms))
          ? Math.round(Number(h.avg_ttft_ms))
          : ch.observedTtftMs;
      const ord = oMap.get(ch.id);
      return {
        channelId: ch.id,
        name: ch.name,
        supplierSlug: ch.supplierSlug,
        qualityTier: ch.qualityTier,
        status: ch.status,
        requests24h,
        ok24h,
        fail24h,
        successRate24hPct,
        avgTtftMs24h,
        openCircuits: cMap.get(ch.id) ?? 0,
        revenueMicro24h: ord?.rev ?? 0,
        purchaseCostMicro24h: ord?.pur ?? 0,
        grossMarginMicro24h: ord?.mar ?? 0,
        unpricedRevenueMicro24h: ord?.unpricedRev ?? 0,
      };
    });

    return {
      window24h,
      window7d,
      channels: channelHealth,
    };
  } catch (err) {
    if (isMissingTableError(err)) {
      return {
        window24h: emptyAdminEconomicsWindow(),
        window7d: emptyAdminEconomicsWindow(),
        channels: [],
      };
    }
    throw err;
  }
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
