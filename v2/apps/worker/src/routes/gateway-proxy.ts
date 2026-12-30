import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { Env } from "../env.js";
import {
  authenticateApiKey,
  authenticateApiKeyWithStatus,
  calculatePurchaseCostMicro,
  calculateTokenCostMicro,
  cnyToMicro,
  decryptUpstreamApiKey,
  ensureWallet,
  estimatePromptTokensFromBody,
  estimateRequestHoldMicro,
  getActiveFreeCampaignForModel,
  getModelById,
  holdBalanceAndKeyQuotaAtomically,
  listModels,
  randomHex,
  reapExpiredHeldOrdersForUser,
  recordChannelFailure,
  recordChannelHealthEventAndEvaluateCircuit,
  recordChannelSuccess,
  recordGatewayAttempt,
  reserveFreeTrialSlotAtomically,
  resolveEffectiveModelRates,
  selectOrderedUpstreamChannels,
  settleUsageAtomically,
  sha256Hex,
  type ApiModel,
  type BillableModelPricing,
  type TokenUsageCounts,
  type UpstreamChannelRuntime,
} from "../lib/gateway-store.js";
import { getClientIpPrefix, getShieldSecret, hashClientIp } from "../lib/shield.js";

export const gatewayProxyRoutes = new Hono<{ Bindings: Env }>();

const MAX_FAILOVER_ATTEMPTS = 3;
const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);
const UPSTREAM_FAILOVER_AUTH_STATUSES = new Set([401, 402, 403]);
const MAX_SSE_LINE_CHARS = 262_144;
export const MAX_GATEWAY_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB hard cap before JSON.parse
const FREE_TRIAL_MAX_OUTPUT_TOKENS = 8_192;
const DEFAULT_UNSPECIFIED_OUTPUT_TOKENS = 16_384;
const MAX_FORWARD_OUTPUT_TOKENS = 131_072;
const ANTHROPIC_MIN_THINKING_BUDGET = 1_024;
const INVALID_KEY_CACHE_TTL_MS = 30_000;
const INVALID_KEY_AUTH_FAIL_MAX_PER_MIN = 20;
const PROXY_MODELS_MAX_PER_MIN = 60;
const PROXY_POST_IP_MAX_PER_MIN = 120;
const PROXY_POST_KEY_MAX_PER_MIN = 60;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

const invalidKeyCache = new Map<string, number>();
const proxyRateBuckets = new Map<string, number[]>();

export function resetGatewayProxyRateLimitsForTests(): void {
  invalidKeyCache.clear();
  proxyRateBuckets.clear();
}

export function clearGatewayInvalidKeyCache(): void {
  invalidKeyCache.clear();
}

function checkProxyWindowLimit(
  bucketKey: string,
  maxPerMin: number,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const windowStart = nowMs - 60_000;
  const recent = (proxyRateBuckets.get(bucketKey) ?? []).filter((ts) => ts >= windowStart);
  if (recent.length >= maxPerMin) {
    proxyRateBuckets.set(bucketKey, recent);
    const oldest = recent[0] ?? nowMs;
    return {
      allowed: false,
      retryAfterSec: Math.max(5, Math.ceil((oldest + 60_000 - nowMs) / 1000)),
    };
  }
  recent.push(nowMs);
  if (proxyRateBuckets.size > 6000) {
    proxyRateBuckets.clear();
  }
  proxyRateBuckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

function isKeyNegativelyCached(keyHash: string, nowMs = Date.now()): boolean {
  const exp = invalidKeyCache.get(keyHash);
  if (exp === undefined) return false;
  if (exp <= nowMs) {
    invalidKeyCache.delete(keyHash);
    return false;
  }
  return true;
}

function markKeyInvalidInCache(keyHash: string, nowMs = Date.now()): void {
  if (invalidKeyCache.size > 4000) {
    invalidKeyCache.clear();
  }
  invalidKeyCache.set(keyHash, nowMs + INVALID_KEY_CACHE_TTL_MS);
}

async function readLimitedGatewayJson(
  req: Request,
  maxBytes = MAX_GATEWAY_BODY_BYTES,
): Promise<{ ok: true; data: unknown } | { ok: false; status: 400 | 413 }> {
  const clRaw = req.headers.get("content-length");
  if (clRaw !== null) {
    const cl = Number(clRaw.trim());
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, status: 413 };
    }
  }
  const body = req.body;
  if (!body) {
    return { ok: false, status: 400 };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, status: 413 };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  try {
    const text = new TextDecoder("utf-8").decode(merged);
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400 };
  }
}

function parsePositiveIntField(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return Math.floor(val);
  }
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

type ForwardBudgetPlan =
  | {
      ok: true;
      maxOutputTokens: number | null;
      adjustedThinkingBudget: number | null;
    }
  | {
      ok: false;
      errorCode: "insufficient_quota";
      message: string;
    };

/**
 * Computes an affordable upper bound on output tokens STRICTLY from this order's exclusively
 * reserved budget (`allocatedBudgetMicro`), never reusing stale pre-hold wallet balances and
 * never lifting output tokens above what the locked budget can cover.
 */
function computeForwardOutputBudget(
  parsedBody: Record<string, unknown>,
  subPath: ProxyEndpoint,
  model: BillableModelPricing,
  opts: {
    isFreeTrial: boolean;
    allocatedBudgetMicro: number;
    estPromptTokens: number;
    thinkingEnabled: boolean;
    thinkingBudgetTokens: number | null;
  },
): ForwardBudgetPlan {
  const rawRequestedOut =
    subPath === "/responses"
      ? parsePositiveIntField(parsedBody.max_output_tokens)
      : subPath === "/messages"
        ? parsePositiveIntField(parsedBody.max_tokens)
        : (parsePositiveIntField(parsedBody.max_completion_tokens) ??
          parsePositiveIntField(parsedBody.max_tokens));

  let maxAllowedOutput: number | null = null;
  const effectiveRates = resolveEffectiveModelRates(model, opts.estPromptTokens);
  if (opts.isFreeTrial) {
    maxAllowedOutput = FREE_TRIAL_MAX_OUTPUT_TOKENS;
  } else if (effectiveRates.outputCnyPerM > 0) {
    const estInputMicro = calculateTokenCostMicro(effectiveRates, {
      promptTokens: opts.estPromptTokens,
      completionTokens: 0,
    });
    const remainingForOutputMicro = Math.max(0, opts.allocatedBudgetMicro - estInputMicro);
    const outputMicroPerM = cnyToMicro(effectiveRates.outputCnyPerM);
    if (outputMicroPerM > 0) {
      const affordable = Math.floor(
        Number((BigInt(remainingForOutputMicro) * 1_000_000n) / BigInt(outputMicroPerM)),
      );
      if (affordable < 1) {
        return {
          ok: false,
          errorCode: "insufficient_quota",
          message: "当前可用预算不足以覆盖输出 token，请充值或精简输入后重试",
        };
      }
      maxAllowedOutput = Math.min(affordable, MAX_FORWARD_OUTPUT_TOKENS);
    }
  }

  if (maxAllowedOutput === null) {
    return {
      ok: true,
      maxOutputTokens: rawRequestedOut,
      adjustedThinkingBudget: opts.thinkingBudgetTokens,
    };
  }

  const finalMax =
    rawRequestedOut === null ? maxAllowedOutput : Math.min(rawRequestedOut, maxAllowedOutput);

  if (subPath === "/messages" && opts.thinkingEnabled && opts.thinkingBudgetTokens !== null) {
    // Never silently strip user's requested `thinking`: require strictly > 1024 output tokens
    // so `budget_tokens` stays valid (>= 1024 and < max_tokens).
    if (finalMax <= ANTHROPIC_MIN_THINKING_BUDGET) {
      return {
        ok: false,
        errorCode: "insufficient_quota",
        message: "当前可用预算不足以维持思考模式（至少需要 1025 输出 token 预算），请充值或关闭 thinking 后重试",
      };
    }
    const adjustedThinkingBudget = Math.min(opts.thinkingBudgetTokens, finalMax - 1);
    return {
      ok: true,
      maxOutputTokens: finalMax,
      adjustedThinkingBudget,
    };
  }

  return {
    ok: true,
    maxOutputTokens: finalMax,
    adjustedThinkingBudget: null,
  };
}

function applyForwardOutputBudget(
  forwardBody: Record<string, unknown>,
  subPath: ProxyEndpoint,
  plan: Extract<ForwardBudgetPlan, { ok: true }>,
): void {
  if (plan.maxOutputTokens === null) return;
  if (subPath === "/responses") {
    forwardBody.max_output_tokens = plan.maxOutputTokens;
    return;
  }
  if (subPath === "/messages") {
    forwardBody.max_tokens = plan.maxOutputTokens;
    if (plan.adjustedThinkingBudget !== null && isPlainObject(forwardBody.thinking)) {
      forwardBody.thinking = {
        ...forwardBody.thinking,
        budget_tokens: plan.adjustedThinkingBudget,
      };
    }
    return;
  }
  if (forwardBody.max_completion_tokens !== undefined) {
    forwardBody.max_completion_tokens = plan.maxOutputTokens;
  } else {
    forwardBody.max_tokens = plan.maxOutputTokens;
  }
}

gatewayProxyRoutes.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: [
      "Authorization",
      "x-api-key",
      "anthropic-version",
      "anthropic-beta",
      "Content-Type",
    ],
    exposeHeaders: ["X-Request-Id"],
  }),
);

type ProxyEndpoint = "/chat/completions" | "/responses" | "/messages";
type ProtocolKind = "openai" | "anthropic";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function extractGatewayApiKey(c: Context<{ Bindings: Env }>): string | null {
  const auth = (c.req.header("authorization") || "").trim();
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(auth);
  const candidate = (bearerMatch?.[1] || c.req.header("x-api-key") || "").trim();
  if (!candidate || !candidate.startsWith("sk-rp-")) {
    return null;
  }
  return candidate;
}

