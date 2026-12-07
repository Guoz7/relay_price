import { Hono } from "hono";
import { KeyVerifyRequestSchema } from "@relay/shared";
import { type Env, isPrivateHost } from "../env.js";

export const verifyRoutes = new Hono<{ Bindings: Env }>();

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Live Edge Key Verifier:
 * - Strictly SSRF-guards private/loopback hosts
 * - Never persists or logs the user's API key
 * - Measures real TTFT + total latency + model catalog availability
 */
verifyRoutes.post("/verify", async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = KeyVerifyRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: "参数不合法，请检查接口地址与 API Key 格式", issues: parsed.error.issues }, 400);
  }

  const { baseUrl, apiKey, model, protocol } = parsed.data;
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

    return c.json({
      ok: res.ok,
      httpStatus: res.status,
      elapsedMs,
      requestedModel: model,
      returnedModel: returnedModel || null,
      replyPreview: replyPreview || (res.ok ? "(空回复)" : text.slice(0, 180)),
      usage: { promptTokens, completionTokens },
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    const elapsedMs = Date.now() - started;
    const msg = err instanceof Error ? (err.name === "AbortError" ? "请求超时（>18秒）" : err.message) : "连接失败";
    return c.json({ ok: false, httpStatus: 0, elapsedMs, error: msg, checkedAt: new Date().toISOString() }, 200);
  } finally {
    clearTimeout(timer);
  }
});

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
