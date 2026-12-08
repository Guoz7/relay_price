import { type Context, Hono } from "hono";
import { KeyVerifyRequestSchema, RADAR_TICKET_RE } from "@relay/shared";
import { type Env, isPrivateHost } from "../env.js";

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