function gatewayErrorResponse(
  c: Context<{ Bindings: Env }>,
  protocol: ProtocolKind,
  status: 400 | 401 | 402 | 403 | 404 | 413 | 422 | 429 | 500 | 502 | 503 | 504,
  errorType: string,
  errorCode: string,
  message: string,
  requestId: string,
): Response {
  c.header("X-Request-Id", requestId);
  c.header("Cache-Control", "no-store");
  if (protocol === "anthropic") {
    return c.json(
      {
        type: "error",
        error: {
          type: errorType,
          message,
        },
        request_id: requestId,
      },
      status,
    );
  }
  return c.json(
    {
      error: {
        message,
        type: errorType,
        code: errorCode,
      },
    },
    status,
  );
}

function buildUpstreamUrl(baseUrl: string, subPath: ProxyEndpoint): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const parsed = new URL(cleanBase);
  // If baseUrl is a bare origin (no path), append `/v1${subPath}`;
  // otherwise (e.g. ends with `/v1` or `/proxy/v1`), append `${subPath}` directly.
  if (parsed.pathname === "/" || parsed.pathname === "") {
    return `${cleanBase}/v1${subPath}`;
  }
  return `${cleanBase}${subPath}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeClientErrorMessage(
  raw: unknown,
  fallback: string,
  upstreamHost: string,
  channelName = "",
  upstreamApiKey = "",
  mappedUpstreamModel = "",
  supplierSlug = "",
): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  let cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{6,}\b/gi, "Bearer ***")
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/gi, "sk-***")
    .replace(/\s+/g, " ")
    .trim();
  if (upstreamApiKey && upstreamApiKey.length >= 4) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(upstreamApiKey), "g"), "***");
  }
  if (upstreamHost) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(upstreamHost), "gi"), "[upstream]");
  }
  if (channelName) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(channelName), "gi"), "[upstream]");
  }
  const trimmedSlug = supplierSlug.trim();
  if (trimmedSlug) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(trimmedSlug), "gi"), "[upstream]");
  }
  if (mappedUpstreamModel) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(mappedUpstreamModel), "gi"), "[model]");
  }
  cleaned = cleaned.slice(0, 240);
  return cleaned || fallback;
}

function nonNegInt(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Protocol-aware usage accumulator for both streaming SSE chunks and non-streaming JSON responses.
 * - OpenAI Chat (`/chat/completions`) and Responses (`/responses`): `prompt_tokens` / `input_tokens`
 *   already include cached tokens (`prompt_tokens_details.cached_tokens` / `input_tokens_details.cached_tokens`).
 * - Anthropic Messages (`/messages`): `input_tokens` is uncached input and `cache_read_input_tokens`
 *   is cached input, so total `promptTokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
 */
function hasNonNegNumericField(obj: Record<string, unknown>, key: string): boolean {
  if (!(key in obj)) return false;
  const raw = obj[key];
  if (raw === null || raw === undefined || raw === "") return false;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0;
}

class UsageAccumulator {
  private readonly protocol: ProtocolKind;
  // Partial / observed usage (e.g. Anthropic `message_start` or intermediate frames)
  private promptTokens = 0;
  private completionTokens = 0;
  private cachedTokens = 0;
  private cacheWriteTokens = 0;
  private anthropicUncached = 0;
  private anthropicCacheWrite = 0;
  private anthropicCacheRead = 0;
  private anthropicOutput = 0;
  // Final confirmed usage fields (explicitly override partial values, including explicit `0` or downward corrections)
  private finalPromptTokens: number | null = null;
  private finalCompletionTokens: number | null = null;
  private finalCachedTokens: number | null = null;
  private finalCacheWriteTokens: number | null = null;
  private finalAnthropicUncached: number | null = null;
  private finalAnthropicCacheWrite: number | null = null;
  private finalAnthropicCacheRead: number | null = null;
  private finalAnthropicOutput: number | null = null;
  private sawAnthropicNative = false;
  private hasFinalOutputUsage = false;
  private emittedOutputChars = 0;

  constructor(protocol: ProtocolKind) {
    this.protocol = protocol;
  }

  ingestOutputDelta(payload: unknown): void {
    if (!isPlainObject(payload)) return;

    // OpenAI Chat streaming choices[].delta.{content, reasoning_content, refusal, tool_calls}
    if (Array.isArray(payload.choices)) {
      for (const ch of payload.choices) {
        if (!isPlainObject(ch)) continue;
        const delta = isPlainObject(ch.delta) ? ch.delta : isPlainObject(ch.message) ? ch.message : null;
        if (!delta) continue;
        if (typeof delta.content === "string") this.emittedOutputChars += delta.content.length;
        if (typeof delta.reasoning_content === "string") this.emittedOutputChars += delta.reasoning_content.length;
        if (typeof delta.reasoning === "string") this.emittedOutputChars += delta.reasoning.length;
        if (typeof delta.refusal === "string") this.emittedOutputChars += delta.refusal.length;
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            if (!isPlainObject(tc) || !isPlainObject(tc.function)) continue;
            if (typeof tc.function.name === "string") this.emittedOutputChars += tc.function.name.length;
            if (typeof tc.function.arguments === "string") this.emittedOutputChars += tc.function.arguments.length;
          }
        }
      }
    }

    // Anthropic Messages streaming content_block_start (text / thinking / tool_use name & initial input)
    if (payload.type === "content_block_start" && isPlainObject(payload.content_block)) {
      const cb = payload.content_block;
      if (cb.type === "text" && typeof cb.text === "string") {
        this.emittedOutputChars += cb.text.length;
      } else if (cb.type === "thinking" && typeof cb.thinking === "string") {
        this.emittedOutputChars += cb.thinking.length;
      } else if (cb.type === "tool_use") {
        if (typeof cb.name === "string") this.emittedOutputChars += cb.name.length;
        if (isPlainObject(cb.input) && Object.keys(cb.input).length > 0) {
          this.emittedOutputChars += JSON.stringify(cb.input).length;
        }
      }
    }

    // Anthropic Messages streaming content_block_delta
    if (payload.type === "content_block_delta" && isPlainObject(payload.delta)) {
      const d = payload.delta;
      if (typeof d.text === "string") this.emittedOutputChars += d.text.length;
      if (typeof d.thinking === "string") this.emittedOutputChars += d.thinking.length;
      if (typeof d.partial_json === "string") this.emittedOutputChars += d.partial_json.length;
    }

    // OpenAI Responses streaming text / reasoning / function_call deltas & tool item starts
    if (typeof payload.delta === "string" && typeof payload.type === "string" && payload.type.endsWith(".delta")) {
      this.emittedOutputChars += payload.delta.length;
    }
    if (
      payload.type === "response.output_item.added" &&
      isPlainObject(payload.item) &&
      payload.item.type === "function_call" &&
      typeof payload.item.name === "string"
    ) {
      this.emittedOutputChars += payload.item.name.length;
    }
  }

  getEmittedOutputChars(): number {
    return this.emittedOutputChars;
  }

  hasFinalUsage(): boolean {
    return this.hasFinalOutputUsage;
  }

  ingestPayload(payload: unknown, opts?: { isStreaming?: boolean }): void {
    if (!isPlainObject(payload)) return;
    const isStreaming = opts?.isStreaming === true;

    // OpenAI Responses API: { type: "response.completed" | "response.incomplete", response: { usage: {...} } }
    if (isPlainObject(payload.response) && isPlainObject(payload.response.usage)) {
      const isFinal =
        !isStreaming || payload.type === "response.completed" || payload.type === "response.incomplete";
      this.ingestUsageObject(payload.response.usage, isFinal);
    }

    // Anthropic Messages streaming `message_start`: { type: "message_start", message: { usage: {...} } }
    // `message_start` only carries initial input/cache + placeholder output_tokens (0 or 1), NOT final usage.
    if (isPlainObject(payload.message) && isPlainObject(payload.message.usage)) {
      const isFinal = !isStreaming && payload.type !== "message_start";
      this.ingestUsageObject(payload.message.usage, isFinal);
    }

    // Standard top-level `usage` (OpenAI Chat final usage chunk, non-streaming Responses/Messages, Anthropic `message_delta`)
    if (isPlainObject(payload.usage)) {
      const isFinal = payload.type !== "message_start";
      this.ingestUsageObject(payload.usage, isFinal);
    }
  }

  private ingestUsageObject(u: Record<string, unknown>, isFinalEvent: boolean): void {
    if (
      this.protocol === "anthropic" &&
      ("input_tokens" in u ||
        "output_tokens" in u ||
        "cache_read_input_tokens" in u ||
        "cache_creation_input_tokens" in u)
    ) {
      this.sawAnthropicNative = true;
      const hasIn = hasNonNegNumericField(u, "input_tokens");
      const hasCacheCreate = hasNonNegNumericField(u, "cache_creation_input_tokens");
      const hasCacheRead = hasNonNegNumericField(u, "cache_read_input_tokens");
      const hasOut = hasNonNegNumericField(u, "output_tokens");

      if (isFinalEvent) {
        if (hasIn) this.finalAnthropicUncached = nonNegInt(u.input_tokens);
        if (hasCacheCreate) this.finalAnthropicCacheWrite = nonNegInt(u.cache_creation_input_tokens);
        if (hasCacheRead) this.finalAnthropicCacheRead = nonNegInt(u.cache_read_input_tokens);
        if (hasOut) {
          this.finalAnthropicOutput = nonNegInt(u.output_tokens);
          this.hasFinalOutputUsage = true;
        }
      } else {
        if (hasIn) this.anthropicUncached = Math.max(this.anthropicUncached, nonNegInt(u.input_tokens));
        if (hasCacheCreate) {
          this.anthropicCacheWrite = Math.max(this.anthropicCacheWrite, nonNegInt(u.cache_creation_input_tokens));
        }
        if (hasCacheRead) {
          this.anthropicCacheRead = Math.max(this.anthropicCacheRead, nonNegInt(u.cache_read_input_tokens));
        }
        if (hasOut) this.anthropicOutput = Math.max(this.anthropicOutput, nonNegInt(u.output_tokens));
      }
      return;
    }

    const hasPrompt = hasNonNegNumericField(u, "prompt_tokens") || hasNonNegNumericField(u, "input_tokens");
    const hasCompletion = hasNonNegNumericField(u, "completion_tokens") || hasNonNegNumericField(u, "output_tokens");
    const prompt = hasPrompt ? nonNegInt(u.prompt_tokens ?? u.input_tokens) : 0;
    const completion = hasCompletion ? nonNegInt(u.completion_tokens ?? u.output_tokens) : 0;

    let hasCached = false;
    let cached = 0;
    if (isPlainObject(u.prompt_tokens_details) && hasNonNegNumericField(u.prompt_tokens_details, "cached_tokens")) {
      hasCached = true;
      cached = Math.max(cached, nonNegInt(u.prompt_tokens_details.cached_tokens));
    }
    if (isPlainObject(u.input_tokens_details) && hasNonNegNumericField(u.input_tokens_details, "cached_tokens")) {
      hasCached = true;
      cached = Math.max(cached, nonNegInt(u.input_tokens_details.cached_tokens));
    }
    if (hasNonNegNumericField(u, "cache_read_input_tokens")) {
      hasCached = true;
      cached = Math.max(cached, nonNegInt(u.cache_read_input_tokens));
    }
    const hasCacheWrite = hasNonNegNumericField(u, "cache_creation_input_tokens");
    const cacheWrite = hasCacheWrite ? nonNegInt(u.cache_creation_input_tokens) : 0;

    if (isFinalEvent) {
      if (hasPrompt) this.finalPromptTokens = prompt;
      if (hasCompletion) {
        this.finalCompletionTokens = completion;
        this.hasFinalOutputUsage = true;
      }
      if (hasCached) this.finalCachedTokens = cached;
      if (hasCacheWrite) this.finalCacheWriteTokens = cacheWrite;
    } else {
      if (hasPrompt) this.promptTokens = Math.max(this.promptTokens, prompt);
      if (hasCompletion) this.completionTokens = Math.max(this.completionTokens, completion);
      if (hasCached) this.cachedTokens = Math.max(this.cachedTokens, cached);
      if (hasCacheWrite) this.cacheWriteTokens = Math.max(this.cacheWriteTokens, cacheWrite);
    }
  }

  getUsage(): Required<TokenUsageCounts> {
    if (this.sawAnthropicNative) {
      const uncached = this.finalAnthropicUncached ?? this.anthropicUncached;
      const cacheWrite = this.finalAnthropicCacheWrite ?? this.anthropicCacheWrite;
      const cacheRead = this.finalAnthropicCacheRead ?? this.anthropicCacheRead;
      const output = this.finalAnthropicOutput ?? this.anthropicOutput;
      return {
        promptTokens: uncached + cacheWrite + cacheRead,
        completionTokens: output,
        cachedTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
      };
    }
    const prompt = this.finalPromptTokens ?? this.promptTokens;
    const completion = this.finalCompletionTokens ?? this.completionTokens;
    const cached = this.finalCachedTokens ?? this.cachedTokens;
    const cacheWrite = this.finalCacheWriteTokens ?? this.cacheWriteTokens;
    const cappedCached = Math.min(prompt, cached);
    const cappedWrite = Math.min(Math.max(0, prompt - cappedCached), cacheWrite);
    return {
      promptTokens: prompt,
      completionTokens: completion,
      cachedTokens: cappedCached,
      cacheWriteTokens: cappedWrite,
    };
  }
}

