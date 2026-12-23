import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { Env } from "../env.js";
import {
  MIN_HOLD_MICRO,
  authenticateApiKey,
  calculateTokenCostMicro,
  decryptUpstreamApiKey,
  ensureWallet,
  getModelById,
  holdBalanceAndKeyQuotaAtomically,
  listModels,
  randomHex,
  recordChannelFailure,
  recordChannelSuccess,
  selectOrderedUpstreamChannels,
  settleUsageAtomically,
  type TokenUsageCounts,
} from "../lib/gateway-store.js";

export const gatewayProxyRoutes = new Hono<{ Bindings: Env }>();

const MAX_FAILOVER_ATTEMPTS = 3;
const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);
const UPSTREAM_FAILOVER_AUTH_STATUSES = new Set([401, 402, 403]);
const MAX_SSE_LINE_CHARS = 262_144;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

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
class UsageAccumulator {
  private readonly protocol: ProtocolKind;
  private promptTokens = 0;
  private completionTokens = 0;
  private cachedTokens = 0;
  private anthropicUncached = 0;
  private anthropicCacheRead = 0;
  private anthropicOutput = 0;
  private sawAnthropicNative = false;

  constructor(protocol: ProtocolKind) {
    this.protocol = protocol;
  }

  ingestPayload(payload: unknown): void {
    if (!isPlainObject(payload)) return;

    // OpenAI Responses API: { type: "response.completed", response: { usage: {...} } }
    if (isPlainObject(payload.response) && isPlainObject(payload.response.usage)) {
      this.ingestUsageObject(payload.response.usage);
    }

    // Anthropic Messages streaming `message_start`: { type: "message_start", message: { usage: {...} } }
    if (isPlainObject(payload.message) && isPlainObject(payload.message.usage)) {
      this.ingestUsageObject(payload.message.usage);
    }

    // Standard top-level `usage` (OpenAI Chat, non-streaming Responses, non-streaming Anthropic, Anthropic `message_delta`)
    if (isPlainObject(payload.usage)) {
      this.ingestUsageObject(payload.usage);
    }
  }

  private ingestUsageObject(u: Record<string, unknown>): void {
    if (this.protocol === "anthropic" && ("input_tokens" in u || "output_tokens" in u || "cache_read_input_tokens" in u)) {
      this.sawAnthropicNative = true;
      const inTok = nonNegInt(u.input_tokens);
      const cacheCreate = nonNegInt(u.cache_creation_input_tokens);
      const cacheRead = nonNegInt(u.cache_read_input_tokens);
      const outTok = nonNegInt(u.output_tokens);

      if (inTok + cacheCreate > 0) {
        this.anthropicUncached = Math.max(this.anthropicUncached, inTok + cacheCreate);
      }
      if (cacheRead > 0) {
        this.anthropicCacheRead = Math.max(this.anthropicCacheRead, cacheRead);
      }
      if (outTok > 0) {
        this.anthropicOutput = Math.max(this.anthropicOutput, outTok);
      }
      return;
    }

    const prompt = nonNegInt(u.prompt_tokens ?? u.input_tokens);
    const completion = nonNegInt(u.completion_tokens ?? u.output_tokens);

    let cached = 0;
    if (isPlainObject(u.prompt_tokens_details)) {
      cached = Math.max(cached, nonNegInt(u.prompt_tokens_details.cached_tokens));
    }
    if (isPlainObject(u.input_tokens_details)) {
      cached = Math.max(cached, nonNegInt(u.input_tokens_details.cached_tokens));
    }
    cached = Math.max(cached, nonNegInt(u.cache_read_input_tokens));

    if (prompt > 0) this.promptTokens = Math.max(this.promptTokens, prompt);
    if (completion > 0) this.completionTokens = Math.max(this.completionTokens, completion);
    if (cached > 0) this.cachedTokens = Math.max(this.cachedTokens, cached);
  }

