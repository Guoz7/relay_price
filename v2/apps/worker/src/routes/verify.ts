import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  KeyVerifyRequestSchema,
  RADAR_TICKET_RE,
  VERIFY_PACKAGE_SPECS,
  VERIFY_TIER_SPECS,
  VerifySuiteRequestSchema,
  type VerifyReportV2,
  type VerifySuiteResponse,
} from "@relay/shared";
import { type Env, isPrivateHost } from "../env.js";
import { verifyReportSignature } from "../lib/report-signer.js";
import { hashClientIp } from "../lib/shield.js";
import { VerifyEngineError, runVerifySuite } from "../lib/verify-engine.js";
import {
  COMMONS_RISK_BOUNDARY_NOTE,
  getVerifyReportById,
  listCommonsReports,
  lookupFreshCommonsReport,
  publishReportToPool,
  saveVerifyReport,
} from "../lib/verify-pool.js";

export const verifyRoutes = new Hono<{ Bindings: Env }>();

export interface WelfareWebhookStatus {
  sent: boolean;
  delivered: boolean;
  already_unlocked: boolean;
  http_status: number;
}

const RADAR_ALLOWED_HOSTS = new Set(["free.agentied.top", "fast.agentied.top"]);
const DEFAULT_RADAR_WEBHOOK_URL = "https://free.agentied.top/api/welfare/webhooks/radar-verified";
const MAX_WEBHOOK_RESP_CHARS = 16384;

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Normalizes both v2 camelCase requests (`baseUrl`, `apiKey`, `radarTicket`)
 * and v1 snake_case compatibility payloads (`base_url`, `api_key`, `radar_ticket`).
 */
export function normalizeVerifyBody(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const model = typeof obj.model === "string" ? obj.model.trim() : obj.model;
  let protocol = obj.protocol;
  if (protocol === "auto") {
    protocol = typeof model === "string" && model.toLowerCase().includes("claude") ? "anthropic" : "openai";
  }
  return {
    baseUrl: obj.baseUrl ?? obj.base_url,
    apiKey: obj.apiKey ?? obj.api_key,
    model,
    protocol,
    radarTicket: obj.radarTicket ?? obj.radar_ticket,
  };
}

/**
 * Signs and dispatches an async radar-verified webhook to agentied-free
 * when a live key probe succeeds on an allowlisted welfare origin.
 */
export async function dispatchWelfareRadarWebhook(
  env: Env,
  radarTicket: string | undefined,
  baseUrl: string,
  meta: { model: string; protocol: string; action?: string; passed: boolean },
): Promise<WelfareWebhookStatus | null> {
  if (typeof radarTicket !== "string") return null;
  const ticket = radarTicket.trim();
  if (!RADAR_TICKET_RE.test(ticket) || meta.passed !== true) return null;

  let host = "";
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "https:") return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!RADAR_ALLOWED_HOSTS.has(host)) return null;

  const secret = (env.RADAR_WEBHOOK_SECRET || "").trim() || (env.RADAR_RECEIPT_SECRET || "").trim();
  if (!secret) return null;

  const ts = Math.floor(Date.now() / 1000);
  const eventId = `radar_${ts}_${crypto.randomUUID().slice(0, 12)}`;
  const bodyStr = JSON.stringify({
    event_id: eventId,
    ticket,
    host,
    base_url: baseUrl,
    model: meta.model || null,
    protocol: meta.protocol || null,
    action: meta.action || "verify",
    passed: true,
    ts,
  });

  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(bodyStr));
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const webhookUrl = (env.FREE_RADAR_WEBHOOK_URL || "").trim() || DEFAULT_RADAR_WEBHOOK_URL;
  try {
    const r = await fetch(webhookUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Welfare-Signature": `sha256=${hex}`,
        "X-Welfare-Timestamp": String(ts),
      },
      body: bodyStr,
      signal: AbortSignal.timeout(4500),
    });

    if (r.status >= 300 && r.status < 400) {
      try {
        await r.body?.cancel();
      } catch {
        // Ignore stream cancel errors on rejected redirect responses.
      }
      return { sent: true, delivered: false, already_unlocked: false, http_status: r.status };
    }

    let data: Record<string, unknown> | null = null;
    try {
      const txt = (await r.text()).slice(0, MAX_WEBHOOK_RESP_CHARS);
      if (txt) {
        const parsed: unknown = JSON.parse(txt);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        }
      }
    } catch {
      data = null;
    }

    const nested = data?.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : null;
    const msg = typeof data?.message === "string" ? data.message : "";
    const alreadyClaimed = Boolean(
      nested?.already_claimed || data?.already_claimed || (r.status === 409 && msg.includes("已完成")),
    );
    const delivered = Boolean((r.ok && (!data || data.success !== false)) || alreadyClaimed);

    return {
      sent: true,
      delivered,
      already_unlocked: alreadyClaimed,
      http_status: r.status,
    };
  } catch {
    return { sent: true, delivered: false, already_unlocked: false, http_status: 0 };
  }
}

/**
 * Live Edge Key Verifier:
 * - Strictly SSRF-guards private/loopback hosts
 * - Never persists or logs the user's API key
 * - Measures latency, probes model response, and triggers optional radar webhook
 */