function scheduleBackground(c: Context<{ Bindings: Env }>, promise: Promise<unknown>): boolean {
  try {
    c.executionCtx.waitUntil(promise);
    return true;
  } catch {
    return false;
  }
}

gatewayProxyRoutes.get("/models", async (c) => {
  const requestId = `req_rp_${randomHex(12)}`;
  const ipHash = await hashClientIp(c, c.env);
  const ipRl = checkProxyWindowLimit(`models:ip:${ipHash}`, PROXY_MODELS_MAX_PER_MIN);
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return gatewayErrorResponse(
      c,
      "openai",
      429,
      "rate_limit_error",
      "rate_limited",
      "请求过于频繁，请稍后再试",
      requestId,
    );
  }

  const rawKey = extractGatewayApiKey(c);
  if (!rawKey) {
    return gatewayErrorResponse(
      c,
      "openai",
      401,
      "authentication_error",
      "invalid_api_key",
      "缺少或无效的 API Key（需以 sk-rp- 开头）",
      requestId,
    );
  }

  const rawKeyHash = await sha256Hex(rawKey);
  if (isKeyNegativelyCached(rawKeyHash)) {
    const authFailRl = checkProxyWindowLimit(`authfail:ip:${ipHash}`, INVALID_KEY_AUTH_FAIL_MAX_PER_MIN);
    if (!authFailRl.allowed) {
      c.header("Retry-After", String(authFailRl.retryAfterSec));
      return gatewayErrorResponse(
        c,
        "openai",
        429,
        "rate_limit_error",
        "rate_limited",
        "无效密钥尝试过于频繁，请稍后再试",
        requestId,
      );
    }
    return gatewayErrorResponse(
      c,
      "openai",
      401,
      "authentication_error",
      "invalid_api_key",
      "API Key 无效或已停用",
      requestId,
    );
  }

  const keyAuth = await authenticateApiKeyWithStatus(c.env.DB, rawKey);
  if (keyAuth.status !== "active") {
    // Only negative-cache truly unknown keys so temporarily disabled keys recover immediately across all PoPs when re-enabled.
    if (keyAuth.status === "not_found") {
      markKeyInvalidInCache(rawKeyHash);
    }
    const authFailRl = checkProxyWindowLimit(`authfail:ip:${ipHash}`, INVALID_KEY_AUTH_FAIL_MAX_PER_MIN);
    if (!authFailRl.allowed) {
      c.header("Retry-After", String(authFailRl.retryAfterSec));
      return gatewayErrorResponse(
        c,
        "openai",
        429,
        "rate_limit_error",
        "rate_limited",
        "无效密钥尝试过于频繁，请稍后再试",
        requestId,
      );
    }
    return gatewayErrorResponse(
      c,
      "openai",
      401,
      "authentication_error",
      "invalid_api_key",
      "API Key 无效或已停用",
      requestId,
    );
  }
  const keyRecord = keyAuth.key;

  const models = await listModels(c.env.DB, { includeDisabled: false });
  const visible = keyRecord.allowedModels
    ? models.filter((m) => keyRecord.allowedModels!.includes(m.id))
    : models;

  c.header("X-Request-Id", requestId);
  c.header("Cache-Control", "no-store");
  return c.json({
    object: "list",
    data: visible.map((m) => ({
      id: m.id,
      object: "model",
      created: 1735689600,
      owned_by: m.family.toLowerCase(),
    })),
  });
});