  getUsage(): Required<TokenUsageCounts> {
    if (this.sawAnthropicNative) {
      return {
        promptTokens: this.anthropicUncached + this.anthropicCacheRead,
        completionTokens: this.anthropicOutput,
        cachedTokens: this.anthropicCacheRead,
      };
    }
    return {
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
      cachedTokens: Math.min(this.promptTokens, this.cachedTokens),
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

  const keyRecord = await authenticateApiKey(c.env.DB, rawKey);
  if (!keyRecord) {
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

  // 1. Authenticate sk-rp-... key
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

  const keyRecord = await authenticateApiKey(c.env.DB, rawKey);
  if (!keyRecord) {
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

  // 2. Check wallet active & minimum balance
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
  if (wallet.balanceMicro < MIN_HOLD_MICRO) {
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

  // 3. Check per-key quota cap
  if (!keyRecord.unlimitedQuota && keyRecord.usedMicro >= keyRecord.quotaLimitMicro) {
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

  // 4. Parse JSON request body
  let parsedBody: unknown;
  try {
    parsedBody = await c.req.json();
  } catch {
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

  // 5. Verify model is enabled & permitted by key's allowedModels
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

  // 6. Select up to 3 candidate upstream channels (hidden from end users)
  const candidates = (await selectOrderedUpstreamChannels(c.env.DB, model.id, protocol)).slice(
    0,
    MAX_FAILOVER_ATTEMPTS,
  );
  if (candidates.length === 0) {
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

  // 7. Atomically hold minimum entry balance AND per-key quota cap
  const holdRes = await holdBalanceAndKeyQuotaAtomically(
    c.env.DB,
    keyRecord.username,
    keyRecord.id,
    MIN_HOLD_MICRO,
  );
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

  // 8. Execute failover loop across up to 3 hidden channels with guaranteed hold settlement
  let finalStatus: 400 | 404 | 413 | 422 | 429 | 502 | 503 | 504 = 503;
  let finalErrorType = "api_error";
  let finalErrorCode = "service_unavailable";
  let finalErrorMessage = "服务暂时繁忙，请稍后重试";
  let lastChannelId: number | null = null;
  let settled = false;

  try {
    for (const channel of candidates) {
      lastChannelId = channel.id;

      let upstreamApiKey: string;
      try {
        upstreamApiKey = await decryptUpstreamApiKey(channel.apiKeyEnc, c.env);
      } catch {
        const failPromise = recordChannelFailure(c.env.DB, channel.id, "key_config_error");
        if (!scheduleBackground(c, failPromise)) await failPromise;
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

      let upstreamRes: Response;
      try {
        upstreamRes = await fetch(upstreamUrl, {
          method: "POST",
          headers: upstreamHeaders,
          body: JSON.stringify(forwardBody),
          redirect: "manual",
          signal: AbortSignal.timeout(channel.timeoutMs),
        });
      } catch (err) {
        const errName = err instanceof Error ? err.name : "";
        const isTimeout = errName === "TimeoutError" || errName === "AbortError";
        finalStatus = isTimeout ? 504 : 502;
        finalErrorType = "api_error";
        finalErrorCode = isTimeout ? "upstream_timeout" : "upstream_network_error";
        finalErrorMessage = isTimeout ? "模型响应超时，请稍后重试" : "模型网关连接异常，请稍后重试";
        const failPromise = recordChannelFailure(c.env.DB, channel.id, finalErrorCode);
        if (!scheduleBackground(c, failPromise)) await failPromise;
        continue;
      }

      // Treat unexpected redirects as upstream failure (never follow redirects automatically)
      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        finalStatus = 502;
        finalErrorType = "api_error";
        finalErrorCode = "upstream_redirect";
        finalErrorMessage = "模型服务响应异常，请稍后重试";
        const failPromise = recordChannelFailure(c.env.DB, channel.id, "upstream_redirect");
        if (!scheduleBackground(c, failPromise)) await failPromise;
        continue;
      }

      // Failover to backup supplier on upstream supplier auth/billing errors (401/402/403)
      if (UPSTREAM_FAILOVER_AUTH_STATUSES.has(upstreamRes.status)) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        finalStatus = 503;
        finalErrorType = "api_error";
        finalErrorCode = "service_unavailable";
        finalErrorMessage = "模型服务暂时繁忙，请稍后重试";
        const failPromise = recordChannelFailure(c.env.DB, channel.id, `upstream_${upstreamRes.status}`);
        if (!scheduleBackground(c, failPromise)) await failPromise;
        continue;
      }

      // Retry next channel on retryable statuses (429, 500, 502, 503, 504)
      if (RETRYABLE_UPSTREAM_STATUSES.has(upstreamRes.status)) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        finalStatus = upstreamRes.status === 429 ? 429 : upstreamRes.status === 504 ? 504 : 503;
        finalErrorType = upstreamRes.status === 429 ? "rate_limit_error" : "api_error";
        finalErrorCode = `upstream_${upstreamRes.status}`;
        finalErrorMessage =
          upstreamRes.status === 429
            ? "当前请求并发较高，请稍后重试"
            : "模型服务暂时繁忙，请稍后重试";
        const failPromise = recordChannelFailure(c.env.DB, channel.id, finalErrorCode);
        if (!scheduleBackground(c, failPromise)) await failPromise;
        continue;
      }

      // Non-retryable client 4xx (do NOT failover on user request errors)
      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => "");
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
        );
        break;
      }

      // Success (2xx) — record healthy channel, strip all upstream headers, stream or settle!
      const okPromise = recordChannelSuccess(c.env.DB, channel.id);
      if (!scheduleBackground(c, okPromise)) {
        await okPromise;
      }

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
        const accumulator = new UsageAccumulator(protocol);
        const decoder = new TextDecoder("utf-8");
        let lineBuf = "";
        let streamSettled = false;

        const processLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) return;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") return;
          if (!dataStr.includes("usage")) return;
          try {
            const obj = JSON.parse(dataStr);
            accumulator.ingestPayload(obj);
          } catch {
            // Ignore partial or non-JSON SSE data lines
          }
        };

        const runSettlementOnce = async (
          settleStatus: number = upstreamRes.status,
          settleErrorCode: string | null = null,
        ) => {
          if (streamSettled) return;
          streamSettled = true;
          const usage = accumulator.getUsage();
          const costMicro = settleStatus >= 400 ? 0 : calculateTokenCostMicro(model, usage);
          const settlePromise = settleUsageAtomically(c.env.DB, {
            requestId,
            username: keyRecord.username,
            keyId: keyRecord.id,
            modelId: model.id,
            endpoint: subPath,
            channelId: channel.id,
            holdMicro: MIN_HOLD_MICRO,
            costMicro,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            cachedTokens: usage.cachedTokens,
            latencyMs: Date.now() - startedAt,
            httpStatus: settleStatus,
            errorCode: settleErrorCode,
          }).catch((err) => {
            console.error(
              JSON.stringify({
                event: "gateway_stream_settle_error",
                requestId,
                message: err instanceof Error ? err.message : String(err),
              }),
            );
          });

          if (!scheduleBackground(c, settlePromise)) {
            await settlePromise;
          }
        };

        const reader = upstreamRes.body.getReader();
        const proxiedStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                const tail = decoder.decode();
                if (tail) lineBuf += tail;
                if (lineBuf.trim()) {
                  processLine(lineBuf);
                  lineBuf = "";
                }
                await runSettlementOnce(upstreamRes.status, null);
                controller.close();
                return;
              }
              if (value) {
                controller.enqueue(value);
                const decoded = decoder.decode(value, { stream: true });
                if (decoded) {
                  lineBuf += decoded;
                  let nlIdx = lineBuf.indexOf("\n");
                  while (nlIdx !== -1) {
                    const line = lineBuf.slice(0, nlIdx);
                    lineBuf = lineBuf.slice(nlIdx + 1);
                    processLine(line);
                    nlIdx = lineBuf.indexOf("\n");
                  }
                  if (lineBuf.length > MAX_SSE_LINE_CHARS) {
                    lineBuf = lineBuf.slice(-4096);
                  }
                }
              }
            } catch (err) {
              await runSettlementOnce(502, "upstream_stream_error");
              controller.error(err);
            }
          },
          async cancel(reason) {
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

      // Non-streaming 2xx response
      const rawText = await upstreamRes.text();
      const accumulator = new UsageAccumulator(protocol);
      try {
        const json = JSON.parse(rawText);
        accumulator.ingestPayload(json);
      } catch {
        // Non-JSON payload; settle with 0 tokens
      }
      const usage = accumulator.getUsage();
      const costMicro = calculateTokenCostMicro(model, usage);

      settled = true;
      await settleUsageAtomically(c.env.DB, {
        requestId,
        username: keyRecord.username,
        keyId: keyRecord.id,
        modelId: model.id,
        endpoint: subPath,
        channelId: channel.id,
        holdMicro: MIN_HOLD_MICRO,
        costMicro,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        cachedTokens: usage.cachedTokens,
        latencyMs: Date.now() - startedAt,
        httpStatus: upstreamRes.status,
        errorCode: null,
      });

      return new Response(rawText, {
        status: upstreamRes.status,
        headers: cleanHeaders,
      });
    }

    // All candidates failed or non-retryable 4xx -> refund 100% hold, log with cost_micro = 0
    settled = true;
    await settleUsageAtomically(c.env.DB, {
      requestId,
      username: keyRecord.username,
      keyId: keyRecord.id,
      modelId: model.id,
      endpoint: subPath,
      channelId: lastChannelId,
      holdMicro: MIN_HOLD_MICRO,
      costMicro: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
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
      await settleUsageAtomically(c.env.DB, {
        requestId,
        username: keyRecord.username,
        keyId: keyRecord.id,
        modelId: model.id,
        endpoint: subPath,
        channelId: lastChannelId,
        holdMicro: MIN_HOLD_MICRO,
        costMicro: 0,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        latencyMs: Date.now() - startedAt,
        httpStatus: 502,
        errorCode: "upstream_body_error",
      }).catch(() => undefined);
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