export async function handleVerifyPost(c: Context<{ Bindings: Env }>) {
  const raw = await c.req.json().catch(() => null);
  const parsed = KeyVerifyRequestSchema.safeParse(normalizeVerifyBody(raw));
  if (!parsed.success) {
    return c.json({ ok: false, error: "参数不合法，请检查接口地址与 API Key 格式", issues: parsed.error.issues }, 400);
  }

  const { baseUrl, apiKey, model, protocol, radarTicket } = parsed.data;
  const cleanTicket = radarTicket && RADAR_TICKET_RE.test(radarTicket) ? radarTicket : undefined;
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return c.json({ ok: false, error: "接口地址不是合法 URL" }, 400);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return c.json({ ok: false, error: "仅支持 HTTP/HTTPS 地址" }, 400);
  }
  if (isPrivateHost(u.hostname)) {
    return c.json({ ok: false, error: "安全策略拦截：禁止探测内网或本机地址" }, 403);
  }

  const cleanBase = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);

  try {
    let endpoint = `${cleanBase}/v1/chat/completions`;
    let headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    let payload: unknown = {
      model,
      messages: [{ role: "user", content: "Reply with OK only." }],
      max_tokens: 16,
      temperature: 0,
      stream: false,
    };

    if (protocol === "anthropic") {
      endpoint = `${cleanBase}/v1/messages`;
      headers = {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      };
      payload = {
        model,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply with OK only." }],
      };
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - started;
    const text = await res.text();

    let replyPreview = "";
    let returnedModel = "";
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;

    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      returnedModel = String(json.model || "");
      const choices = json.choices as Array<{ message?: { content?: string } }> | undefined;
      const contentArr = json.content as Array<{ text?: string }> | undefined;
      replyPreview = (choices?.[0]?.message?.content || contentArr?.[0]?.text || "").slice(0, 120);
      const usage = json.usage as Record<string, number> | undefined;
      if (usage) {
        promptTokens = usage.prompt_tokens ?? usage.input_tokens ?? null;
        completionTokens = usage.completion_tokens ?? usage.output_tokens ?? null;
      }
    } catch {
      replyPreview = text.slice(0, 160);
    }

    const welfareWebhook =
      res.ok && cleanTicket
        ? await dispatchWelfareRadarWebhook(c.env, cleanTicket, cleanBase, {
            model: returnedModel || model,
            protocol,
            action: "verify",
            passed: true,
          })
        : null;

    return c.json({
      ok: res.ok,
      httpStatus: res.status,
      elapsedMs,
      requestedModel: model,
      returnedModel: returnedModel || null,
      replyPreview: replyPreview || (res.ok ? "(空回复)" : text.slice(0, 180)),
      usage: { promptTokens, completionTokens },
      checkedAt: new Date().toISOString(),
      ...(welfareWebhook ? { welfare_webhook: welfareWebhook } : {}),
    });
  } catch (err) {
    const elapsedMs = Date.now() - started;
    const msg = err instanceof Error ? (err.name === "AbortError" ? "请求超时（>18秒）" : err.message) : "连接失败";
    return c.json({ ok: false, httpStatus: 0, elapsedMs, error: msg, checkedAt: new Date().toISOString() }, 200);
  } finally {
    clearTimeout(timer);
  }
}

verifyRoutes.post("/verify", handleVerifyPost);

export type DeepVerifyCheckId = "ttft" | "tool" | "cache" | "iq";

export interface DeepVerifyCheckItem {
  status: "pass" | "warn" | "fail" | "skipped";
  elapsedMs: number;
  httpStatus?: number;
  detail: string;
  ttftMs?: number | null;
  tps?: number | null;
  returnedModel?: string | null;
  toolCalled?: boolean;
  toolName?: string | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  promptTokens?: number | null;
}

export interface DeepVerifyResponse {
  ok: boolean;
  checkedAt: string;
  model: string;
  protocol: "openai" | "anthropic";
  summary: {
    passed: number;
    warned: number;
    failed: number;
    total: number;
    verdict: "excellent" | "partial" | "failed";
  };
  checks: Partial<Record<DeepVerifyCheckId, DeepVerifyCheckItem>>;
  error?: string;
}

const DEEP_CHECK_ORDER: readonly DeepVerifyCheckId[] = ["ttft", "tool", "cache", "iq"];
const DEEP_CHECK_TIMEOUT_MS = 15_000;
const MAX_PROBE_BODY_CHARS = 65_536;

const DeepVerifyCheckIdSchema = z.enum(["ttft", "tool", "cache", "iq"]);

const DeepVerifyRequestSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string().min(6).max(256),
  model: z.string().trim().min(1).max(120),
  protocol: z.enum(["openai", "anthropic", "auto"]).default("auto"),
  checks: z.array(DeepVerifyCheckIdSchema).min(1).max(4).optional(),
});

const CACHE_PROBE_TOPICS = [
  "Authentication",
  "RateLimiting",
  "RetryBackoff",
  "StreamingSSE",
  "ToolInvocation",
  "SchemaValidation",
  "TokenAccounting",
  "LatencyBudget",
  "ErrorPropagation",
  "CircuitBreaker",
  "HeaderSanitization",
  "PayloadEncoding",
  "ContentFiltering",
  "ContextWindow",
  "ModelRouting",
  "FailoverPolicy",
  "QuotaEnforcement",
  "AuditCompliance",
  "TLSHandshake",
  "KeepAlivePooling",
  "CacheLocality",
  "IdempotencyKey",
  "TimeoutGuard",
  "ResponseIntegrity",
  "Observability",
  "ZeroRetention",
  "ProtocolBridge",
  "BatchScheduling",
] as const;

function buildCacheProbeSystemPrompt(): string {
  const lines: string[] = [
    "You are an API gateway compliance verification assistant. Follow every deterministic protocol guideline listed below and keep replies minimal when asked for an acknowledgement.",
  ];
  for (let i = 1; i <= 44; i++) {
    const topic = CACHE_PROBE_TOPICS[(i - 1) % CACHE_PROBE_TOPICS.length] ?? "Compliance";
    const section = String(Math.ceil(i / 6)).padStart(2, "0");
    const code = String(i).padStart(3, "0");
    lines.push(
      `Rule R-${code} [Section ${section} / ${topic}]: Production relay clients must preserve stable system prompt prefixes across repeated turns, validate upstream protocol framing, account for cached versus uncached input tokens accurately, avoid silent tool call drops, and emit concise deterministic responses without altering structured JSON schemas.`,
    );
  }
  return lines.join("\n");
}

const CACHE_PROBE_SYSTEM_PROMPT = buildCacheProbeSystemPrompt();

function normalizeDeepVerifyBody(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawBase = obj.baseUrl ?? obj.base_url;
  const rawKey = obj.apiKey ?? obj.api_key;
  const model = typeof obj.model === "string" ? obj.model.trim() : obj.model;
  return {
    baseUrl: typeof rawBase === "string" ? rawBase.trim() : rawBase,
    apiKey: typeof rawKey === "string" ? rawKey.trim() : rawKey,
    model,
    protocol: obj.protocol ?? "auto",
    checks: obj.checks,
  };
}

function resolveDeepProtocol(protocol: "openai" | "anthropic" | "auto", model: string): "openai" | "anthropic" {
  if (protocol === "openai" || protocol === "anthropic") return protocol;
  return model.toLowerCase().includes("claude") ? "anthropic" : "openai";
}

function redactSecret(text: string, apiKey: string): string {
  let clean = text;
  if (apiKey && apiKey.length >= 4) {
    clean = clean.split(apiKey).join("[REDACTED]");
    const encoded = encodeURIComponent(apiKey);
    if (encoded !== apiKey) {
      clean = clean.split(encoded).join("[REDACTED]");
    }
  }
  return clean.replace(/\s+/g, " ").trim();
}

function formatUpstreamError(status: number, bodyText: string, apiKey: string): string {
  if (status >= 300 && status < 400) {
    return `上游返回重定向 (HTTP ${status})，请填写最终 HTTPS 接口地址`;
  }
  let msg = "";
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj = parsed.error && typeof parsed.error === "object" ? (parsed.error as Record<string, unknown>) : null;
    if (typeof errObj?.message === "string") msg = errObj.message;
    else if (typeof parsed.message === "string") msg = parsed.message;
    else if (typeof parsed.error === "string") msg = parsed.error;
  } catch {
    msg = bodyText;
  }
  const safe = redactSecret(msg, apiKey).slice(0, 140);
  return safe ? `HTTP ${status}：${safe}` : `HTTP ${status}`;
}