async function handleProxyPost(
  c: Context<{ Bindings: Env }>,
  subPath: ProxyEndpoint,
): Promise<Response> {
  const protocol: ProtocolKind = subPath === "/messages" ? "anthropic" : "openai";
  const requestId = `req_rp_${randomHex(12)}`;
  const startedAt = Date.now();

  // 0. Per-IP edge rate limit before touching D1
  const ipHash = await hashClientIp(c, c.env);
  const ipRl = checkProxyWindowLimit(`post:ip:${ipHash}`, PROXY_POST_IP_MAX_PER_MIN);
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return gatewayErrorResponse(
      c,
      protocol,
      429,
      "rate_limit_error",
      "rate_limited",
      "请求过于频繁，请稍后再试",
      requestId,
    );
  }

  // 1. Authenticate sk-rp-... key (with short negative cache + invalid-key IP flood throttle)
  const rawKey = extractGatewayApiKey(c);
  if (!rawKey) {
    return gatewayErrorResponse(
      c,
      protocol,
      401,
      "authentication_error",
      "invalid_api_key",
      "缺少或无效的 API Key（需以 sk-rp- 开头）",
      requestId,
    );
  }

  const rawKeyHash = await sha256Hex(rawKey);
  if (isKeyNegativelyCached(rawKeyHash)) {
    const authFailRl = checkProxyWindowLimit(`authfail:ip:${ipHash}`, INVALID_KEY_AUTH_FAIL_MAX_PER_MIN);
    if (!authFailRl.allowed) {
      c.header("Retry-After", String(authFailRl.retryAfterSec));
      return gatewayErrorResponse(
        c,
        protocol,
        429,
        "rate_limit_error",
        "rate_limited",
        "无效密钥尝试过于频繁，请稍后再试",
        requestId,
      );
    }
    return gatewayErrorResponse(
      c,
      protocol,
      401,
      "authentication_error",
      "invalid_api_key",
      "API Key 无效或已停用",
      requestId,
    );
  }

  const keyAuth = await authenticateApiKeyWithStatus(c.env.DB, rawKey);
  if (keyAuth.status !== "active") {
    // Only negative-cache truly unknown keys so temporarily disabled keys recover immediately across all PoPs when re-enabled.
    if (keyAuth.status === "not_found") {
      markKeyInvalidInCache(rawKeyHash);
    }
    const authFailRl = checkProxyWindowLimit(`authfail:ip:${ipHash}`, INVALID_KEY_AUTH_FAIL_MAX_PER_MIN);
    if (!authFailRl.allowed) {
      c.header("Retry-After", String(authFailRl.retryAfterSec));
      return gatewayErrorResponse(
        c,
        protocol,
        429,
        "rate_limit_error",
        "rate_limited",
        "无效密钥尝试过于频繁，请稍后再试",
        requestId,
      );
    }
    return gatewayErrorResponse(
      c,
      protocol,
      401,
      "authentication_error",
      "invalid_api_key",
      "API Key 无效或已停用",
      requestId,
    );
  }
  const keyRecord = keyAuth.key;

  const keyRl = checkProxyWindowLimit(`post:key:${keyRecord.id}`, PROXY_POST_KEY_MAX_PER_MIN);
  if (!keyRl.allowed) {
    c.header("Retry-After", String(keyRl.retryAfterSec));
    return gatewayErrorResponse(
      c,
      protocol,
      429,
      "rate_limit_error",
      "rate_limited",
      "当前密钥调用频率过高，请稍后再试",
      requestId,
    );
  }

  // 2. Check wallet active (must run even for free trial)
  const wallet = await ensureWallet(c.env.DB, keyRecord.username);
  if (wallet.status !== "active") {
    return gatewayErrorResponse(
      c,
      protocol,
      403,
      "permission_error",
      "account_frozen",
      "账号钱包已冻结，请联系客服处理",
      requestId,
    );
  }

  // 3. Parse JSON request body with strict 4 MiB byte cap
  const bodyRead = await readLimitedGatewayJson(c.req.raw, MAX_GATEWAY_BODY_BYTES);
  if (!bodyRead.ok) {
    if (bodyRead.status === 413) {
      return gatewayErrorResponse(
        c,
        protocol,
        413,
        "invalid_request_error",
        "payload_too_large",
        "请求体过大（上限 4MB），请精简上下文后重试",
        requestId,
      );
    }
    return gatewayErrorResponse(
      c,
      protocol,
      400,
      "invalid_request_error",
      "invalid_json",
      "请求体必须为合法 JSON 对象",
      requestId,
    );
  }
  const parsedBody = bodyRead.data;
  if (!isPlainObject(parsedBody)) {
    return gatewayErrorResponse(
      c,
      protocol,
      400,
      "invalid_request_error",
      "invalid_request",
      "请求体必须为 JSON 对象",
      requestId,
    );
  }
  const requestedModel = typeof parsedBody.model === "string" ? parsedBody.model.trim() : "";
  if (!requestedModel) {
    return gatewayErrorResponse(
      c,
      protocol,
      400,
      "invalid_request_error",
      "missing_model",
      "缺少必需字段 model",
      requestId,
    );
  }

  // 4. Verify model is enabled & permitted by key's allowedModels
  const model = await getModelById(c.env.DB, requestedModel, { onlyEnabled: true });
  if (!model || (keyRecord.allowedModels && !keyRecord.allowedModels.includes(model.id))) {
    return gatewayErrorResponse(
      c,
      protocol,
      404,
      "not_found_error",
      "model_not_found",
      `模型 ${requestedModel} 不可用或未在当前密钥权限范围内`,
      requestId,
    );
  }

  // 5. Enforce Key maxPriceMultiplier price guard (402 price_guard_triggered)
  if (keyRecord.maxPriceMultiplier !== null) {
    const inputRatioExceeded =
      model.officialInputCnyPerM !== null &&
      model.officialInputCnyPerM > 0 &&
      model.inputCnyPerM / model.officialInputCnyPerM > keyRecord.maxPriceMultiplier + 1e-9;
    const outputRatioExceeded =
      model.officialOutputCnyPerM !== null &&
      model.officialOutputCnyPerM > 0 &&
      model.outputCnyPerM / model.officialOutputCnyPerM > keyRecord.maxPriceMultiplier + 1e-9;
    if (inputRatioExceeded || outputRatioExceeded) {
      return gatewayErrorResponse(
        c,
        protocol,
        402,
        "insufficient_quota",
        "price_guard_triggered",
        `当前模型单价超出该密钥设置的限价保护倍数（上限 ${keyRecord.maxPriceMultiplier}x），请调高倍数或更换模型`,
        requestId,
      );
    }
  }

  // 5b. Validate Anthropic `thinking` budget contract BEFORE reserving balance
  const rawRequestedOut =
    subPath === "/responses"
      ? parsePositiveIntField(parsedBody.max_output_tokens)
      : subPath === "/messages"
        ? parsePositiveIntField(parsedBody.max_tokens)
        : (parsePositiveIntField(parsedBody.max_completion_tokens) ??
          parsePositiveIntField(parsedBody.max_tokens));

  let thinkingEnabled = false;
  let thinkingBudgetTokens: number | null = null;
  if (subPath === "/messages" && parsedBody.thinking !== undefined && parsedBody.thinking !== null) {
    if (!isPlainObject(parsedBody.thinking)) {
      return gatewayErrorResponse(
        c,
        protocol,
        400,
        "invalid_request_error",
        "invalid_thinking",
        "thinking 字段必须为合法对象",
        requestId,
      );
    }
    if (parsedBody.thinking.type === "enabled") {
      thinkingEnabled = true;
      const rawBudget = parsedBody.thinking.budget_tokens;
      const parsedBudget =
        typeof rawBudget === "number" &&
        Number.isInteger(rawBudget) &&
        rawBudget >= ANTHROPIC_MIN_THINKING_BUDGET
          ? rawBudget
          : null;
      if (parsedBudget === null) {
        return gatewayErrorResponse(
          c,
          protocol,
          400,
          "invalid_request_error",
          "invalid_thinking_budget",
          "开启 thinking 模式时 budget_tokens 必须为不小于 1024 的整数",
          requestId,
        );
      }
      if (parsedBody.max_tokens !== undefined && parsedBody.max_tokens !== null && rawRequestedOut === null) {
        return gatewayErrorResponse(
          c,
          protocol,
          400,
          "invalid_request_error",
          "invalid_max_tokens",
          "开启 thinking 模式时 max_tokens 必须为正整数",
          requestId,
        );
      }
      if (rawRequestedOut !== null && rawRequestedOut <= parsedBudget) {
        return gatewayErrorResponse(
          c,
          protocol,
          400,
          "invalid_request_error",
          "invalid_thinking_budget",
          "开启 thinking 模式时 max_tokens 必须大于 thinking.budget_tokens",
          requestId,
        );
      }
      thinkingBudgetTokens = parsedBudget;
    }
  }

  // 6. Compute minimum admission hold & exclusive desired output budget, then check active Free Trial campaign
  const estPromptTokens = estimatePromptTokensFromBody(parsedBody);
  const estInputMicro = calculateTokenCostMicro(model, {
    promptTokens: estPromptTokens,
    completionTokens: 0,
  });
  let estimatedHoldMicro = estimateRequestHoldMicro(model, parsedBody);
  if (thinkingEnabled) {
    const minThinkingTotalMicro =
      estInputMicro +
      calculateTokenCostMicro(model, {
        promptTokens: 0,
        completionTokens: ANTHROPIC_MIN_THINKING_BUDGET + 1,
      });
    estimatedHoldMicro = Math.max(estimatedHoldMicro, minThinkingTotalMicro);
  }
  const desiredOutputTokens = Math.min(
    Math.max(
      rawRequestedOut ?? DEFAULT_UNSPECIFIED_OUTPUT_TOKENS,
      thinkingEnabled && thinkingBudgetTokens !== null ? thinkingBudgetTokens + 1 : 0,
    ),
    MAX_FORWARD_OUTPUT_TOKENS,
  );
  const desiredHoldMicro = Math.max(
    estimatedHoldMicro,
    estInputMicro +
      calculateTokenCostMicro(model, {
        promptTokens: 0,
        completionTokens: desiredOutputTokens,
      }),
  );
  const activeFreeCampaign = await getActiveFreeCampaignForModel(c.env.DB, model.id);

  let isFreeTrial = false;
  let freeCampaignId: string | null = null;
  let freeBjDay: string | null = null;
  let freeQuotaExhausted = false;
  let activeHoldMicro = estimatedHoldMicro;
  let hasReapedExpiredHolds = false;
  let currentWallet = wallet;
  let currentKeyRecord = keyRecord;

  const tryReapExpiredHoldsOnce = async (): Promise<number> => {
    if (hasReapedExpiredHolds) return 0;
    hasReapedExpiredHolds = true;
    const reaped = await reapExpiredHeldOrdersForUser(c.env.DB, currentKeyRecord.username).catch(
      () => 0,
    );
    if (reaped > 0) {
      const [freshWallet, freshKey] = await Promise.all([
        ensureWallet(c.env.DB, currentKeyRecord.username).catch(() => currentWallet),
        authenticateApiKey(c.env.DB, rawKey).catch(() => currentKeyRecord),
      ]);
      currentWallet = freshWallet;
      if (freshKey) currentKeyRecord = freshKey;
    }
    return reaped;
  };

  if (activeFreeCampaign) {
    // Pre-check candidate availability WITHOUT CAS-claiming any half_open probe lease
    // so an empty channel pool never burns a free attempt and a 402 never wastes a 30s lease.
    const precheckCandidates = await selectOrderedUpstreamChannels(c.env.DB, model.id, protocol, {
      routingProfile: currentKeyRecord.routingProfile,
      allowClaimHalfOpenProbe: false,
    });

    if (precheckCandidates.length === 0) {
      return gatewayErrorResponse(
        c,
        protocol,
        503,
        "api_error",
        "service_unavailable",
        "当前模型线路暂不可用，请稍后重试",
        requestId,
      );
    }

    let freeRes = await reserveFreeTrialSlotAtomically(c.env.DB, {
      campaignId: activeFreeCampaign.id,
      requestId,
      username: currentKeyRecord.username,
      keyId: currentKeyRecord.id,
      modelId: model.id,
      endpoint: subPath,
      routingProfile: currentKeyRecord.routingProfile,
    });

    if (!freeRes.reserved) {
      const reaped = await tryReapExpiredHoldsOnce();
      if (reaped > 0) {
        freeRes = await reserveFreeTrialSlotAtomically(c.env.DB, {
          campaignId: activeFreeCampaign.id,
          requestId,
          username: currentKeyRecord.username,
          keyId: currentKeyRecord.id,
          modelId: model.id,
          endpoint: subPath,
          routingProfile: currentKeyRecord.routingProfile,
        });
      }
    }

    if (freeRes.reserved) {
      isFreeTrial = true;
      freeCampaignId = freeRes.campaignId;
      freeBjDay = freeRes.bjDay;
      activeHoldMicro = 0;
    } else {
      freeQuotaExhausted = true;
    }
  }

  if (!isFreeTrial) {
    // Paid flow: admit wallet balance, per-key quota, and atomic hold BEFORE claiming any half_open probe lease!
    if (currentWallet.balanceMicro < estimatedHoldMicro) {
      const reaped = await tryReapExpiredHoldsOnce();
      if (reaped === 0 || currentWallet.balanceMicro < estimatedHoldMicro) {
        if (freeQuotaExhausted) {
          return gatewayErrorResponse(
            c,
            protocol,
            402,
            "insufficient_quota",
            "free_quota_exhausted",
            "今日免费试跑额度已用完（北京时间 00:00 自动重置），请充值后继续按量调用",
            requestId,
          );
        }
        return gatewayErrorResponse(
          c,
          protocol,
          402,
          "insufficient_quota",
          "insufficient_quota",
          "账户余额不足，请先兑换充值码或充值后再调用",
          requestId,
        );
      }
    }

    if (
      !currentKeyRecord.unlimitedQuota &&
      currentKeyRecord.usedMicro + estimatedHoldMicro > currentKeyRecord.quotaLimitMicro
    ) {
      const reaped = await tryReapExpiredHoldsOnce();
      if (
        reaped === 0 ||
        (!currentKeyRecord.unlimitedQuota &&
          currentKeyRecord.usedMicro + estimatedHoldMicro > currentKeyRecord.quotaLimitMicro)
      ) {
        return gatewayErrorResponse(
          c,
          protocol,
          402,
          "insufficient_quota",
          "key_quota_exceeded",
          "当前 API Key 已达到额度上限，请调整限额或创建新 Key",
          requestId,
        );
      }
    }

    // Atomically hold exclusive budget [estimatedHoldMicro .. desiredHoldMicro] + per-key quota + gw_orders in ONE transaction
    let holdRes = await holdBalanceAndKeyQuotaAtomically(
      c.env.DB,
      currentKeyRecord.username,
      currentKeyRecord.id,
      estimatedHoldMicro,
      {
        requestId,
        modelId: model.id,
        endpoint: subPath,
        routingProfile: currentKeyRecord.routingProfile,
        desiredHoldMicro,
      },
    );
    if (
      !holdRes.ok &&
      (holdRes.reason === "insufficient_balance" || holdRes.reason === "key_quota_exceeded")
    ) {
      const reaped = await tryReapExpiredHoldsOnce();
      if (reaped > 0) {
        holdRes = await holdBalanceAndKeyQuotaAtomically(
          c.env.DB,
          currentKeyRecord.username,
          currentKeyRecord.id,
          estimatedHoldMicro,
          {
            requestId,
            modelId: model.id,
            endpoint: subPath,
            routingProfile: currentKeyRecord.routingProfile,
            desiredHoldMicro,
          },
        );
      }
    }
    if (!holdRes.ok) {
      if (holdRes.reason === "key_inactive") {
        return gatewayErrorResponse(
          c,
          protocol,
          401,
          "authentication_error",
          "invalid_api_key",
          "API Key 无效或已停用",
          requestId,
        );
      }
      if (holdRes.reason === "key_quota_exceeded") {
        return gatewayErrorResponse(
          c,
          protocol,
          402,
          "insufficient_quota",
          "key_quota_exceeded",
          "当前 API Key 已达到额度上限，请调整限额或创建新 Key",
          requestId,
        );
      }
      if (holdRes.reason === "too_many_concurrent") {
        c.header("Retry-After", "5");
        return gatewayErrorResponse(
          c,
          protocol,
          429,
          "rate_limit_error",
          "too_many_concurrent",
          "当前账号并发请求过多，请等待进行中的请求完成后再试",
          requestId,
        );
      }
      if (freeQuotaExhausted) {
        return gatewayErrorResponse(
          c,
          protocol,
          402,
          "insufficient_quota",
          "free_quota_exhausted",
          "今日免费试跑额度已用完（北京时间 00:00 自动重置），请充值后继续按量调用",
          requestId,
        );
      }
      return gatewayErrorResponse(
        c,
        protocol,
        402,
        "insufficient_quota",
        "insufficient_quota",
        "账户余额不足，请先充值后再调用",
        requestId,
      );
    }
    activeHoldMicro = holdRes.reservedMicro;
  }

  // Derive the exact forward output budget STRICTLY from this order's exclusively locked `activeHoldMicro`
  // BEFORE selecting channels / claiming any half_open probe lease.
  const forwardBudgetPlan = computeForwardOutputBudget(parsedBody, subPath, model, {
    isFreeTrial,
    allocatedBudgetMicro: activeHoldMicro,
    estPromptTokens,
    thinkingEnabled,
    thinkingBudgetTokens,
  });
  if (!forwardBudgetPlan.ok) {
    await settleUsageAtomically(c.env.DB, {
      requestId,
      username: currentKeyRecord.username,
      keyId: currentKeyRecord.id,
      modelId: model.id,
      endpoint: subPath,
      channelId: null,
      holdMicro: activeHoldMicro,
      costMicro: 0,
      purchaseMicro: null,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      isFreeTrial,
      freeCampaignId,
      bjDay: freeBjDay,
      routingProfile: currentKeyRecord.routingProfile,
      latencyMs: Date.now() - startedAt,
      httpStatus: 402,
      errorCode: forwardBudgetPlan.errorCode,
    });
    return gatewayErrorResponse(
      c,
      protocol,
      402,
      "insufficient_quota",
      forwardBudgetPlan.errorCode,
      forwardBudgetPlan.message,
      requestId,
    );
  }
  const forwardedMaxOutputTokens = forwardBudgetPlan.maxOutputTokens;

  // Compute privacy-preserving IP cluster (/24 IPv4 or /64 IPv6 HMAC/SHA-256 prefix) for anti-poison-pill CB
  const ipCluster = (
    await sha256Hex(`${getShieldSecret(c.env)}|cluster|${getClientIpPrefix(c)}`)
  ).slice(0, 16);

  const runBg = async (promise: Promise<unknown>) => {
    if (!scheduleBackground(c, promise)) {
      await promise;
    }
  };

  // 7. Execute failover loop across up to 3 hidden channels with guaranteed hold/free-slot settlement
  let finalStatus: 400 | 404 | 413 | 422 | 429 | 502 | 503 | 504 = 503;
  let finalErrorType = "api_error";
  let finalErrorCode = "service_unavailable";
  let finalErrorMessage = "服务暂时繁忙，请稍后重试";
  let lastChannel: UpstreamChannelRuntime | null = null;
  let attemptSeq = 0;
  let lastAttemptStartedAt = startedAt;
  let settled = false;

  try {
    // Select channels (and CAS-claim any eligible half_open probe lease) ONLY after quota/balance admission succeeded
    const candidates = (
      await selectOrderedUpstreamChannels(c.env.DB, model.id, protocol, {
        routingProfile: currentKeyRecord.routingProfile,
        allowClaimHalfOpenProbe: true,
      })
    ).slice(0, MAX_FAILOVER_ATTEMPTS);

    if (candidates.length === 0) {
      settled = true;
      await settleUsageAtomically(c.env.DB, {
        requestId,
        username: currentKeyRecord.username,
        keyId: currentKeyRecord.id,
        modelId: model.id,
        endpoint: subPath,
        channelId: null,
        holdMicro: activeHoldMicro,
        costMicro: 0,
        purchaseMicro: null,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        isFreeTrial,
        freeCampaignId,
        bjDay: freeBjDay,
        routingProfile: currentKeyRecord.routingProfile,
        latencyMs: Date.now() - startedAt,
        httpStatus: 503,
        errorCode: "service_unavailable",
      });
      return gatewayErrorResponse(
        c,
        protocol,
        503,
        "api_error",
        "service_unavailable",
        "当前模型线路暂不可用，请稍后重试",
        requestId,
      );
    }

    for (const channel of candidates) {
      lastChannel = channel;
      attemptSeq += 1;
      const seq = attemptSeq;
      const attemptStartedAt = Date.now();
      lastAttemptStartedAt = attemptStartedAt;

      let upstreamApiKey: string;
      try {
        upstreamApiKey = await decryptUpstreamApiKey(channel.apiKeyEnc, c.env);
      } catch {
        const elapsed = Date.now() - attemptStartedAt;
        await runBg(
          Promise.all([
            recordChannelFailure(c.env.DB, channel.id, "key_config_error"),
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: "key_config_error",
              httpStatus: null,
              errorCode: "key_config_error",
              ttftMs: null,
              latencyMs: elapsed,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "attributable_fail",
              errorCode: "key_config_error",
              ttftMs: null,
              latencyMs: elapsed,
              isHalfOpenProbe: channel.isHalfOpenProbe,
            }),
          ]),
        );
        finalStatus = 503;
        finalErrorType = "api_error";
        finalErrorCode = "service_unavailable";
        finalErrorMessage = "服务暂时繁忙，请稍后重试";
        continue;
      }

      const upstreamModel = channel.modelMapping[model.id] ?? model.id;
      const forwardBody: Record<string, unknown> = {
        ...parsedBody,
        model: upstreamModel,
      };

      // Apply strictly budget-backed output cap computed from this order's exclusive `activeHoldMicro`
      applyForwardOutputBudget(forwardBody, subPath, forwardBudgetPlan);

      if (subPath === "/chat/completions" && parsedBody.stream === true) {
        const existingStreamOpts = isPlainObject(parsedBody.stream_options)
          ? parsedBody.stream_options
          : {};
        forwardBody.stream_options = {
          ...existingStreamOpts,
          include_usage: true,
        };
      }

      const upstreamUrl = buildUpstreamUrl(channel.baseUrl, subPath);
      const upstreamHost = new URL(upstreamUrl).hostname.toLowerCase();
      const upstreamHeaders = new Headers({
        "Content-Type": "application/json",
      });
      if (subPath === "/messages") {
        upstreamHeaders.set("x-api-key", upstreamApiKey);
        const rawVer = (c.req.header("anthropic-version") || "").trim();
        const safeVer = rawVer && rawVer.length <= 32 && !CONTROL_CHAR_RE.test(rawVer) ? rawVer : "2023-06-01";
        upstreamHeaders.set("anthropic-version", safeVer);
        const rawBeta = (c.req.header("anthropic-beta") || "").trim();
        if (rawBeta && rawBeta.length <= 256 && !CONTROL_CHAR_RE.test(rawBeta)) {
          upstreamHeaders.set("anthropic-beta", rawBeta);
        }
      } else {
        upstreamHeaders.set("Authorization", `Bearer ${upstreamApiKey}`);
      }

      const upstreamAbort = new AbortController();
      let upstreamTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        upstreamAbort.abort(new DOMException("Upstream connect timeout", "TimeoutError"));
      }, channel.timeoutMs);
      const clearUpstreamTimer = () => {
        if (upstreamTimer !== null) {
          clearTimeout(upstreamTimer);
          upstreamTimer = null;
        }
      };

      let upstreamRes: Response;
      try {
        upstreamRes = await fetch(upstreamUrl, {
          method: "POST",
          headers: upstreamHeaders,
          body: JSON.stringify(forwardBody),
          redirect: "manual",
          signal: upstreamAbort.signal,
        });
      } catch (err) {
        clearUpstreamTimer();
        const elapsed = Date.now() - attemptStartedAt;
        const errName = err instanceof Error ? err.name : "";
        const isTimeout = errName === "TimeoutError" || errName === "AbortError";
        finalStatus = isTimeout ? 504 : 502;
        finalErrorType = "api_error";
        finalErrorCode = isTimeout ? "upstream_timeout" : "upstream_network_error";
        finalErrorMessage = isTimeout ? "模型响应超时，请稍后重试" : "模型网关连接异常，请稍后重试";
        await runBg(
          Promise.all([
            recordChannelFailure(c.env.DB, channel.id, finalErrorCode),
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: isTimeout ? "timeout" : "network_error",
              httpStatus: null,
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: elapsed,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "attributable_fail",
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: elapsed,
              isHalfOpenProbe: channel.isHalfOpenProbe,
            }),
          ]),
        );
        continue;
      }

      const headersArrivedMs = Math.max(1, Date.now() - attemptStartedAt);

      // Treat unexpected redirects as upstream failure (never follow redirects automatically)
      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        clearUpstreamTimer();
        await upstreamRes.body?.cancel().catch(() => undefined);
        finalStatus = 502;
        finalErrorType = "api_error";
        finalErrorCode = "upstream_redirect";
        finalErrorMessage = "模型服务响应异常，请稍后重试";
        await runBg(
          Promise.all([
            recordChannelFailure(c.env.DB, channel.id, "upstream_redirect"),
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: "redirect",
              httpStatus: upstreamRes.status,
              errorCode: "upstream_redirect",
              ttftMs: null,
              latencyMs: headersArrivedMs,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "attributable_fail",
              errorCode: "upstream_redirect",
              ttftMs: null,
              latencyMs: headersArrivedMs,
              isHalfOpenProbe: channel.isHalfOpenProbe,
            }),
          ]),
        );
        continue;
      }

      // Failover to backup supplier on upstream supplier auth/billing errors (401/402/403),
      // EXCEPT when a 403 explicitly reports a client content/media policy rejection!
      if (UPSTREAM_FAILOVER_AUTH_STATUSES.has(upstreamRes.status)) {
        if (upstreamRes.status === 403) {
          const errBody403 = (await upstreamRes.text().catch(() => "")).slice(0, 4096);
          clearUpstreamTimer();
          const isClientContentPolicy403 =
            /benefit_text_only|content_policy|moderation|unsupported_media|image_not_supported|仅支持纯文本|不支持图片|媒体附件|敏感词/i.test(
              errBody403,
            );
          if (isClientContentPolicy403) {
            let extracted403 = "";
            try {
              const parsed403 = JSON.parse(errBody403) as Record<string, unknown>;
              if (isPlainObject(parsed403.error) && typeof parsed403.error.message === "string") {
                extracted403 = parsed403.error.message;
              } else if (typeof parsed403.message === "string") {
                extracted403 = parsed403.message;
              }
            } catch {
              // ignore non-json
            }
            finalStatus = 400;
            finalErrorType = "invalid_request_error";
            finalErrorCode = "bad_request_403";
            finalErrorMessage = sanitizeClientErrorMessage(
              extracted403,
              "当前模型请求包含不支持的媒体附件或受限内容，请仅发送纯文本消息",
              upstreamHost,
              channel.name,
              upstreamApiKey,
              upstreamModel !== model.id ? upstreamModel : "",
              channel.supplierSlug || "",
            );
            const totalElapsed403 = Date.now() - attemptStartedAt;
            await runBg(
              Promise.all([
                recordGatewayAttempt(c.env.DB, {
                  requestId,
                  seq,
                  channelId: channel.id,
                  result: "client_error",
                  httpStatus: 403,
                  errorCode: finalErrorCode,
                  ttftMs: null,
                  latencyMs: totalElapsed403,
                  purchaseMicro: null,
                }),
                recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
                  channelId: channel.id,
                  modelId: model.id,
                  protocol,
                  username: keyRecord.username,
                  ipCluster,
                  outcome: "client_error",
                  errorCode: finalErrorCode,
                  ttftMs: null,
                  latencyMs: totalElapsed403,
                  isHalfOpenProbe: false,
                }),
              ]),
            );
            break;
          }
        } else {
          clearUpstreamTimer();
          await upstreamRes.body?.cancel().catch(() => undefined);
        }
        finalStatus = 503;
        finalErrorType = "api_error";
        finalErrorCode = "service_unavailable";
        finalErrorMessage = "模型服务暂时繁忙，请稍后重试";
        const authErrCode = `upstream_${upstreamRes.status}`;
        await runBg(
          Promise.all([
            recordChannelFailure(c.env.DB, channel.id, authErrCode),
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: "upstream_auth",
              httpStatus: upstreamRes.status,
              errorCode: authErrCode,
              ttftMs: null,
              latencyMs: headersArrivedMs,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "attributable_fail",
              errorCode: authErrCode,
              ttftMs: null,
              latencyMs: headersArrivedMs,
              isHalfOpenProbe: channel.isHalfOpenProbe,
            }),
          ]),
        );
        continue;
      }

      // Retry next channel on retryable statuses (429, 500, 502, 503, 504)
      if (RETRYABLE_UPSTREAM_STATUSES.has(upstreamRes.status)) {
        clearUpstreamTimer();
        await upstreamRes.body?.cancel().catch(() => undefined);
        finalStatus = upstreamRes.status === 429 ? 429 : upstreamRes.status === 504 ? 504 : 503;
        finalErrorType = upstreamRes.status === 429 ? "rate_limit_error" : "api_error";
        finalErrorCode = `upstream_${upstreamRes.status}`;
        finalErrorMessage =
          upstreamRes.status === 429
            ? "当前请求并发较高，请稍后重试"
            : "模型服务暂时繁忙，请稍后重试";
        await runBg(
          Promise.all([
            recordChannelFailure(c.env.DB, channel.id, finalErrorCode),
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: "retryable_error",
              httpStatus: upstreamRes.status,
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: headersArrivedMs,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "attributable_fail",
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: headersArrivedMs,
              isHalfOpenProbe: channel.isHalfOpenProbe,
            }),
          ]),
        );
        continue;
      }

      // Non-retryable client 4xx (do NOT failover on user request errors; never trips circuit)
      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => "");
        clearUpstreamTimer();
        let extractedMsg = "";
        try {
          const errJson = JSON.parse(errText) as Record<string, unknown>;
          if (isPlainObject(errJson.error) && typeof errJson.error.message === "string") {
            extractedMsg = errJson.error.message;
          } else if (typeof errJson.message === "string") {
            extractedMsg = errJson.message;
          }
        } catch {
          // non-JSON upstream error body
        }

        finalStatus =
          upstreamRes.status === 404
            ? 404
            : upstreamRes.status === 413
              ? 413
              : upstreamRes.status === 422
                ? 422
                : 400;
        finalErrorType = "invalid_request_error";
        finalErrorCode = `bad_request_${upstreamRes.status}`;
        finalErrorMessage = sanitizeClientErrorMessage(
          extractedMsg,
          "请求参数不被模型接受，请检查输入格式",
          upstreamHost,
          channel.name,
          upstreamApiKey,
          upstreamModel !== model.id ? upstreamModel : "",
          channel.supplierSlug || "",
        );
        const totalElapsed = Date.now() - attemptStartedAt;
        await runBg(
          Promise.all([
            recordGatewayAttempt(c.env.DB, {
              requestId,
              seq,
              channelId: channel.id,
              result: "client_error",
              httpStatus: upstreamRes.status,
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: totalElapsed,
              purchaseMicro: null,
            }),
            recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
              channelId: channel.id,
              modelId: model.id,
              protocol,
              username: keyRecord.username,
              ipCluster,
              outcome: "client_error",
              errorCode: finalErrorCode,
              ttftMs: null,
              latencyMs: totalElapsed,
              isHalfOpenProbe: false,
            }),
          ]),
        );
        break;
      }

      // 2xx headers received — DO NOT mark channel `ok` until body/stream genuinely completes!
      const upstreamCt = (upstreamRes.headers.get("content-type") || "").toLowerCase();
      const isStreaming =
        upstreamCt.includes("text/event-stream") ||
        (parsedBody.stream === true && !upstreamCt.includes("application/json"));

      const cleanHeaders = new Headers();
      cleanHeaders.set(
        "Content-Type",
        isStreaming ? "text/event-stream; charset=utf-8" : "application/json; charset=utf-8",
      );
      cleanHeaders.set("X-Request-Id", requestId);
      cleanHeaders.set("Cache-Control", "no-store");

      if (isStreaming && upstreamRes.body) {
        // Response headers arrived — release the connect/TTFT timer so long-running
        // coding/reasoning streams are never hard-killed at channel.timeoutMs (e.g. 60s).
        // Per-chunk idle timeout inside pull() still guards against stalled sockets.
        clearUpstreamTimer();
        const streamIdleTimeoutMs = Math.max(channel.timeoutMs, 90_000);
        let streamIdleTimer: ReturnType<typeof setTimeout> | null = null;
        const clearStreamIdleTimer = () => {
          if (streamIdleTimer !== null) {
            clearTimeout(streamIdleTimer);
            streamIdleTimer = null;
          }
        };
        const armStreamIdleTimer = () => {
          clearStreamIdleTimer();
          streamIdleTimer = setTimeout(() => {
            upstreamAbort.abort(new DOMException("Upstream stream idle timeout", "TimeoutError"));
          }, streamIdleTimeoutMs);
        };

        const accumulator = new UsageAccumulator(protocol);
        const decoder = new TextDecoder("utf-8");
        const encoder = new TextEncoder();
        const mappedAliasForScrub = upstreamModel !== model.id ? upstreamModel : "";
        let lineBuf = "";
        let clientCancelled = false;
        let settlementPromise: Promise<void> | null = null;
        let firstByteTtftMs: number | null = null;
        let sawMidStreamError = false;
        let midStreamErrorCode: string | null = null;

        const inspectAndMaybeScrubLine = (rawLine: string): string => {
          const trimmed = rawLine.trim();
          if (!trimmed.startsWith("data:")) return rawLine;
          const dataStr = trimmed.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") return rawLine;
          const hasUsage = dataStr.includes("usage");
          const hasError = dataStr.includes('"error"') || dataStr.includes("response.failed");
          const hasDeltaContent =
            dataStr.includes('"delta"') ||
            dataStr.includes('"content"') ||
            dataStr.includes('"text"') ||
            dataStr.includes('"thinking"') ||
            dataStr.includes('"arguments"') ||
            dataStr.includes('"content_block_start"') ||
            dataStr.includes('"response.output_item.added"');
          if (!hasUsage && !hasError && !hasDeltaContent) return rawLine;
          try {
            const obj = JSON.parse(dataStr) as unknown;
            if (hasDeltaContent) {
              accumulator.ingestOutputDelta(obj);
            }
            if (hasUsage) {
              accumulator.ingestPayload(obj, { isStreaming: true });
            }
            if (hasError && isPlainObject(obj)) {
              if (
                obj.type === "response.failed" &&
                isPlainObject(obj.response) &&
                isPlainObject(obj.response.error)
              ) {
                sawMidStreamError = true;
                midStreamErrorCode = "upstream_stream_error_frame";
                const errObj: Record<string, unknown> = { ...obj.response.error };
                if (typeof errObj.message === "string") {
                  errObj.message = sanitizeClientErrorMessage(
                    errObj.message,
                    "模型流式输出异常，请稍后重试",
                    upstreamHost,
                    channel.name,
                    upstreamApiKey,
                    mappedAliasForScrub,
                    channel.supplierSlug || "",
                  );
                }
                const scrubbed: Record<string, unknown> = {
                  ...obj,
                  response: {
                    ...obj.response,
                    error: errObj,
                  },
                };
                return `data: ${JSON.stringify(scrubbed)}`;
              }

              if (obj.type === "error" || (isPlainObject(obj.error) && !("choices" in obj))) {
                sawMidStreamError = true;
                midStreamErrorCode = "upstream_stream_error_frame";
                const scrubbed: Record<string, unknown> = { ...obj };
                if (isPlainObject(obj.error)) {
                  const errObj: Record<string, unknown> = { ...obj.error };
                  if (typeof errObj.message === "string") {
                    errObj.message = sanitizeClientErrorMessage(
                      errObj.message,
                      "模型流式输出异常，请稍后重试",
                      upstreamHost,
                      channel.name,
                      upstreamApiKey,
                      mappedAliasForScrub,
                      channel.supplierSlug || "",
                    );
                  }
                  scrubbed.error = errObj;
                } else if (typeof obj.message === "string") {
                  scrubbed.message = sanitizeClientErrorMessage(
                    obj.message,
                    "模型流式输出异常，请稍后重试",
                    upstreamHost,
                    channel.name,
                    upstreamApiKey,
                    mappedAliasForScrub,
                    channel.supplierSlug || "",
                  );
                }
                return `data: ${JSON.stringify(scrubbed)}`;
              }
            }
          } catch {
            // Ignore partial or non-JSON SSE data lines; preserve verbatim
          }
          return rawLine;
        };

        const runSettlementOnce = (
          settleStatus: number = upstreamRes.status,
          settleErrorCode: string | null = null,
        ): Promise<void> => {
          if (settlementPromise) return settlementPromise;
          settlementPromise = (async () => {
            const totalLatencyMs = Date.now() - startedAt;
            const attemptLatencyMs = Date.now() - attemptStartedAt;
            const ttftMs = firstByteTtftMs ?? headersArrivedMs;
            let usage = accumulator.getUsage();
            const hasFinalUsage = accumulator.hasFinalUsage();
            const emittedOutputChars = accumulator.getEmittedOutputChars();
            const effectiveErrorCode =
              settleErrorCode ?? (sawMidStreamError ? midStreamErrorCode : null);

            // Distinguish final upstream usage vs partial start usage (e.g. Anthropic `message_start`)
            // vs forwarded output deltas on mid-stream client cancellation:
            // 1. Final usage already arrived -> bill exact upstream usage verbatim.
            // 2. Partial/no usage + actual output content forwarded -> preserve real prompt/cache counts
            //    (fallback to estPromptTokens only when promptTokens === 0) and estimate bounded completion tokens.
            // 3. No final usage + zero forwarded output content:
            //    - If upstream already confirmed completionTokens > 0, bill confirmed usage (`200 client_cancelled`).
            //    - Otherwise (role-only frame, empty stream, or Anthropic `message_start` with output_tokens=0),
            //      treat as zero-output cancel (`499 released`, ¥0 charge).
            let isZeroOutputClientCancel = false;
            if (effectiveErrorCode === "client_cancelled" && !sawMidStreamError) {
              if (hasFinalUsage) {
                isZeroOutputClientCancel = usage.promptTokens + usage.completionTokens === 0;
              } else if (emittedOutputChars > 0) {
                const rawEstCompletion = Math.max(1, Math.ceil(emittedOutputChars / 3));
                const mergedCompletion = Math.max(usage.completionTokens, rawEstCompletion);
                const boundedCompletion =
                  forwardedMaxOutputTokens !== null
                    ? Math.min(mergedCompletion, forwardedMaxOutputTokens)
                    : mergedCompletion;
                usage = {
                  promptTokens: usage.promptTokens > 0 ? usage.promptTokens : estPromptTokens,
                  completionTokens: boundedCompletion,
                  cachedTokens: usage.promptTokens > 0 ? usage.cachedTokens : 0,
                  cacheWriteTokens: usage.promptTokens > 0 ? usage.cacheWriteTokens : 0,
                };
              } else if (usage.completionTokens === 0) {
                usage = {
                  promptTokens: 0,
                  completionTokens: 0,
                  cachedTokens: 0,
                  cacheWriteTokens: 0,
                };
                isZeroOutputClientCancel = true;
              }
            }

            let effectiveStatus =
              sawMidStreamError && settleStatus < 400 ? 502 : settleStatus;
            if (isZeroOutputClientCancel && effectiveStatus < 400) {
              effectiveStatus = 499;
            }
            const isErrorSettle = effectiveStatus >= 400;
            const costMicro = isErrorSettle || isFreeTrial ? 0 : calculateTokenCostMicro(model, usage);
            const purchaseMicro = isErrorSettle ? null : calculatePurchaseCostMicro(channel, usage);

            const isCleanSuccess =
              !isErrorSettle && effectiveErrorCode === null && !sawMidStreamError;
            const isClientCancel =
              effectiveErrorCode === "client_cancelled" && !sawMidStreamError;

            const healthAndAttemptPromise = isCleanSuccess
              ? Promise.all([
                  recordChannelSuccess(c.env.DB, channel.id),
                  recordGatewayAttempt(c.env.DB, {
                    requestId,
                    seq,
                    channelId: channel.id,
                    result: "ok",
                    httpStatus: upstreamRes.status,
                    errorCode: null,
                    ttftMs,
                    latencyMs: attemptLatencyMs,
                    purchaseMicro,
                  }),
                  recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
                    channelId: channel.id,
                    modelId: model.id,
                    protocol,
                    username: keyRecord.username,
                    ipCluster,
                    outcome: "ok",
                    errorCode: null,
                    ttftMs,
                    latencyMs: attemptLatencyMs,
                    isHalfOpenProbe: channel.isHalfOpenProbe,
                  }),
                ])
              : isClientCancel
                ? Promise.all([
                    recordGatewayAttempt(c.env.DB, {
                      requestId,
                      seq,
                      channelId: channel.id,
                      result: "client_cancelled",
                      httpStatus: effectiveStatus,
                      errorCode: "client_cancelled",
                      ttftMs,
                      latencyMs: attemptLatencyMs,
                      purchaseMicro,
                    }),
                    recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
                      channelId: channel.id,
                      modelId: model.id,
                      protocol,
                      username: keyRecord.username,
                      ipCluster,
                      outcome: "client_error",
                      errorCode: "client_cancelled",
                      ttftMs,
                      latencyMs: attemptLatencyMs,
                      isHalfOpenProbe: false,
                    }),
                  ])
                : Promise.all([
                    recordChannelFailure(
                      c.env.DB,
                      channel.id,
                      effectiveErrorCode || "upstream_stream_error",
                    ),
                    recordGatewayAttempt(c.env.DB, {
                      requestId,
                      seq,
                      channelId: channel.id,
                      result: "stream_error",
                      httpStatus: effectiveStatus,
                      errorCode: effectiveErrorCode || "upstream_stream_error",
                      ttftMs,
                      latencyMs: attemptLatencyMs,
                      purchaseMicro,
                    }),
                    recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
                      channelId: channel.id,
                      modelId: model.id,
                      protocol,
                      username: keyRecord.username,
                      ipCluster,
                      outcome: "attributable_fail",
                      errorCode: effectiveErrorCode || "upstream_stream_error",
                      ttftMs,
                      latencyMs: attemptLatencyMs,
                      isHalfOpenProbe: channel.isHalfOpenProbe,
                    }),
                  ]);

            const settlePromise = Promise.all([
              settleUsageAtomically(c.env.DB, {
                requestId,
                username: keyRecord.username,
                keyId: keyRecord.id,
                modelId: model.id,
                endpoint: subPath,
                channelId: channel.id,
                holdMicro: activeHoldMicro,
                costMicro,
                purchaseMicro,
                promptTokens: usage.promptTokens,
                completionTokens: usage.completionTokens,
                cachedTokens: usage.cachedTokens,
                cacheWriteTokens: usage.cacheWriteTokens,
                isFreeTrial,
                freeCampaignId,
                bjDay: freeBjDay,
                routingProfile: keyRecord.routingProfile,
                latencyMs: totalLatencyMs,
                httpStatus: effectiveStatus,
                errorCode: effectiveErrorCode,
              }).catch((err) => {
                console.error(
                  JSON.stringify({
                    event: "gateway_stream_settle_error",
                    requestId,
                    message: err instanceof Error ? err.message : String(err),
                  }),
                );
              }),
              healthAndAttemptPromise.catch((err) => {
                console.error(
                  JSON.stringify({
                    event: "gateway_stream_health_error",
                    requestId,
                    message: err instanceof Error ? err.message : String(err),
                  }),
                );
              }),
            ]);

            if (!scheduleBackground(c, settlePromise)) {
              await settlePromise;
            }
          })();
          return settlementPromise;
        };

        const reader = upstreamRes.body.getReader();
        const proxiedStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              while (true) {
                armStreamIdleTimer();
                let readRes: ReadableStreamReadResult<Uint8Array>;
                try {
                  readRes = await reader.read();
                } finally {
                  clearStreamIdleTimer();
                }
                const { done, value } = readRes;
                if (done) {
                  if (clientCancelled) {
                    await runSettlementOnce(upstreamRes.status, "client_cancelled");
                    return;
                  }
                  const tail = decoder.decode();
                  if (tail) lineBuf += tail;
                  if (lineBuf.length > 0) {
                    const outLine = inspectAndMaybeScrubLine(lineBuf);
                    lineBuf = "";
                    controller.enqueue(encoder.encode(outLine));
                  }
                  await runSettlementOnce(upstreamRes.status, null);
                  controller.close();
                  return;
                }
                if (value && value.byteLength > 0) {
                  if (firstByteTtftMs === null) {
                    firstByteTtftMs = Math.max(1, Date.now() - attemptStartedAt);
                  }
                  const decoded = decoder.decode(value, { stream: true });
                  if (!decoded) continue;
                  lineBuf += decoded;
                  let emitted = "";
                  let nlIdx = lineBuf.indexOf("\n");
                  while (nlIdx !== -1) {
                    const line = lineBuf.slice(0, nlIdx);
                    lineBuf = lineBuf.slice(nlIdx + 1);
                    emitted += `${inspectAndMaybeScrubLine(line)}\n`;
                    nlIdx = lineBuf.indexOf("\n");
                  }
                  if (lineBuf.length > MAX_SSE_LINE_CHARS) {
                    emitted += lineBuf.slice(0, lineBuf.length - 4096);
                    lineBuf = lineBuf.slice(-4096);
                  }
                  if (emitted.length > 0) {
                    controller.enqueue(encoder.encode(emitted));
                    return;
                  }
                }
              }
            } catch (err) {
              clearStreamIdleTimer();
              if (clientCancelled) {
                await runSettlementOnce(upstreamRes.status, "client_cancelled");
                return;
              }
              await runSettlementOnce(502, "upstream_stream_error");
              controller.error(err);
            }
          },
          async cancel(reason) {
            clientCancelled = true;
            clearStreamIdleTimer();
            await reader.cancel(reason).catch(() => undefined);
            await runSettlementOnce(upstreamRes.status, "client_cancelled");
          },
        });

        // Stream now owns settlement lifecycle
        settled = true;
        return new Response(proxiedStream, {
          status: upstreamRes.status,
          headers: cleanHeaders,
        });
      }

      // Non-streaming 2xx response — wait until full response body reads cleanly before marking ok!
      let rawText: string;
      try {
        rawText = await upstreamRes.text();
      } finally {
        clearUpstreamTimer();
      }
      const attemptLatencyMs = Date.now() - attemptStartedAt;
      const accumulator = new UsageAccumulator(protocol);
      try {
        const json = JSON.parse(rawText);
        accumulator.ingestPayload(json);
      } catch {
        // Non-JSON payload; settle with 0 tokens
      }
      const usage = accumulator.getUsage();
      const costMicro = isFreeTrial ? 0 : calculateTokenCostMicro(model, usage);
      const purchaseMicro = calculatePurchaseCostMicro(channel, usage);

      settled = true;
      await Promise.all([
        settleUsageAtomically(c.env.DB, {
          requestId,
          username: keyRecord.username,
          keyId: keyRecord.id,
          modelId: model.id,
          endpoint: subPath,
          channelId: channel.id,
          holdMicro: activeHoldMicro,
          costMicro,
          purchaseMicro,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          cachedTokens: usage.cachedTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          isFreeTrial,
          freeCampaignId,
          bjDay: freeBjDay,
          routingProfile: keyRecord.routingProfile,
          latencyMs: Date.now() - startedAt,
          httpStatus: upstreamRes.status,
          errorCode: null,
        }),
        recordChannelSuccess(c.env.DB, channel.id),
        recordGatewayAttempt(c.env.DB, {
          requestId,
          seq,
          channelId: channel.id,
          result: "ok",
          httpStatus: upstreamRes.status,
          errorCode: null,
          ttftMs: headersArrivedMs,
          latencyMs: attemptLatencyMs,
          purchaseMicro,
        }),
        recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
          channelId: channel.id,
          modelId: model.id,
          protocol,
          username: keyRecord.username,
          ipCluster,
          outcome: "ok",
          errorCode: null,
          ttftMs: headersArrivedMs,
          latencyMs: attemptLatencyMs,
          isHalfOpenProbe: channel.isHalfOpenProbe,
        }),
      ]);

      return new Response(rawText, {
        status: upstreamRes.status,
        headers: cleanHeaders,
      });
    }

    // All candidates failed or non-retryable 4xx -> refund 100% hold (or release free inflight), log with cost_micro = 0
    settled = true;
    await settleUsageAtomically(c.env.DB, {
      requestId,
      username: keyRecord.username,
      keyId: keyRecord.id,
      modelId: model.id,
      endpoint: subPath,
      channelId: lastChannel?.id ?? null,
      holdMicro: activeHoldMicro,
      costMicro: 0,
      purchaseMicro: null,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      isFreeTrial,
      freeCampaignId,
      bjDay: freeBjDay,
      routingProfile: keyRecord.routingProfile,
      latencyMs: Date.now() - startedAt,
      httpStatus: finalStatus,
      errorCode: finalErrorCode,
    });

    return gatewayErrorResponse(
      c,
      protocol,
      finalStatus,
      finalErrorType,
      finalErrorCode,
      finalErrorMessage,
      requestId,
    );
  } catch {
    if (!settled) {
      settled = true;
      const bodyErrTasks: Promise<unknown>[] = [
        settleUsageAtomically(c.env.DB, {
          requestId,
          username: keyRecord.username,
          keyId: keyRecord.id,
          modelId: model.id,
          endpoint: subPath,
          channelId: lastChannel?.id ?? null,
          holdMicro: activeHoldMicro,
          costMicro: 0,
          purchaseMicro: null,
          promptTokens: 0,
          completionTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          isFreeTrial,
          freeCampaignId,
          bjDay: freeBjDay,
          routingProfile: keyRecord.routingProfile,
          latencyMs: Date.now() - startedAt,
          httpStatus: 502,
          errorCode: "upstream_body_error",
        }).catch(() => undefined),
      ];
      if (lastChannel) {
        const elapsed = Date.now() - lastAttemptStartedAt;
        bodyErrTasks.push(
          recordChannelFailure(c.env.DB, lastChannel.id, "upstream_body_error"),
          recordGatewayAttempt(c.env.DB, {
            requestId,
            seq: Math.max(1, attemptSeq),
            channelId: lastChannel.id,
            result: "body_error",
            httpStatus: 502,
            errorCode: "upstream_body_error",
            ttftMs: null,
            latencyMs: elapsed,
            purchaseMicro: null,
          }),
          recordChannelHealthEventAndEvaluateCircuit(c.env.DB, {
            channelId: lastChannel.id,
            modelId: model.id,
            protocol,
            username: keyRecord.username,
            ipCluster,
            outcome: "attributable_fail",
            errorCode: "upstream_body_error",
            ttftMs: null,
            latencyMs: elapsed,
            isHalfOpenProbe: lastChannel.isHalfOpenProbe,
          }),
        );
      }
      await Promise.all(bodyErrTasks);
    }
    return gatewayErrorResponse(
      c,
      protocol,
      502,
      "api_error",
      "upstream_body_error",
      "模型响应读取中断，未产生扣费，请稍后重试",
      requestId,
    );
  }
}

gatewayProxyRoutes.post("/chat/completions", (c) => handleProxyPost(c, "/chat/completions"));
gatewayProxyRoutes.post("/responses", (c) => handleProxyPost(c, "/responses"));
gatewayProxyRoutes.post("/messages", (c) => handleProxyPost(c, "/messages"));

gatewayProxyRoutes.all("*", (c) => {
  const requestId = `req_rp_${randomHex(12)}`;
  return gatewayErrorResponse(
    c,
    "openai",
    404,
    "invalid_request_error",
    "not_found",
    `不支持的网关路径: ${c.req.path}`,
    requestId,
  );
});