function formatFetchError(err: unknown, apiKey: string): string {
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return `单项探测超时（>${Math.round(DEEP_CHECK_TIMEOUT_MS / 1000)}秒）`;
    }
    return redactSecret(err.message, apiKey).slice(0, 140) || "上游连接失败";
  }
  return "上游连接失败";
}

function buildUpstreamTarget(
  cleanBase: string,
  apiKey: string,
  protocol: "openai" | "anthropic",
  acceptSse = false,
): { endpoint: string; headers: Record<string, string> } {
  if (protocol === "anthropic") {
    return {
      endpoint: `${cleanBase}/v1/messages`,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        ...(acceptSse ? { Accept: "text/event-stream" } : {}),
      },
    };
  }
  return {
    endpoint: `${cleanBase}/v1/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...(acceptSse ? { Accept: "text/event-stream" } : {}),
    },
  };
}

function extractReturnedModel(json: Record<string, unknown>): string | null {
  if (typeof json.model === "string" && json.model.trim()) return json.model.trim();
  const msg = json.message && typeof json.message === "object" ? (json.message as Record<string, unknown>) : null;
  if (msg && typeof msg.model === "string" && msg.model.trim()) return msg.model.trim();
  return null;
}

function extractTextContent(json: Record<string, unknown>, protocol: "openai" | "anthropic"): string {
  if (protocol === "anthropic" || Array.isArray(json.content)) {
    const arr = Array.isArray(json.content) ? json.content : [];
    const parts: string[] = [];
    for (const block of arr) {
      if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if ((b.type === "text" || b.type === undefined) && typeof b.text === "string") {
          parts.push(b.text);
        }
      }
    }
    return parts.join("");
  }
  const choices = Array.isArray(json.choices) ? json.choices : [];
  const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
  const message =
    first?.message && typeof first.message === "object" ? (first.message as Record<string, unknown>) : null;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
        ? ((part as Record<string, unknown>).text as string)
        : ""))
      .join("");
  }
  return "";
}

function asNonNegativeInt(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) return Math.round(val);
  return null;
}

function extractCacheUsage(
  json: Record<string, unknown>,
  protocol: "openai" | "anthropic",
): {
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  promptTokens: number | null;
} {
  const usage = json.usage && typeof json.usage === "object" ? (json.usage as Record<string, unknown>) : null;
  if (!usage) {
    return { cacheReadTokens: null, cacheCreationTokens: null, promptTokens: null };
  }
  const promptDetails =
    usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object"
      ? (usage.prompt_tokens_details as Record<string, unknown>)
      : null;
  const inputDetails =
    usage.input_tokens_details && typeof usage.input_tokens_details === "object"
      ? (usage.input_tokens_details as Record<string, unknown>)
      : null;

  const cacheReadTokens =
    asNonNegativeInt(usage.cache_read_input_tokens) ??
    asNonNegativeInt(promptDetails?.cached_tokens) ??
    asNonNegativeInt(usage.prompt_cache_hit_tokens) ??
    asNonNegativeInt(inputDetails?.cached_tokens);

  const cacheCreationTokens =
    asNonNegativeInt(usage.cache_creation_input_tokens) ??
    asNonNegativeInt(promptDetails?.cache_creation_tokens);

  const openAiPrompt = asNonNegativeInt(usage.prompt_tokens);
  const anthropicInput = asNonNegativeInt(usage.input_tokens);
  let promptTokens: number | null = openAiPrompt;
  if (promptTokens === null && anthropicInput !== null) {
    promptTokens =
      protocol === "anthropic"
        ? anthropicInput + (cacheReadTokens ?? 0) + (cacheCreationTokens ?? 0)
        : anthropicInput;
  }

  return { cacheReadTokens, cacheCreationTokens, promptTokens };
}

async function runTtftCheck(
  cleanBase: string,
  apiKey: string,
  model: string,
  protocol: "openai" | "anthropic",
): Promise<DeepVerifyCheckItem> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEP_CHECK_TIMEOUT_MS);

  try {
    const { endpoint, headers } = buildUpstreamTarget(cleanBase, apiKey, protocol, true);
    const payload =
      protocol === "anthropic"
        ? {
            model,
            max_tokens: 48,
            stream: true,
            messages: [{ role: "user", content: "Count from 1 to 10 separated by spaces. Output numbers only." }],
          }
        : {
            model,
            messages: [{ role: "user", content: "Count from 1 to 10 separated by spaces. Output numbers only." }],
            max_tokens: 48,
            stream: true,
          };

    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = (await res.text().catch(() => "")).slice(0, MAX_PROBE_BODY_CHARS);
      return {
        status: "fail",
        elapsedMs: Date.now() - started,
        httpStatus: res.status,
        ttftMs: null,
        tps: null,
        returnedModel: null,
        detail: `流式请求失败：${formatUpstreamError(res.status, errText, apiKey)}`,
      };
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json") || !res.body) {
      const bodyText = (await res.text().catch(() => "")).slice(0, MAX_PROBE_BODY_CHARS);
      const elapsedMs = Date.now() - started;
      let returnedModel: string | null = null;
      try {
        const json = JSON.parse(bodyText) as Record<string, unknown>;
        returnedModel = extractReturnedModel(json);
      } catch {
        // Ignore JSON parse errors on fallback response
      }
      return {
        status: "warn",
        elapsedMs,
        httpStatus: res.status,
        ttftMs: elapsedMs,
        tps: null,
        returnedModel,
        detail: `上游忽略流式参数返回非 SSE JSON，已降级读取（总耗时 ${elapsedMs}ms，无法测真实流式首字延迟）`,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuf = "";
    let rawFallback = "";
    let sawSseData = false;
    let ttftMs: number | null = null;
    let returnedModel: string | null = null;
    let fullText = "";
    let textChunkCount = 0;
    let usageOutputTokens: number | null = null;

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) return;
      sawSseData = true;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") return;
      try {
        const obj = JSON.parse(dataStr) as Record<string, unknown>;
        if (!returnedModel) {
          returnedModel = extractReturnedModel(obj);
        }

        let deltaPiece = "";
        if (protocol === "anthropic") {
          if (obj.type === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
            const d = obj.delta as Record<string, unknown>;
            if (typeof d.text === "string") deltaPiece = d.text;
            else if (typeof d.thinking === "string") deltaPiece = d.thinking;
          }
          const usage = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : null;
          const outTok = asNonNegativeInt(usage?.output_tokens);
          if (outTok !== null && outTok > 0) usageOutputTokens = outTok;
        } else {
          const choices = Array.isArray(obj.choices) ? obj.choices : [];
          const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
          const delta = first?.delta && typeof first.delta === "object" ? (first.delta as Record<string, unknown>) : null;
          if (delta) {
            if (typeof delta.content === "string") deltaPiece = delta.content;
            else if (typeof delta.reasoning_content === "string") deltaPiece = delta.reasoning_content;
          }
          const usage = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : null;
          const outTok = asNonNegativeInt(usage?.completion_tokens);
          if (outTok !== null && outTok > 0) usageOutputTokens = outTok;
        }

        if (deltaPiece.length > 0) {
          if (ttftMs === null) {
            ttftMs = Math.max(0, Date.now() - started);
          }
          fullText += deltaPiece;
          textChunkCount += 1;
        }
      } catch {
        // Ignore malformed SSE JSON fragment
      }
    };

    let streamFinished = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          streamFinished = true;
          break;
        }
        const decoded = decoder.decode(value, { stream: true });
        if (rawFallback.length < MAX_PROBE_BODY_CHARS) {
          rawFallback += decoded.slice(0, MAX_PROBE_BODY_CHARS - rawFallback.length);
        }
        lineBuf += decoded;
        let nlIdx = lineBuf.indexOf("\n");
        while (nlIdx !== -1) {
          processLine(lineBuf.slice(0, nlIdx));
          lineBuf = lineBuf.slice(nlIdx + 1);
          nlIdx = lineBuf.indexOf("\n");
        }
      }
      const tail = decoder.decode();
      if (tail) {
        lineBuf += tail;
        if (rawFallback.length < MAX_PROBE_BODY_CHARS) {
          rawFallback += tail.slice(0, MAX_PROBE_BODY_CHARS - rawFallback.length);
        }
      }
      if (lineBuf.trim()) {
        processLine(lineBuf);
      }
    } finally {
      if (!streamFinished) {
        await reader.cancel().catch(() => undefined);
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release error
      }
    }

    const elapsedMs = Math.max(0, Date.now() - started);

    if (!sawSseData) {
      let fallbackModel: string | null = null;
      let parsedJson = false;
      try {
        const json = JSON.parse(rawFallback.trim()) as Record<string, unknown>;
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsedJson = true;
          fallbackModel = extractReturnedModel(json);
        }
      } catch {
        parsedJson = false;
      }
      return {
        status: "warn",
        elapsedMs,
        httpStatus: res.status,
        ttftMs: parsedJson ? elapsedMs : null,
        tps: null,
        returnedModel: fallbackModel,
        detail: parsedJson
          ? `上游返回非 SSE JSON（未开启流式传输），已降级读取（总耗时 ${elapsedMs}ms）`
          : "上游返回 200 但未解析到 SSE 流式数据块",
      };
    }

    if (ttftMs === null) {
      return {
        status: "warn",
        elapsedMs,
        httpStatus: res.status,
        ttftMs: null,
        tps: null,
        returnedModel,
        detail: "流式 SSE 返回 HTTP 200，但未收到有效文本增量 chunk",
      };
    }

    const estTokens =
      usageOutputTokens && usageOutputTokens > 0
        ? usageOutputTokens
        : Math.max(textChunkCount, Math.ceil(fullText.trim().length / 3.5));
    const streamSpanMs = elapsedMs - ttftMs;
    const denomMs = streamSpanMs >= 20 ? streamSpanMs : Math.max(elapsedMs, 50);
    const tps = Number((estTokens / (denomMs / 1000)).toFixed(1));

    return {
      status: "pass",
      elapsedMs,
      httpStatus: res.status,
      ttftMs,
      tps,
      returnedModel,
      detail: `流式首字 ${ttftMs}ms · 估算吞吐 ${tps} tok/s（收到 ${textChunkCount} 个增量块）`,
    };
  } catch (err) {
    return {
      status: "fail",
      elapsedMs: Date.now() - started,
      httpStatus: 0,
      ttftMs: null,
      tps: null,
      returnedModel: null,
      detail: `流式探测异常：${formatFetchError(err, apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runToolCheck(
  cleanBase: string,
  apiKey: string,
  model: string,
  protocol: "openai" | "anthropic",
): Promise<DeepVerifyCheckItem> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEP_CHECK_TIMEOUT_MS);

  try {
    const { endpoint, headers } = buildUpstreamTarget(cleanBase, apiKey, protocol, false);
    const payload =
      protocol === "anthropic"
        ? {
            model,
            max_tokens: 128,
            tools: [
              {
                name: "get_weather",
                description: "Get the current weather for a city.",
                input_schema: {
                  type: "object",
                  properties: {
                    city: { type: "string", description: "City name" },
                  },
                  required: ["city"],
                },
              },
            ],
            tool_choice: { type: "auto" },
            messages: [{ role: "user", content: "请调用 get_weather 查询 Beijing 的天气" }],
          }
        : {
            model,
            messages: [{ role: "user", content: "请调用 get_weather 查询 Beijing 的天气" }],
            tools: [
              {
                type: "function",
                function: {
                  name: "get_weather",
                  description: "Get the current weather for a city.",
                  parameters: {
                    type: "object",
                    properties: {
                      city: { type: "string", description: "City name" },
                    },
                    required: ["city"],
                  },
                },
              },
            ],
            tool_choice: "auto",
            max_tokens: 128,
            stream: false,
          };

    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - started;
    const bodyText = (await res.text().catch(() => "")).slice(0, MAX_PROBE_BODY_CHARS);

    if (!res.ok) {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: false,
        toolName: null,
        returnedModel: null,
        detail: `工具探测失败：${formatUpstreamError(res.status, bodyText, apiKey)}`,
      };
    }

    let json: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid json");
      }
      json = parsed as Record<string, unknown>;
    } catch {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: false,
        toolName: null,
        returnedModel: null,
        detail: "工具探测返回非 JSON 响应体",
      };
    }

    const returnedModel = extractReturnedModel(json);

    if (protocol === "anthropic") {
      const blocks = Array.isArray(json.content) ? json.content : [];
      const toolUse = blocks.find(
        (b) => b && typeof b === "object" && (b as Record<string, unknown>).type === "tool_use",
      ) as Record<string, unknown> | undefined;

      if (toolUse) {
        const toolName = typeof toolUse.name === "string" && toolUse.name.trim() ? toolUse.name.trim() : "get_weather";
        return {
          status: "pass",
          elapsedMs,
          httpStatus: res.status,
          toolCalled: true,
          toolName,
          returnedModel,
          detail: `真实触发 tool_use（${toolName}），Tool Calling 透传正常`,
        };
      }

      const stopReason = typeof json.stop_reason === "string" ? json.stop_reason : "";
      const text = extractTextContent(json, "anthropic").trim();
      if (!text) {
        return {
          status: "fail",
          elapsedMs,
          httpStatus: res.status,
          toolCalled: false,
          toolName: null,
          returnedModel,
          detail: `上游可能静默吞掉工具调用（HTTP 200，stop_reason=${stopReason || "stop"} 且回复为空）`,
        };
      }
      return {
        status: "warn",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: false,
        toolName: null,
        returnedModel,
        detail: `上游可能静默吞掉工具调用（stop_reason=${stopReason || "end_turn"}，未返回 tool_use 仅返回文本）`,
      };
    }

    const choices = Array.isArray(json.choices) ? json.choices : [];
    const choice = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
    const message =
      choice?.message && typeof choice.message === "object" ? (choice.message as Record<string, unknown>) : null;
    const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const firstCall =
      toolCalls[0] && typeof toolCalls[0] === "object" ? (toolCalls[0] as Record<string, unknown>) : null;
    const fnObj =
      firstCall?.function && typeof firstCall.function === "object"
        ? (firstCall.function as Record<string, unknown>)
        : null;
    const legacyFn =
      message?.function_call && typeof message.function_call === "object"
        ? (message.function_call as Record<string, unknown>)
        : null;

    if (firstCall || legacyFn) {
      const rawName = fnObj?.name ?? legacyFn?.name;
      const toolName = typeof rawName === "string" && rawName.trim() ? rawName.trim() : "get_weather";
      return {
        status: "pass",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: true,
        toolName,
        returnedModel,
        detail: `真实触发 tool_calls（${toolName}），Tool Calling 透传正常`,
      };
    }

    const finishReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : "";
    const text = extractTextContent(json, "openai").trim();
    if (finishReason === "stop" && !text) {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: false,
        toolName: null,
        returnedModel,
        detail: "上游可能静默吞掉工具调用（HTTP 200，finish_reason=stop 且回复为空无 tool_calls）",
      };
    }
    if (finishReason === "stop") {
      return {
        status: "warn",
        elapsedMs,
        httpStatus: res.status,
        toolCalled: false,
        toolName: null,
        returnedModel,
        detail: "上游可能静默吞掉工具调用（HTTP 200，finish_reason=stop 仅返回纯文本而未触发 tool_calls）",
      };
    }
    return {
      status: "fail",
      elapsedMs,
      httpStatus: res.status,
      toolCalled: false,
      toolName: null,
      returnedModel,
      detail: `未检测到 tool_calls 返回（finish_reason=${finishReason || "unknown"}），上游可能不支持或吞掉工具调用`,
    };
  } catch (err) {
    return {
      status: "fail",
      elapsedMs: Date.now() - started,
      httpStatus: 0,
      toolCalled: false,
      toolName: null,
      returnedModel: null,
      detail: `工具探测异常：${formatFetchError(err, apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runCacheCheck(
  cleanBase: string,
  apiKey: string,
  model: string,
  protocol: "openai" | "anthropic",
): Promise<DeepVerifyCheckItem> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEP_CHECK_TIMEOUT_MS);

  const sendTurn = async (turn: 1 | 2) => {
    const { endpoint, headers } = buildUpstreamTarget(cleanBase, apiKey, protocol, false);
    const userPrompt = `Acknowledge policy check #${turn} with OK.`;
    const payload =
      protocol === "anthropic"
        ? {
            model,
            max_tokens: 12,
            system: [
              {
                type: "text",
                text: CACHE_PROBE_SYSTEM_PROMPT,
                cache_control: { type: "ephemeral" },
              },
            ],
            messages: [{ role: "user", content: userPrompt }],
          }
        : {
            model,
            messages: [
              { role: "system", content: CACHE_PROBE_SYSTEM_PROMPT },
              { role: "user", content: userPrompt },
            ],
            max_tokens: 12,
            stream: false,
          };

    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = (await res.text().catch(() => "")).slice(0, MAX_PROBE_BODY_CHARS);
    return { res, text };
  };

  try {
    const first = await sendTurn(1);
    if (!first.res.ok) {
      return {
        status: "fail",
        elapsedMs: Date.now() - started,
        httpStatus: first.res.status,
        cacheReadTokens: null,
        cacheCreationTokens: null,
        promptTokens: null,
        returnedModel: null,
        detail: `缓存预热（第 1 次请求）失败：${formatUpstreamError(first.res.status, first.text, apiKey)}`,
      };
    }

    let firstJson: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(first.text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        firstJson = parsed as Record<string, unknown>;
      }
    } catch {
      // Keep empty object if first response wasn't parseable
    }
    const firstUsage = extractCacheUsage(firstJson, protocol);

    const second = await sendTurn(2);
    const elapsedMs = Date.now() - started;
    if (!second.res.ok) {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: second.res.status,
        cacheReadTokens: null,
        cacheCreationTokens: firstUsage.cacheCreationTokens,
        promptTokens: firstUsage.promptTokens,
        returnedModel: extractReturnedModel(firstJson),
        detail: `缓存复测（第 2 次请求）失败：${formatUpstreamError(second.res.status, second.text, apiKey)}`,
      };
    }

    let secondJson: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(second.text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        secondJson = parsed as Record<string, unknown>;
      }
    } catch {
      return {
        status: "warn",
        elapsedMs,
        httpStatus: second.res.status,
        cacheReadTokens: null,
        cacheCreationTokens: firstUsage.cacheCreationTokens,
        promptTokens: firstUsage.promptTokens,
        returnedModel: extractReturnedModel(firstJson),
        detail: "第 2 次调用返回非 JSON 响应，未观测到缓存读取字段",
      };
    }

    const secondUsage = extractCacheUsage(secondJson, protocol);
    const returnedModel = extractReturnedModel(secondJson) ?? extractReturnedModel(firstJson);
    const cacheReadTokens = secondUsage.cacheReadTokens;
    const cacheCreationTokens = secondUsage.cacheCreationTokens ?? firstUsage.cacheCreationTokens;
    const promptTokens = secondUsage.promptTokens ?? firstUsage.promptTokens;

    if (cacheReadTokens !== null && cacheReadTokens > 0) {
      const hitPct =
        promptTokens && promptTokens > 0 ? Math.min(100, Math.round((cacheReadTokens / promptTokens) * 100)) : null;
      return {
        status: "pass",
        elapsedMs,
        httpStatus: second.res.status,
        returnedModel,
        cacheReadTokens,
        cacheCreationTokens,
        promptTokens,
        detail: `第 2 次调用真实命中缓存：读取 ${cacheReadTokens} tokens${hitPct !== null ? `（命中率约 ${hitPct}%）` : ""}`,
      };
    }

    return {
      status: "warn",
      elapsedMs,
      httpStatus: second.res.status,
      returnedModel,
      cacheReadTokens,
      cacheCreationTokens,
      promptTokens,
      detail:
        cacheReadTokens === 0
          ? "第 2 次调用未观测到缓存读取字段或未命中（cache_read = 0，上游可能未开启缓存或需要更长前缀）"
          : "第 2 次调用未观测到缓存读取字段或未命中（上游未透传缓存 usage 字段）",
    };
  } catch (err) {
    return {
      status: "fail",
      elapsedMs: Date.now() - started,
      httpStatus: 0,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      promptTokens: null,
      returnedModel: null,
      detail: `缓存探测异常：${formatFetchError(err, apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runIqCheck(
  cleanBase: string,
  apiKey: string,
  model: string,
  protocol: "openai" | "anthropic",
): Promise<DeepVerifyCheckItem> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEP_CHECK_TIMEOUT_MS);

  const prompt =
    'Calculate 37 * 24 + 19. Return ONLY a valid JSON object with a single integer key "ans" and no markdown fences or extra text, like {"ans":123}.';

  try {
    const { endpoint, headers } = buildUpstreamTarget(cleanBase, apiKey, protocol, false);
    const payload =
      protocol === "anthropic"
        ? {
            model,
            max_tokens: 64,
            messages: [{ role: "user", content: prompt }],
          }
        : {
            model,
            messages: [{ role: "user", content: prompt }],
            max_tokens: 64,
            stream: false,
          };

    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - started;
    const bodyText = (await res.text().catch(() => "")).slice(0, MAX_PROBE_BODY_CHARS);

    if (!res.ok) {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: res.status,
        returnedModel: null,
        detail: `防降智探测失败：${formatUpstreamError(res.status, bodyText, apiKey)}`,
      };
    }

    let json: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid json");
      }
      json = parsed as Record<string, unknown>;
    } catch {
      return {
        status: "fail",
        elapsedMs,
        httpStatus: res.status,
        returnedModel: null,
        detail: "防降智探测返回非 JSON 响应体",
      };
    }

    const returnedModel = extractReturnedModel(json);
    const rawContent = extractTextContent(json, protocol).trim();
    const preview = redactSecret(rawContent, apiKey).slice(0, 80) || "(空回复)";

    // 1. Strict JSON check
    try {
      const parsedAns: unknown = JSON.parse(rawContent);
      if (parsedAns && typeof parsedAns === "object" && !Array.isArray(parsedAns)) {
        const obj = parsedAns as Record<string, unknown>;
        const keys = Object.keys(obj);
        if (obj.ans === 907 && keys.length === 1) {
          return {
            status: "pass",
            elapsedMs,
            httpStatus: res.status,
            returnedModel,
            detail: '精确返回 {"ans":907}，算术与严格 JSON 指令遵循正常',
          };
        }
        if (obj.ans === 907) {
          return {
            status: "warn",
            elapsedMs,
            httpStatus: res.status,
            returnedModel,
            detail: `算术结果 907 正确，但包含多余字段：${preview}`,
          };
        }
        return {
          status: "fail",
          elapsedMs,
          httpStatus: res.status,
          returnedModel,
          detail: `算术校验失败：期望 {"ans":907}，实际返回 ${preview}`,
        };
      }
    } catch {
      // Fall through to lenient extraction to distinguish formatting slip vs wrong answer
    }

    // 2. Lenient check for markdown-wrapped or lightly prefixed JSON
    const fenceMatch = rawContent.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const candidate = fenceMatch?.[1]?.trim() || rawContent.match(/\{[\s\S]*?\}/)?.[0] || "";
    if (candidate) {
      try {
        const loose: unknown = JSON.parse(candidate);
        if (loose && typeof loose === "object" && !Array.isArray(loose) && (loose as Record<string, unknown>).ans === 907) {
          return {
            status: "warn",
            elapsedMs,
            httpStatus: res.status,
            returnedModel,
            detail: `算术结果 907 正确，但未严格遵守纯 JSON 输出约束：${preview}`,
          };
        }
      } catch {
        // Ignore parse failure
      }
    }

    return {
      status: "fail",
      elapsedMs,
      httpStatus: res.status,
      returnedModel,
      detail: `指令遵循或算术校验未通过：期望 {"ans":907}，实际返回 ${preview}`,
    };
  } catch (err) {
    return {
      status: "fail",
      elapsedMs: Date.now() - started,
      httpStatus: 0,
      returnedModel: null,
      detail: `防降智探测异常：${formatFetchError(err, apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stateless Zero-Log Deep 4-Check Key Verifier (TTFT / Tool Calling / Prompt Cache / IQ):
 * - Strictly SSRF-guards private/loopback hosts and rejects redirects
 * - Never persists, caches, or logs the user's API key
 * - Runs independent checks with per-check 15s timeout budget
 */
export async function handleDeepVerifyPost(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  const raw = await c.req.json().catch(() => null);
  const parsed = DeepVerifyRequestSchema.safeParse(normalizeDeepVerifyBody(raw));
  if (!parsed.success) {
    return c.json(
      { ok: false, error: "参数不合法，请检查接口地址、API Key 与检测项格式", issues: parsed.error.issues },
      400,
    );
  }

  const { baseUrl, apiKey, model } = parsed.data;
  const protocol = resolveDeepProtocol(parsed.data.protocol, model);

  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return c.json({ ok: false, error: "接口地址不是合法 URL" }, 400);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return c.json({ ok: false, error: "仅支持 HTTP/HTTPS 地址" }, 400);
  }
  if (isPrivateHost(u.hostname)) {
    return c.json({ ok: false, error: "安全策略拦截：禁止探测内网或本机地址" }, 403);
  }

  const cleanBase = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const requestedSet = new Set<DeepVerifyCheckId>(parsed.data.checks ?? DEEP_CHECK_ORDER);
  const selectedChecks = DEEP_CHECK_ORDER.filter((id) => requestedSet.has(id));

  const runners: Record<DeepVerifyCheckId, () => Promise<DeepVerifyCheckItem>> = {
    ttft: () => runTtftCheck(cleanBase, apiKey, model, protocol),
    tool: () => runToolCheck(cleanBase, apiKey, model, protocol),
    cache: () => runCacheCheck(cleanBase, apiKey, model, protocol),
    iq: () => runIqCheck(cleanBase, apiKey, model, protocol),
  };

  const settled = await Promise.all(
    selectedChecks.map(async (id) => [id, await runners[id]()] as const),
  );

  const checks: Partial<Record<DeepVerifyCheckId, DeepVerifyCheckItem>> = {};
  let passed = 0;
  let warned = 0;
  let failed = 0;
  for (const [id, item] of settled) {
    checks[id] = item;
    if (item.status === "pass") passed += 1;
    else if (item.status === "warn") warned += 1;
    else if (item.status === "fail") failed += 1;
  }

  const total = selectedChecks.length;
  const verdict: DeepVerifyResponse["summary"]["verdict"] =
    failed === 0 && warned === 0 && passed > 0
      ? "excellent"
      : passed === 0 && failed > 0
        ? "failed"
        : "partial";

  const response: DeepVerifyResponse = {
    ok: verdict !== "failed",
    checkedAt: new Date().toISOString(),
    model,
    protocol,
    summary: {
      passed,
      warned,
      failed,
      total,
      verdict,
    },
    checks,
  };

  return c.json(response, 200);
}

verifyRoutes.post("/verify/deep-check", handleDeepVerifyPost);

verifyRoutes.get("/badge/:slug", async (c) => {
  const rawSlug = decodeURIComponent(c.req.param("slug")).replace(/\.svg$/i, "").toLowerCase();
  const row = await c.env.DB.prepare(
    "SELECT name, grade, score, uptime_30d, status FROM stations WHERE domain = ? LIMIT 1",
  )
    .bind(rawSlug)
    .first<{ name: string; grade: string; score: number; uptime_30d: number | null; status: string }>();

  const label = row ? row.name.slice(0, 18) : rawSlug.slice(0, 18);
  const val = row
    ? `${row.grade} ${row.score.toFixed(0)}分 · 在线 ${row.uptime_30d != null ? Math.round(row.uptime_30d) + "%" : "—"}`
    : "未收录";
  const color = !row ? "#64748b" : row.score >= 70 ? "#10b981" : row.score >= 55 ? "#f59e0b" : "#ef4444";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="230" height="22" role="img" aria-label="${escXml(label)}: ${escXml(val)}">
  <rect width="230" height="22" rx="4" fill="#1e293b"/>
  <rect x="108" width="122" height="22" rx="4" fill="${color}"/>
  <text x="54" y="15" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11" text-anchor="middle">${escXml(label)}</text>
  <text x="169" y="15" fill="#ffffff" font-family="system-ui,sans-serif" font-size="11" font-weight="700" text-anchor="middle">${escXml(val)}</text>
</svg>`;
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=900",
    },
  });
});

// ============================================================================
// Verify v2 Phase 1 Endpoints (Tiers, Suite Engine, Signed Commons & Reports)
// ============================================================================

const TIER_NOTICE_PHASE1 =
  "L0–L1 基础验证永久免费；L2–L3 支持自带 Key 现场验真与签章存证；预付算力包及自动巡检扣费于 Phase 2 接入。";

function redactCredentials(text: string, apiKey: string, sessionCredential?: string): string {
  let clean = redactSecret(text, apiKey);
  if (sessionCredential && sessionCredential.length >= 4) {
    clean = clean.split(sessionCredential).join("[REDACTED]");
    const encoded = encodeURIComponent(sessionCredential);
    if (encoded !== sessionCredential) {
      clean = clean.split(encoded).join("[REDACTED]");
    }
  }
  return clean;
}

function toSuiteErrorStatus(status: number): 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503 | 504 {
  switch (status) {
    case 400:
    case 401:
    case 403:
    case 404:
    case 409:
    case 422:
    case 429:
    case 502:
    case 503:
    case 504:
      return status;
    default:
      return 500;
  }
}

function normalizeVerifySuiteBody(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawBase = obj.baseUrl ?? obj.base_url;
  const rawKey = obj.apiKey ?? obj.api_key;
  const rawModel = obj.model;
  const rawBalance = obj.balanceProbeUrl ?? obj.balance_probe_url;
  const rawSession = obj.sessionCredential ?? obj.session_credential;
  const rawGroup = obj.canonicalGroup ?? obj.canonical_group;
  const rawStation = obj.stationDomain ?? obj.station_domain;
  return {
    baseUrl: typeof rawBase === "string" ? rawBase.trim() : rawBase,
    apiKey: typeof rawKey === "string" ? rawKey.trim() : rawKey,
    model: typeof rawModel === "string" ? rawModel.trim() : rawModel,
    protocol: obj.protocol,
    tier: typeof obj.tier === "string" ? obj.tier.trim().toLowerCase() : obj.tier,
    seed: obj.seed,
    contextTokens: obj.contextTokens ?? obj.context_tokens,
    declaredFxCny: obj.declaredFxCny ?? obj.declared_fx_cny,
    balanceProbeUrl: typeof rawBalance === "string" && rawBalance.trim() ? rawBalance.trim() : undefined,
    sessionCredential: typeof rawSession === "string" && rawSession.trim() ? rawSession.trim() : undefined,
    canonicalGroup: typeof rawGroup === "string" && rawGroup.trim() ? rawGroup.trim() : undefined,
    stationDomain: typeof rawStation === "string" && rawStation.trim() ? rawStation.trim() : undefined,
    publishToCommons: obj.publishToCommons ?? obj.publish_to_commons,
  };
}

function extractReportCandidate(raw: unknown): VerifyReportV2 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.report && typeof obj.report === "object" && !Array.isArray(obj.report)
      ? (obj.report as Record<string, unknown>)
      : obj;
  if (
    typeof candidate.reportId !== "string" ||
    !candidate.reportId.trim() ||
    typeof candidate.stationDomain !== "string" ||
    !candidate.stationDomain.trim() ||
    typeof candidate.model !== "string" ||
    !candidate.model.trim() ||
    !candidate.signature ||
    typeof candidate.signature !== "object" ||
    Array.isArray(candidate.signature)
  ) {
    return null;
  }
  return candidate as unknown as VerifyReportV2;
}

verifyRoutes.get("/verify/tiers", (c) => {
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    ok: true,
    phase: "phase1",
    tiers: VERIFY_TIER_SPECS,
    packages: VERIFY_PACKAGE_SPECS,
    notice: TIER_NOTICE_PHASE1,
  });
});

verifyRoutes.post("/verify/suite", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = await c.req.json().catch(() => null);
  const normalized = normalizeVerifySuiteBody(raw);
  if (!normalized) {
    return c.json({ ok: false, error: "请求体须为合法 JSON 对象" }, 400);
  }

  if (normalized.tier === "l4") {
    return c.json(
      {
        ok: false,
        error: "tier_l4_phase2_only",
        message: "L4 企业级并发压测与 Reference Oracle 对照将在 Phase 2 异步 Runner 队列上线，当前 Edge 同步接口仅支持 L0–L3。",
      },
      400,
    );
  }

  const parsed = VerifySuiteRequestSchema.safeParse(normalized);
  if (!parsed.success) {
    const hasContextIssue = parsed.error.issues.some((issue) => issue.path.includes("contextTokens"));
    return c.json(
      {
        ok: false,
        error: hasContextIssue
          ? "参数不合法：Edge 同步 L3 上下文窗口范围为 4,000–16,000 tokens"
          : "参数不合法，请检查接口地址、API Key 与验真层级参数",
        issues: parsed.error.issues,
      },
      400,
    );
  }

  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(parsed.data.baseUrl);
  } catch {
    return c.json({ ok: false, error: "接口地址不是合法 URL" }, 400);
  }
  if (parsedBaseUrl.protocol !== "https:" && parsedBaseUrl.protocol !== "http:") {
    return c.json({ ok: false, error: "仅支持 HTTP/HTTPS 地址" }, 400);
  }
  if (isPrivateHost(parsedBaseUrl.hostname)) {
    return c.json({ ok: false, error: "安全策略拦截：禁止探测内网或本机地址" }, 403);
  }

  if (parsed.data.balanceProbeUrl) {
    let parsedProbeUrl: URL;
    try {
      parsedProbeUrl = new URL(parsed.data.balanceProbeUrl);
    } catch {
      return c.json({ ok: false, error: "余额探针地址不是合法 URL" }, 400);
    }
    if (parsedProbeUrl.protocol !== "https:" && parsedProbeUrl.protocol !== "http:") {
      return c.json({ ok: false, error: "余额探针仅支持 HTTP/HTTPS 地址" }, 400);
    }
    if (isPrivateHost(parsedProbeUrl.hostname)) {
      return c.json({ ok: false, error: "安全策略拦截：禁止探测内网或本机余额地址" }, 403);
    }
  }

  let report: VerifyReportV2;
  try {
    report = await runVerifySuite({ request: parsed.data, env: c.env });
  } catch (err) {
    if (err instanceof VerifyEngineError) {
      const safeMsg = redactCredentials(err.message, parsed.data.apiKey, parsed.data.sessionCredential);
      return c.json({ ok: false, error: safeMsg || "验真执行失败" }, toSuiteErrorStatus(err.status));
    }
    const rawMsg = err instanceof Error ? err.message : "验真引擎内部异常";
    const safeMsg = redactCredentials(rawMsg, parsed.data.apiKey, parsed.data.sessionCredential);
    return c.json({ ok: false, error: safeMsg || "验真引擎内部异常" }, 500);
  }

  const commonsLookup = await lookupFreshCommonsReport(c.env, {
    stationDomain: report.stationDomain,
    model: report.canonicalModel || report.model,
    canonicalGroup: report.canonicalGroup,
    protocol: report.protocol,
  });

  let commonsPublished = false;
  if (parsed.data.publishToCommons && report.finalVerdict !== "FAIL") {
    const ipHash = await hashClientIp(c, c.env).catch(() => null);
    const pub = await publishReportToPool(c.env, report, { ipHash });
    if (pub.ok && pub.published) {
      commonsPublished = true;
    } else {
      await saveVerifyReport(c.env, report, { isPublicPool: false });
    }
  } else {
    await saveVerifyReport(c.env, report, { isPublicPool: false });
  }

  const response: VerifySuiteResponse = {
    ok: true,
    report,
    commonsPublished,
    commonsMatchedCount: commonsLookup.matchedCount,
    existingCommonsEntry: commonsLookup.entry,
  };
  return c.json(response, 200);
});

verifyRoutes.get("/verify/commons", async (c) => {
  const stationDomain = c.req.query("stationDomain") ?? c.req.query("domain");
  const model = c.req.query("model");
  const canonicalGroup = c.req.query("canonicalGroup") ?? c.req.query("group");
  const protocol = c.req.query("protocol");
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;

  const entries = await listCommonsReports(c.env, {
    stationDomain,
    model,
    canonicalGroup,
    protocol,
    limit,
  });

  c.header("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
  return c.json({
    ok: true,
    count: entries.length,
    entries,
    riskBoundaryNote: COMMONS_RISK_BOUNDARY_NOTE,
  });
});

verifyRoutes.post("/verify/commons/publish", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = await c.req.json().catch(() => null);
  const report = extractReportCandidate(raw);
  if (!report) {
    return c.json({ ok: false, published: false, error: "invalid_report", message: "报告结构无效，请提交完整 VerifyReportV2 JSON" }, 400);
  }

  const ipHash = await hashClientIp(c, c.env).catch(() => null);
  const pub = await publishReportToPool(c.env, report, { ipHash });
  if (!pub.ok) {
    return c.json(
      {
        ok: false,
        published: false,
        error: pub.code,
        message: pub.error || "入池发布失败",
        poolKey: pub.poolKey || undefined,
      },
      pub.status,
    );
  }

  return c.json(
    {
      ok: true,
      published: pub.published,
      poolKey: pub.poolKey,
      entry: pub.entry,
    },
    200,
  );
});

verifyRoutes.post("/verify/report/verify-signature", async (c) => {
  c.header("Cache-Control", "no-store");
  const raw = await c.req.json().catch(() => null);
  const report = extractReportCandidate(raw);
  if (!report) {
    return c.json({ ok: false, error: "invalid_report", message: "报告结构无效，请提交完整 VerifyReportV2 JSON" }, 400);
  }

  const sigCheck = await verifyReportSignature(report, c.env);
  return c.json({
    ok: true,
    reportId: report.reportId,
    verified: sigCheck.verified,
    reason: sigCheck.reason,
    alg: report.signature?.alg ?? "none",
    sigPrefix: report.signature?.sigPrefix ?? "",
  });
});

verifyRoutes.get("/verify/report/:reportId", async (c) => {
  const reportId = c.req.param("reportId");
  const report = await getVerifyReportById(c.env, reportId);
  if (!report) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "report_not_found", message: "未找到对应报告（可能已过期或尚未落库）" }, 404);
  }
  const sigCheck = await verifyReportSignature(report, c.env);
  c.header("Cache-Control", "private, max-age=60");
  return c.json({
    ok: true,
    report,
    signatureCheck: sigCheck,
  });
});

verifyRoutes.get("/verify/report/:reportId/verify", async (c) => {
  c.header("Cache-Control", "no-store");
  const reportId = c.req.param("reportId");
  const report = await getVerifyReportById(c.env, reportId);
  if (!report) {
    return c.json({ ok: false, error: "report_not_found", message: "未找到对应报告（可能已过期或尚未落库）" }, 404);
  }
  const sigCheck = await verifyReportSignature(report, c.env);
  return c.json({
    ok: true,
    reportId: report.reportId,
    verified: sigCheck.verified,
    reason: sigCheck.reason,
    alg: report.signature?.alg ?? "none",
    sigPrefix: report.signature?.sigPrefix ?? "",
  });
});
