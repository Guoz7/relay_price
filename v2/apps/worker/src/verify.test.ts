import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeCanonicalModel,
  type VerifyCommonsEntry,
  type VerifyReportV2,
  type VerifySuiteResponse,
} from "@relay/shared";
import type { Env } from "./env.js";
import app from "./index.js";
import {
  resolveSigningSecret,
  signVerifyReport,
  verifyReportSignature,
} from "./lib/report-signer.js";
import {
  deriveSeed,
  genCache,
  genFingerprint,
  genIqConstraints,
  genIqLogic,
  genIqTrace,
  genThinking,
  genTool,
} from "./lib/verify-engine.js";
import {
  COMMONS_RISK_BOUNDARY_NOTE,
  buildPoolKey,
  getVerifyReportById,
  invalidateStationPoolEntries,
  listCommonsReports,
  lookupFreshCommonsReport,
  publishReportToPool,
  saveVerifyReport,
} from "./lib/verify-pool.js";
import { type DeepVerifyResponse, dispatchWelfareRadarWebhook } from "./routes/verify.js";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ASSETS: { fetch: async () => new Response("ok") } as unknown as Fetcher,
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    RADAR_RECEIPT_SECRET: "whsec_v2_test_secret_12345678",
    ...overrides,
  };
}

describe("v2 key verifier & welfare radar webhook", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks private/loopback SSRF targets across /api/v1/verify and /api/verify", async () => {
    const env = makeEnv();
    for (const path of ["/api/v1/verify", "/api/verify"]) {
      const payload =
        path === "/api/verify"
          ? { base_url: "https://127.0.0.1", api_key: "sk-test-123456", model: "glm-5.3", protocol: "auto" }
          : { baseUrl: "https://127.0.0.1", apiKey: "sk-test-123456", model: "glm-5.3", protocol: "openai" };
      const res = await app.request(
        `https://agentied.work${path}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        env,
      );
      expect(res.status).toBe(403);
    }
  });

  it("signs HMAC-SHA256 radar-verified webhook with host + base_url on free.agentied.top success", async () => {
    const captured: Array<{ url: string; init: RequestInit }> = [];
    const secret = "whsec_v2_test_secret_987654";
    const hookUrl = "https://webhook.test.local/api/welfare/webhooks/radar-verified";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://free.agentied.top/v1/chat/completions") {
        return new Response(
          JSON.stringify({
            model: "glm-5.3",
            choices: [{ message: { content: "OK" } }],
            usage: { prompt_tokens: 10, completion_tokens: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === hookUrl) {
        captured.push({ url, init: init ?? {} });
        return new Response(JSON.stringify({ success: true, data: { new_group: "福利高阶" } }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const env = makeEnv({
      RADAR_WEBHOOK_SECRET: secret,
      FREE_RADAR_WEBHOOK_URL: hookUrl,
    });
    const res = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://free.agentied.top",
          apiKey: "sk-live-secret-should-not-leak",
          model: "glm-5.3",
          protocol: "openai",
          radarTicket: "v1.42.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef",
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      welfare_webhook?: { sent: boolean; delivered: boolean; already_unlocked: boolean; http_status: number };
    };
    expect(body.ok).toBe(true);
    expect(body.welfare_webhook).toEqual({
      sent: true,
      delivered: true,
      already_unlocked: false,
      http_status: 200,
    });
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(JSON.stringify(body)).not.toContain("sk-live-secret-should-not-leak");

    expect(captured).toHaveLength(1);
    const hdrs = captured[0]!.init.headers as Record<string, string>;
    const rawHookBody = String(captured[0]!.init.body);
    const parsedHook = JSON.parse(rawHookBody) as Record<string, unknown>;
    expect(parsedHook.host).toBe("free.agentied.top");
    expect(parsedHook.base_url).toBe("https://free.agentied.top");
    expect(parsedHook.ticket).toBe("v1.42.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef");
    expect(parsedHook.passed).toBe(true);
    expect(captured[0]!.init.redirect).toBe("manual");

    const expectedSig = "sha256=" + createHmac("sha256", secret).update(rawHookBody, "utf8").digest("hex");
    expect(hdrs["X-Welfare-Signature"]).toBe(expectedSig);
    expect(hdrs["X-Welfare-Timestamp"]).toBe(String(parsedHook.ts));
  });

  it("handles disallowed hosts, redirects, 409 already-claimed, and upstream failures safely", async () => {
    const env = makeEnv({ FREE_RADAR_WEBHOOK_URL: "https://webhook.test.local/hook" });

    // Non-welfare host never dispatches webhook
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const nonWelfare = await dispatchWelfareRadarWebhook(env, "v1.1.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef", "https://example.com", {
      model: "glm-5.3",
      protocol: "openai",
      passed: true,
    });
    expect(nonWelfare).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 409 already claimed maps to delivered + already_unlocked
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "该账号已完成雷达验真解锁" }), { status: 409 }),
    );
    const claimed = await dispatchWelfareRadarWebhook(env, "v1.1.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef", "https://fast.agentied.top", {
      model: "glm-5.3",
      protocol: "openai",
      passed: true,
    });
    expect(claimed).toEqual({ sent: true, delivered: true, already_unlocked: true, http_status: 409 });

    // Redirect rejected
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://evil.test" } }));
    const redir = await dispatchWelfareRadarWebhook(env, "v1.1.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef", "https://free.agentied.top", {
      model: "glm-5.3",
      protocol: "openai",
      passed: true,
    });
    expect(redir).toEqual({ sent: true, delivered: false, already_unlocked: false, http_status: 302 });
  });
});

function makeSseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(enc.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("POST /api/v1/verify/deep-check", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks private/loopback SSRF targets with 403 and never invokes fetch", async () => {
    const env = makeEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    for (const baseUrl of ["https://127.0.0.1", "http://localhost:8080", "https://10.0.0.5", "http://192.168.1.20"]) {
      const res = await app.request(
        "https://agentied.work/api/v1/verify/deep-check",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl,
            apiKey: "sk-deep-secret-ssrf-test",
            model: "gpt-5.4",
            protocol: "openai",
          }),
        },
        env,
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toContain("内网或本机");
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("passes all 4 checks on healthy OpenAI streaming SSE + tool_calls + cached_tokens + strict JSON iq", async () => {
    const env = makeEnv();
    const secretKey = "sk-openai-live-secret-999999";
    let cacheCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe("https://relay.example.com/v1/chat/completions");
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${secretKey}`);

      const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const messages = (reqBody.messages ?? []) as Array<{ role: string; content: string }>;

      if (reqBody.stream === true) {
        return makeSseResponse([
          `data: ${JSON.stringify({ model: "gpt-5.4-2026-04", choices: [{ delta: { content: "1 2 3 " } }] })}\n\n`,
          `data: ${JSON.stringify({ model: "gpt-5.4-2026-04", choices: [{ delta: { content: "4 5 6 7 8 9 10" } }] })}\n\n`,
          `data: ${JSON.stringify({ model: "gpt-5.4-2026-04", choices: [{ delta: {}, finish_reason: "stop" }], usage: { completion_tokens: 18 } })}\n\n`,
          "data: [DONE]\n\n",
        ]);
      }

      if (Array.isArray(reqBody.tools) && reqBody.tools.length > 0) {
        return new Response(
          JSON.stringify({
            model: "gpt-5.4-2026-04",
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_weather_1",
                      type: "function",
                      function: { name: "get_weather", arguments: '{"city":"Beijing"}' },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (messages[0]?.role === "system") {
        cacheCalls += 1;
        // Verify deterministic static prefix exceeds 1,200+ token scale (~4,000+ chars)
        expect(messages[0].content.length).toBeGreaterThan(4000);
        return new Response(
          JSON.stringify({
            model: "gpt-5.4-2026-04",
            choices: [{ finish_reason: "stop", message: { content: "OK" } }],
            usage: {
              prompt_tokens: 1850,
              completion_tokens: 2,
              prompt_tokens_details: {
                cached_tokens: cacheCalls >= 2 ? 1600 : 0,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // IQ check
      return new Response(
        JSON.stringify({
          model: "gpt-5.4-2026-04",
          choices: [{ finish_reason: "stop", message: { content: '{"ans":907}' } }],
          usage: { prompt_tokens: 35, completion_tokens: 6 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com/v1",
          apiKey: secretKey,
          model: "gpt-5.4",
          protocol: "openai",
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as DeepVerifyResponse;
    expect(JSON.stringify(body)).not.toContain(secretKey);

    expect(body.ok).toBe(true);
    expect(body.protocol).toBe("openai");
    expect(body.model).toBe("gpt-5.4");
    expect(body.summary).toEqual({
      passed: 4,
      warned: 0,
      failed: 0,
      total: 4,
      verdict: "excellent",
    });

    expect(body.checks.ttft?.status).toBe("pass");
    expect(body.checks.ttft?.ttftMs).toEqual(expect.any(Number));
    expect(body.checks.ttft?.tps).toBeGreaterThan(0);
    expect(body.checks.ttft?.returnedModel).toBe("gpt-5.4-2026-04");

    expect(body.checks.tool?.status).toBe("pass");
    expect(body.checks.tool?.toolCalled).toBe(true);
    expect(body.checks.tool?.toolName).toBe("get_weather");

    expect(cacheCalls).toBe(2);
    expect(body.checks.cache?.status).toBe("pass");
    expect(body.checks.cache?.cacheReadTokens).toBe(1600);
    expect(body.checks.cache?.promptTokens).toBe(1850);

    expect(body.checks.iq?.status).toBe("pass");
  });

  it("flags silent tool swallowing (finish_reason=stop empty content), cache miss as warn, and non-SSE fallback as warn", async () => {
    const env = makeEnv();
    const secretKey = "sk-shady-relay-secret-777";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const messages = (reqBody.messages ?? []) as Array<{ role: string; content: string }>;

      // Non-SSE JSON fallback on ttft
      if (reqBody.stream === true) {
        return new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash",
            choices: [{ finish_reason: "stop", message: { content: "1 2 3 4 5 6 7 8 9 10" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Shady relay silently swallows tool_calls: HTTP 200, finish_reason: "stop", empty content
      if (Array.isArray(reqBody.tools) && reqBody.tools.length > 0) {
        return new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash",
            choices: [{ finish_reason: "stop", message: { role: "assistant", content: "" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Cache miss (cached_tokens === 0)
      if (messages[0]?.role === "system") {
        return new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash",
            choices: [{ finish_reason: "stop", message: { content: "OK" } }],
            usage: {
              prompt_tokens: 1800,
              completion_tokens: 2,
              prompt_tokens_details: { cached_tokens: 0 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // IQ passes
      return new Response(
        JSON.stringify({
          model: "deepseek-v4.1-flash",
          choices: [{ finish_reason: "stop", message: { content: '{"ans":907}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://shady.example.com",
          apiKey: secretKey,
          model: "deepseek-v4.1-flash",
          protocol: "openai",
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as DeepVerifyResponse;
    expect(JSON.stringify(body)).not.toContain(secretKey);

    expect(body.checks.ttft?.status).toBe("warn");
    expect(body.checks.tool?.status).toBe("fail");
    expect(body.checks.tool?.toolCalled).toBe(false);
    expect(body.checks.tool?.detail).toContain("静默吞掉工具调用");

    expect(body.checks.cache?.status).toBe("warn");
    expect(body.checks.cache?.cacheReadTokens).toBe(0);
    expect(body.checks.cache?.detail).toContain("未观测到缓存读取字段或未命中");

    expect(body.checks.iq?.status).toBe("pass");
    expect(body.summary).toEqual({
      passed: 1,
      warned: 2,
      failed: 1,
      total: 4,
      verdict: "partial",
    });
  });

  it("passes Anthropic protocol with auto-detection, tool_use, and cache_read_input_tokens > 0", async () => {
    const env = makeEnv();
    const secretKey = "sk-ant-live-secret-555555";
    let cacheCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe("https://claude-relay.example.com/v1/messages");
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs["x-api-key"]).toBe(secretKey);
      expect(hdrs["anthropic-version"]).toBe("2023-06-01");

      const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;

      if (reqBody.stream === true) {
        return makeSseResponse([
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { model: "claude-sonnet-5-5-20260514" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "1 2 3 4 5 " } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "6 7 8 9 10" } })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 15 } })}\n\n`,
        ]);
      }

      if (Array.isArray(reqBody.tools) && reqBody.tools.length > 0) {
        expect(reqBody.tool_choice).toEqual({ type: "auto" });
        return new Response(
          JSON.stringify({
            model: "claude-sonnet-5-5-20260514",
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "toolu_01abc",
                name: "get_weather",
                input: { city: "Beijing" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (Array.isArray(reqBody.system)) {
        cacheCalls += 1;
        const sysBlock = reqBody.system[0] as { type: string; text: string; cache_control?: { type: string } };
        expect(sysBlock.cache_control).toEqual({ type: "ephemeral" });
        expect(sysBlock.text.length).toBeGreaterThan(4000);
        return new Response(
          JSON.stringify({
            model: "claude-sonnet-5-5-20260514",
            content: [{ type: "text", text: "OK" }],
            usage:
              cacheCalls === 1
                ? { input_tokens: 20, cache_creation_input_tokens: 1720, cache_read_input_tokens: 0, output_tokens: 3 }
                : { input_tokens: 18, cache_creation_input_tokens: 0, cache_read_input_tokens: 1720, output_tokens: 3 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          model: "claude-sonnet-5-5-20260514",
          content: [{ type: "text", text: '{"ans":907}' }],
          usage: { input_tokens: 38, output_tokens: 8 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://claude-relay.example.com",
          apiKey: secretKey,
          model: "claude-sonnet-5-5",
          protocol: "auto",
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as DeepVerifyResponse;
    expect(JSON.stringify(body)).not.toContain(secretKey);

    expect(body.ok).toBe(true);
    expect(body.protocol).toBe("anthropic");
    expect(body.summary).toEqual({
      passed: 4,
      warned: 0,
      failed: 0,
      total: 4,
      verdict: "excellent",
    });

    expect(body.checks.ttft?.status).toBe("pass");
    expect(body.checks.ttft?.returnedModel).toBe("claude-sonnet-5-5-20260514");
    expect(body.checks.tool?.status).toBe("pass");
    expect(body.checks.tool?.toolCalled).toBe(true);
    expect(body.checks.tool?.toolName).toBe("get_weather");
    expect(cacheCalls).toBe(2);
    expect(body.checks.cache?.status).toBe("pass");
    expect(body.checks.cache?.cacheReadTokens).toBe(1720);
    expect(body.checks.cache?.promptTokens).toBe(1738);
    expect(body.checks.iq?.status).toBe("pass");
  });

  it("redacts API keys even if an upstream error echoes the key", async () => {
    const env = makeEnv();
    const secretKey = "sk-must-never-leak-abcdef1234";

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: `Invalid API key provided: ${secretKey}` } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: secretKey,
          model: "gpt-5.4",
          protocol: "openai",
          checks: ["iq"],
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as DeepVerifyResponse;
    expect(body.ok).toBe(false);
    expect(body.summary.verdict).toBe("failed");
    expect(body.checks.iq?.status).toBe("fail");
    expect(body.checks.iq?.detail).toContain("[REDACTED]");
    expect(JSON.stringify(body)).not.toContain(secretKey);
  });
});

// ============================================================================
// Verify v2 Phase 1 Suite, Report Signer, Canonicalizer & Reuse Pool Tests
// ============================================================================

function makeMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    async get(key: string, type?: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list() {
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

interface StoredReportRow {
  report_id: string;
  schema_version: string;
  station_domain: string;
  model: string;
  canonical_model: string;
  canonical_group: string;
  protocol: string;
  tier: string;
  test_mode: string;
  authoritative_level: string;
  time_bucket: string;
  prompt_seed: string;
  model_fingerprint: string;
  final_verdict: string;
  auth_score: number;
  iq_score: number;
  overall_score: number;
  actual_fx_cny: number | null;
  billing_deviation_pct: number | null;
  pool_key: string;
  is_public_pool: number;
  key_hash_prefix: string;
  ttl_expires_at: string;
  report_json: string;
  signature_alg: string;
  signature_prefix: string;
  signature_value: string;
  created_at: string;
}

interface StoredPoolRow {
  pool_key: string;
  report_id: string;
  station_domain: string;
  canonical_model: string;
  canonical_group: string;
  protocol: string;
  tier: string;
  authoritative_level: string;
  final_verdict: string;
  reuse_count: number;
  credits_returned_cny: number;
  max_credits_cny: number;
  invalidated: number;
  invalidated_reason: string | null;
  expires_at: string;
  created_at: string;
}

function createVerifyD1Mock() {
  const reports = new Map<string, StoredReportRow>();
  const pool = new Map<string, StoredPoolRow>();

  const db = {
    prepare(sql: string) {
      const normalized = sql.replace(/\s+/g, " ").trim();
      let bound: unknown[] = [];

      const joinPoolRow = (p: StoredPoolRow) => {
        const r = reports.get(p.report_id);
        return {
          ...p,
          model: r?.model ?? null,
          test_mode: r?.test_mode ?? null,
          auth_score: r?.auth_score ?? null,
          iq_score: r?.iq_score ?? null,
          overall_score: r?.overall_score ?? null,
          actual_fx_cny: r?.actual_fx_cny ?? null,
          billing_deviation_pct: r?.billing_deviation_pct ?? null,
          prompt_seed: r?.prompt_seed ?? null,
          report_json: r?.report_json ?? null,
        };
      };

      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T = unknown>() {
          if (normalized.startsWith("SELECT report_json FROM verify_reports WHERE report_id = ?")) {
            const row = reports.get(String(bound[0]));
            return (row ? { report_json: row.report_json } : null) as T | null;
          }
          if (normalized.startsWith("SELECT report_id FROM verify_reports WHERE pool_key = ?")) {
            const [poolKey, reportId, keyHashPrefix] = bound as [string, string, string];
            for (const row of reports.values()) {
              if (
                row.pool_key === poolKey &&
                row.is_public_pool === 1 &&
                (row.report_id === reportId || (keyHashPrefix !== "" && row.key_hash_prefix === keyHashPrefix))
              ) {
                return { report_id: row.report_id } as T;
              }
            }
            return null;
          }
          if (normalized.includes("FROM report_reuse_pool p") && normalized.includes("WHERE p.pool_key = ?")) {
            const p = pool.get(String(bound[0]));
            if (!p) return null;
            const r = reports.get(p.report_id);
            return { ...p, key_hash_prefix: r?.key_hash_prefix ?? null } as T;
          }
          return null;
        },
        async all<T = unknown>() {
          if (normalized.includes("FROM report_reuse_pool p")) {
            let idx = 0;
            if (normalized.includes("WHERE p.station_domain = ? AND p.canonical_model = ? AND p.canonical_group = ?")) {
              const domain = String(bound[idx++]);
              const model = String(bound[idx++]);
              const group = String(bound[idx++]);
              const proto = normalized.includes("AND p.protocol = ?") ? String(bound[idx++]) : null;
              const nowIso = String(bound[idx++]);
              const matched = Array.from(pool.values())
                .filter(
                  (p) =>
                    p.station_domain === domain &&
                    p.canonical_model === model &&
                    p.canonical_group === group &&
                    (proto === null || p.protocol === proto) &&
                    p.invalidated === 0 &&
                    p.expires_at > nowIso,
                )
                .sort((a, b) =>
                  a.authoritative_level !== b.authoritative_level
                    ? a.authoritative_level < b.authoritative_level
                      ? -1
                      : 1
                    : b.created_at.localeCompare(a.created_at),
                )
                .slice(0, 20)
                .map(joinPoolRow);
              return { results: matched as T[] };
            }

            // Dynamic listCommonsReports query
            const hasExp = normalized.includes("p.expires_at > ?");
            const hasDom = normalized.includes("p.station_domain = ?");
            const hasMod = normalized.includes("p.canonical_model = ?");
            const hasGrp = normalized.includes("p.canonical_group = ?");
            const hasProto = normalized.includes("p.protocol = ?");
            const nowIso = hasExp ? String(bound[idx++]) : null;
            const domain = hasDom ? String(bound[idx++]) : null;
            const model = hasMod ? String(bound[idx++]) : null;
            const group = hasGrp ? String(bound[idx++]) : null;
            const proto = hasProto ? String(bound[idx++]) : null;
            const limit = Number(bound[idx++] ?? 30);

            const matched = Array.from(pool.values())
              .filter(
                (p) =>
                  p.invalidated === 0 &&
                  (nowIso === null || p.expires_at > nowIso) &&
                  (domain === null || p.station_domain === domain) &&
                  (model === null || p.canonical_model === model) &&
                  (group === null || p.canonical_group === group) &&
                  (proto === null || p.protocol === proto),
              )
              .sort((a, b) =>
                a.authoritative_level !== b.authoritative_level
                  ? a.authoritative_level < b.authoritative_level
                    ? -1
                    : 1
                  : b.created_at.localeCompare(a.created_at),
              )
              .slice(0, limit)
              .map(joinPoolRow);
            return { results: matched as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (normalized.startsWith("INSERT OR REPLACE INTO verify_reports")) {
            const row: StoredReportRow = {
              report_id: String(bound[0]),
              schema_version: String(bound[1]),
              station_domain: String(bound[2]),
              model: String(bound[3]),
              canonical_model: String(bound[4]),
              canonical_group: String(bound[5]),
              protocol: String(bound[6]),
              tier: String(bound[7]),
              test_mode: String(bound[8]),
              authoritative_level: String(bound[9]),
              time_bucket: String(bound[10]),
              prompt_seed: String(bound[11]),
              model_fingerprint: String(bound[12]),
              final_verdict: String(bound[13]),
              auth_score: Number(bound[14]),
              iq_score: Number(bound[15]),
              overall_score: Number(bound[16]),
              actual_fx_cny: bound[17] === null ? null : Number(bound[17]),
              billing_deviation_pct: bound[18] === null ? null : Number(bound[18]),
              pool_key: String(bound[19]),
              is_public_pool: Number(bound[20]),
              key_hash_prefix: String(bound[21]),
              ttl_expires_at: String(bound[22]),
              report_json: String(bound[23]),
              signature_alg: String(bound[24]),
              signature_prefix: String(bound[25]),
              signature_value: String(bound[26]),
              created_at: String(bound[27]),
            };
            reports.set(row.report_id, row);
            return { success: true, meta: { changes: 1 } };
          }
          if (normalized.startsWith("INSERT OR REPLACE INTO report_reuse_pool")) {
            const row: StoredPoolRow = {
              pool_key: String(bound[0]),
              report_id: String(bound[1]),
              station_domain: String(bound[2]),
              canonical_model: String(bound[3]),
              canonical_group: String(bound[4]),
              protocol: String(bound[5]),
              tier: String(bound[6]),
              authoritative_level: String(bound[7]),
              final_verdict: String(bound[8]),
              reuse_count: 0,
              credits_returned_cny: 0,
              max_credits_cny: Number(bound[9]),
              invalidated: 0,
              invalidated_reason: null,
              expires_at: String(bound[10]),
              created_at: String(bound[11]),
            };
            pool.set(row.pool_key, row);
            return { success: true, meta: { changes: 1 } };
          }
          if (normalized.startsWith("UPDATE report_reuse_pool SET invalidated = 1")) {
            const [reason, domain] = bound as [string, string];
            let changes = 0;
            for (const row of pool.values()) {
              if (row.station_domain === domain && row.invalidated === 0) {
                row.invalidated = 1;
                row.invalidated_reason = reason;
                changes += 1;
              }
            }
            return { success: true, meta: { changes } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { db, reports, pool };
}

function makeConstraintsAnswer(seed: number): string {
  const ch = genIqConstraints(deriveSeed(seed, "iq_constraints"));
  const safePool = "bcdfghjklmpqvwxyz".replaceAll(ch.letter, "");
  const words: string[] = [];
  for (let i = 0; i < ch.n; i++) {
    const len = ch.order === "ascending" ? i + 3 : ch.n + 3 - i;
    let word = "";
    for (let j = 0; j < len; j++) {
      word += safePool[(i + j) % safePool.length]!;
    }
    words.push(word);
  }
  return JSON.stringify({ [ch.listKey]: words, [ch.countKey]: ch.n });
}

async function makeSignedTestReport(
  env: Env,
  overrides: Partial<Omit<VerifyReportV2, "signature">> = {},
): Promise<VerifyReportV2> {
  const now = new Date();
  const base: Omit<VerifyReportV2, "signature"> = {
    reportId: `vr2_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    schemaVersion: "2.0",
    stationDomain: "relay.example.com",
    model: "claude-sonnet-5-5",
    canonicalModel: "claude-sonnet-5-5",
    canonicalGroup: "default",
    protocol: "anthropic",
    tier: "l2",
    testMode: "byok",
    authoritativeLevel: "B",
    promptSeed: "123456",
    seedCommitment: "seed_commit_test",
    modelFingerprint: "fp_test_1234",
    timeBucket: "2026-12-10T00:00Z/PT24H",
    testedAt: now.toISOString(),
    ttlHours: 24,
    ttlExpiresAt: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
    finalVerdict: "PASS",
    authScore: 100,
    iqScore: 100,
    overallScore: 100,
    nonCompensatoryFailReason: null,
    ttftP50Ms: 120,
    ttftP95Ms: 150,
    tpsMedian: 68.5,
    actualFxCny: null,
    billingDeviationPct: null,
    billingAudit: {
      probed: false,
      declaredFxCny: null,
      actualFxCny: null,
      billingDeviationPct: null,
      balanceBefore: null,
      balanceAfter: null,
      tokensBilled: null,
      note: "skipped",
    },
    checks: [],
    isPublicPool: true,
    poolKey: "",
    keyHashPrefix: "aabbccdd",
    signedBy: "relayprice-platform",
    ...overrides,
  };
  base.poolKey =
    base.poolKey ||
    (await buildPoolKey({
      stationDomain: base.stationDomain,
      model: base.canonicalModel,
      canonicalGroup: base.canonicalGroup,
      protocol: base.protocol,
      timeBucket: base.timeBucket,
    }));
  const signature = await signVerifyReport(base, env);
  return { ...base, signature };
}

describe("Verify v2 Phase 1: /verify/tiers, /verify/suite, report-signer & reuse pool", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /api/v1/verify/tiers returns Phase 1 tiers/packages with ZERO banned marketing words", async () => {
    const res = await app.request("https://agentied.work/api/v1/verify/tiers", { method: "GET" }, makeEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      phase: string;
      tiers: Array<{ id: string; availableNow: boolean; executionMode: string }>;
      packages: Array<{ id: string }>;
      notice: string;
    };
    expect(body.ok).toBe(true);
    expect(body.phase).toBe("phase1");
    expect(body.tiers.map((t) => t.id)).toEqual(["l0", "l1", "l2", "l3", "l4"]);
    const l4 = body.tiers.find((t) => t.id === "l4");
    expect(l4?.availableNow).toBe(false);
    expect(l4?.executionMode).toBe("phase2_async_runner");
    expect(body.packages).toHaveLength(4);
    expect(body.notice).toContain("Phase 2");

    const corpus = JSON.stringify(body);
    for (const banned of [
      "¥199",
      "会员",
      "省心会员",
      "返额度",
      "优先排障",
      "优先人工排障",
      "升级 Pro",
      "回本",
      "合规开票",
      "增值税专票",
      "¥29",
      "封顶 ¥240",
      "高峰专线",
      "专线优先",
      "优先实测",
      "一键导出客户端配置",
      "每小时",
      "Pro 效率工具",
      "合作正规企业主体",
    ]) {
      expect(corpus, `tiers response must not contain banned copy "${banned}"`).not.toContain(banned);
    }
    expect(body.notice).not.toContain("即时");
    expect(body.notice).not.toContain("实时");
  });

  it("POST /api/v1/verify/suite rejects tier l4 (400), contextTokens > 16000 (400), and SSRF on baseUrl & balanceProbeUrl (403)", async () => {
    const env = makeEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Reject tier: "l4" with helpful Phase 2 400
    const l4Res = await app.request(
      "https://agentied.work/api/v1/verify/suite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: "sk-test-secret-123456",
          model: "claude-sonnet-5-5",
          tier: "l4",
        }),
      },
      env,
    );
    expect(l4Res.status).toBe(400);
    const l4Body = (await l4Res.json()) as { ok: boolean; error: string; message: string };
    expect(l4Body.ok).toBe(false);
    expect(l4Body.error).toBe("tier_l4_phase2_only");
    expect(l4Body.message).toContain("Phase 2");

    // 2. Reject contextTokens > 16000 with 400
    const ctxRes = await app.request(
      "https://agentied.work/api/v1/verify/suite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: "sk-test-secret-123456",
          model: "claude-sonnet-5-5",
          tier: "l3",
          contextTokens: 32000,
        }),
      },
      env,
    );
    expect(ctxRes.status).toBe(400);
    const ctxBody = (await ctxRes.json()) as { ok: boolean; error: string };
    expect(ctxBody.ok).toBe(false);
    expect(ctxBody.error).toContain("16,000");

    // 3. Block SSRF on baseUrl
    for (const badBase of ["https://127.0.0.1", "http://localhost:8080", "https://10.0.0.5", "http://192.168.1.20"]) {
      const ssrfRes = await app.request(
        "https://agentied.work/api/v1/verify/suite",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: badBase,
            apiKey: "sk-test-secret-123456",
            model: "gpt-4o",
            tier: "l1",
          }),
        },
        env,
      );
      expect(ssrfRes.status).toBe(403);
    }

    // 4. Block SSRF on balanceProbeUrl even when baseUrl is public
    for (const badProbe of ["http://127.0.0.1:3000/api/user/self", "https://169.254.169.254/latest/meta-data"]) {
      const probeRes = await app.request(
        "https://agentied.work/api/v1/verify/suite",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: "https://relay.example.com",
            apiKey: "sk-test-secret-123456",
            model: "gpt-4o",
            tier: "l2",
            balanceProbeUrl: badProbe,
            sessionCredential: "session=abc123",
          }),
        },
        env,
      );
      expect(probeRes.status).toBe(403);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("produces reproducible Mulberry32 promptSeed, seedCommitment, and prompts for identical seed=123456", async () => {
    const env = makeEnv();
    const fp1 = genFingerprint(deriveSeed(123456, "fingerprint"));
    const fp2 = genFingerprint(deriveSeed(123456, "fingerprint:s2"));
    const th = genThinking(deriveSeed(123456, "thinking"));

    const capturedPrompts: string[][] = [[], []];
    let runIdx = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "gpt-4o" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const reqBody = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }>; stream?: boolean };
      const content = String(reqBody.messages?.[0]?.content ?? "");
      capturedPrompts[runIdx]!.push(content);

      if (reqBody.stream === true) {
        const ans = content === fp1.prompt ? fp1.answer : fp2.answer;
        return makeSseResponse([
          `data: ${JSON.stringify({ id: "chatcmpl-seed-1", model: "gpt-4o", system_fingerprint: "fp_seed", choices: [{ delta: { content: String(ans) } }], usage: { prompt_tokens: 20, completion_tokens: 4 } })}\n\n`,
          "data: [DONE]\n\n",
        ]);
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl-seed-2",
          model: "gpt-4o",
          choices: [{ message: { content: String(th.answer1) } }],
          usage: { prompt_tokens: 25, completion_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const sendRun = async () => {
      const res = await app.request(
        "https://agentied.work/api/v1/verify/suite",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: "https://relay.example.com",
            apiKey: "sk-seed-test-123456",
            model: "gpt-4o",
            protocol: "openai",
            tier: "l1",
            seed: 123456,
          }),
        },
        env,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as VerifySuiteResponse;
    };

    const r1 = await sendRun();
    runIdx = 1;
    const r2 = await sendRun();

    expect(r1.report.promptSeed).toBe("123456");
    expect(r2.report.promptSeed).toBe("123456");
    expect(r1.report.seedCommitment).toBe(r2.report.seedCommitment);
    expect(capturedPrompts[0]).toEqual(capturedPrompts[1]);
    expect(capturedPrompts[0]).toHaveLength(3);
  });

  it("forces non-compensatory finalVerdict === FAIL when Anthropic tampered thinking signature is accepted", async () => {
    const { db, pool } = createVerifyD1Mock();
    const env = makeEnv({ DB: db, AUTH_KV: makeMemoryKv() });
    const seed = 777111;

    const fp1 = genFingerprint(deriveSeed(seed, "fingerprint"));
    const fp2 = genFingerprint(deriveSeed(seed, "fingerprint:s2"));
    const th = genThinking(deriveSeed(seed, "thinking"));
    const toolCh = genTool(deriveSeed(seed, "tool"));
    const cacheCh = genCache(deriveSeed(seed, "cache"));
    const traceCh = genIqTrace(deriveSeed(seed, "iq_trace"));
    const logicCh = genIqLogic(deriveSeed(seed, "iq_logic"));
    const constraintsJson = makeConstraintsAnswer(seed);
    const validSig = "Er0CkBIKGAIiQFdheU9qQ0tLbm1vcHFyc3R1dnd4eXowMTIzNDU2Nzg5QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://claude-tamper.example.com/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-5-5-20260514" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const body = JSON.parse(String(init?.body ?? "{}")) as {
        stream?: boolean;
        thinking?: { type?: string };
        tools?: unknown[];
        system?: Array<{ text?: string }>;
        messages?: Array<{ role: string; content: unknown }>;
      };

      // Streaming fingerprint samples
      if (body.stream === true) {
        const prompt = String(body.messages?.[0]?.content ?? "");
        const ans = prompt === fp1.prompt ? fp1.answer : fp2.answer;
        return makeSseResponse([
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_fp_01", model: "claude-sonnet-5-5-20260514", usage: { input_tokens: 24 } } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: String(ans) } })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 8 } })}\n\n`,
        ]);
      }

      // Extended thinking round 1 & round 2 (shady relay accepts tampered signature with HTTP 200!)
      if (body.thinking?.type === "enabled") {
        const msgs = body.messages ?? [];
        if (msgs.length === 1) {
          return new Response(
            JSON.stringify({
              id: "msg_th_01",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-5-5-20260514",
              content: [
                { type: "thinking", thinking: "Step 1 arithmetic reasoning", signature: validSig },
                { type: "text", text: String(th.answer1) },
              ],
              usage: { input_tokens: 30, output_tokens: 45 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        // Round 2: intentionally accept BOTH real and tampered signature -> negativeCheckPassed === false
        return new Response(
          JSON.stringify({
            id: "msg_th_02",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-5-20260514",
            content: [{ type: "text", text: String(th.answer2) }],
            usage: { input_tokens: 85, output_tokens: 12 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Typed tool
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        return new Response(
          JSON.stringify({
            id: "msg_tool_01",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-5-20260514",
            content: [
              {
                type: "tool_use",
                id: "toolu_01",
                name: toolCh.name,
                input: { [toolCh.regionKey]: toolCh.region, [toolCh.codeKey]: toolCh.code },
              },
            ],
            usage: { input_tokens: 55, output_tokens: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Prompt cache
      if (Array.isArray(body.system)) {
        const q = String(body.messages?.[0]?.content ?? "");
        const isFirst = q === cacheCh.q1;
        return new Response(
          JSON.stringify({
            id: isFirst ? "msg_cache_1" : "msg_cache_2",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-5-20260514",
            content: [{ type: "text", text: isFirst ? cacheCh.answer1 : cacheCh.answer2 }],
            usage: isFirst
              ? { input_tokens: 25, cache_creation_input_tokens: 1350, cache_read_input_tokens: 0, output_tokens: 6 }
              : { input_tokens: 25, cache_creation_input_tokens: 0, cache_read_input_tokens: 1350, output_tokens: 6 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      const prompt = String(body.messages?.[0]?.content ?? "");
      let text = "{}";
      if (prompt.includes(traceCh.nonce)) text = JSON.stringify(traceCh.answer);
      else if (prompt.includes(logicCh.nonce)) text = JSON.stringify(logicCh.solution);
      else text = constraintsJson;

      return new Response(
        JSON.stringify({
          id: "msg_iq_01",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-5-20260514",
          content: [{ type: "text", text }],
          usage: { input_tokens: 120, output_tokens: 45 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify/suite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://claude-tamper.example.com",
          apiKey: "sk-ant-tamper-check-secret",
          model: "claude-sonnet-5-5",
          protocol: "anthropic",
          tier: "l2",
          seed,
          publishToCommons: true,
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as VerifySuiteResponse;
    expect(body.ok).toBe(true);
    expect(body.report.iqScore).toBe(100);
    expect(body.report.finalVerdict).toBe("FAIL");
    expect(body.report.nonCompensatoryFailReason).toContain("thinking");
    const thinkingCheck = body.report.checks.find((c) => c.id === "thinking");
    expect(thinkingCheck?.status).toBe("fail");
    expect(thinkingCheck?.negativeCheckPassed).toBe(false);
    expect(body.commonsPublished).toBe(false);
    expect(pool.size).toBe(0);
  });

  it("passes full L2 suite (iq_trace, iq_logic, iq_constraints, tool, cache, billing_audit) with zero key/session leak", async () => {
    const { db, pool, reports } = createVerifyD1Mock();
    const env = makeEnv({ DB: db, AUTH_KV: makeMemoryKv() });
    const seed = 246810;
    const secretApiKey = "sk-l2-super-secret-abc123";
    const secretSession = "session=secret_cookie_xyz_999";

    const fp1 = genFingerprint(deriveSeed(seed, "fingerprint"));
    const fp2 = genFingerprint(deriveSeed(seed, "fingerprint:s2"));
    const th = genThinking(deriveSeed(seed, "thinking"));
    const toolCh = genTool(deriveSeed(seed, "tool"));
    const cacheCh = genCache(deriveSeed(seed, "cache"));
    const traceCh = genIqTrace(deriveSeed(seed, "iq_trace"));
    const logicCh = genIqLogic(deriveSeed(seed, "iq_logic"));
    const constraintsJson = makeConstraintsAnswer(seed);

    // Track tokens exactly as billed by deepseek-v4.1-flash ({ inUsd: 0.15, outUsd: 0.6, cacheUsd: 0.003 })
    const initialQuota = 10_000_000;
    let totalIn = 0;
    let totalCacheRead = 0;
    let totalOut = 0;
    let balanceCalls = 0;

    const recordMockUsage = (promptTokens: number, completionTokens: number, cachedTokens = 0) => {
      totalIn += Math.max(0, promptTokens - cachedTokens);
      totalCacheRead += cachedTokens;
      totalOut += completionTokens;
      return {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        ...(cachedTokens > 0 ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}),
      };
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const hdrs = (init?.headers ?? {}) as Record<string, string>;

      if (url === "https://relay.example.com/api/user/self") {
        expect(hdrs.Cookie).toBe(secretSession);
        balanceCalls += 1;
        if (balanceCalls === 1) {
          return new Response(JSON.stringify({ success: true, data: { quota: initialQuota } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const expectedUsd = (totalIn * 0.15 + totalCacheRead * 0.003 + totalOut * 0.6) / 1_000_000;
        const deductedQuota = Math.round(expectedUsd * 500_000);
        return new Response(JSON.stringify({ success: true, data: { quota: initialQuota - deductedQuota } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === "https://relay.example.com/v1/models") {
        expect(hdrs.Authorization).toBe(`Bearer ${secretApiKey}`);
        return new Response(JSON.stringify({ data: [{ id: "deepseek-v4.1-flash" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const body = JSON.parse(String(init?.body ?? "{}")) as {
        stream?: boolean;
        tools?: unknown[];
        messages?: Array<{ role: string; content: string }>;
      };

      if (body.stream === true) {
        const prompt = String(body.messages?.[0]?.content ?? "");
        const ans = prompt === fp1.prompt ? fp1.answer : fp2.answer;
        const usage = recordMockUsage(1000, 100);
        return makeSseResponse([
          `data: ${JSON.stringify({ id: "chatcmpl-ds-1", model: "deepseek-v4.1-flash", system_fingerprint: "fp_ds_v41", choices: [{ delta: { content: String(ans) } }], usage })}\n\n`,
          "data: [DONE]\n\n",
        ]);
      }

      if (Array.isArray(body.tools) && body.tools.length > 0) {
        const usage = recordMockUsage(1000, 100);
        return new Response(
          JSON.stringify({
            id: "chatcmpl-tool-1",
            object: "chat.completion",
            model: "deepseek-v4.1-flash",
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_dyn_1",
                      type: "function",
                      function: {
                        name: toolCh.name,
                        arguments: JSON.stringify({ [toolCh.regionKey]: toolCh.region, [toolCh.codeKey]: toolCh.code }),
                      },
                    },
                  ],
                },
              },
            ],
            usage,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (body.messages?.[0]?.role === "system") {
        const q = String(body.messages[1]?.content ?? "");
        const isFirst = q === cacheCh.q1;
        const usage = isFirst ? recordMockUsage(2000, 20, 0) : recordMockUsage(2000, 20, 1500);
        return new Response(
          JSON.stringify({
            id: isFirst ? "chatcmpl-cache-1" : "chatcmpl-cache-2",
            object: "chat.completion",
            model: "deepseek-v4.1-flash",
            choices: [{ finish_reason: "stop", message: { content: isFirst ? cacheCh.answer1 : cacheCh.answer2 } }],
            usage,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      const prompt = String(body.messages?.[0]?.content ?? "");
      let content = "{}";
      if (prompt === th.q1) content = String(th.answer1);
      else if (prompt.includes(traceCh.nonce)) content = JSON.stringify(traceCh.answer);
      else if (prompt.includes(logicCh.nonce)) content = JSON.stringify(logicCh.solution);
      else content = constraintsJson;

      const usage = recordMockUsage(1500, 200);
      return new Response(
        JSON.stringify({
          id: "chatcmpl-iq-1",
          object: "chat.completion",
          model: "deepseek-v4.1-flash",
          choices: [{ finish_reason: "stop", message: { content } }],
          usage,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify/suite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: secretApiKey,
          model: "deepseek-v4.1-flash",
          protocol: "openai",
          tier: "l2",
          seed,
          declaredFxCny: 1.0,
          balanceProbeUrl: "https://relay.example.com/api/user/self",
          sessionCredential: secretSession,
          canonicalGroup: "default",
          publishToCommons: true,
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as VerifySuiteResponse;
    const rawJson = JSON.stringify(body);
    expect(rawJson).not.toContain(secretApiKey);
    expect(rawJson).not.toContain(secretSession);
    expect(rawJson).not.toContain(env.RADAR_RECEIPT_SECRET!);

    expect(body.ok).toBe(true);
    expect(body.report.finalVerdict).toBe("PASS");
    expect(body.report.authScore).toBe(100);
    expect(body.report.iqScore).toBe(100);
    expect(body.report.overallScore).toBe(100);
    expect(body.report.billingAudit.probed).toBe(true);
    expect(body.report.actualFxCny).toBeGreaterThan(0.99);
    expect(body.report.actualFxCny).toBeLessThan(1.01);
    expect(Math.abs(body.report.billingDeviationPct ?? 99)).toBeLessThanOrEqual(0.5);

    for (const checkId of [
      "routing",
      "fingerprint",
      "thinking",
      "tool",
      "cache",
      "iq_trace",
      "iq_logic",
      "iq_constraints",
      "billing_audit",
    ] as const) {
      const check = body.report.checks.find((c) => c.id === checkId);
      expect(check?.status, `check ${checkId} should pass`).toBe("pass");
    }

    expect(body.commonsPublished).toBe(true);
    expect(reports.size).toBe(1);
    expect(pool.size).toBe(1);

    // Report retrieval & signature verification endpoints
    const getReportRes = await app.request(
      `https://agentied.work/api/v1/verify/report/${body.report.reportId}`,
      { method: "GET" },
      env,
    );
    expect(getReportRes.status).toBe(200);
    const getReportJson = (await getReportRes.json()) as {
      ok: boolean;
      report: VerifyReportV2;
      signatureCheck: { verified: boolean; reason: string };
    };
    expect(getReportJson.ok).toBe(true);
    expect(getReportJson.report.reportId).toBe(body.report.reportId);
    expect(getReportJson.signatureCheck.verified).toBe(true);

    const verifyEndpointRes = await app.request(
      `https://agentied.work/api/v1/verify/report/${body.report.reportId}/verify`,
      { method: "GET" },
      env,
    );
    expect(verifyEndpointRes.status).toBe(200);
    const verifyJson = (await verifyEndpointRes.json()) as {
      ok: boolean;
      verified: boolean;
      alg: string;
      sigPrefix: string;
    };
    expect(verifyJson.ok).toBe(true);
    expect(verifyJson.verified).toBe(true);
    expect(verifyJson.alg).toBe("hmac-sha256");
    expect(verifyJson.sigPrefix).toHaveLength(12);
  });

  it("report-signer: empty-secret falls back to alg='none' & verified=false; tampered scores fail HMAC verification", async () => {
    const emptyEnv = makeEnv({
      RADAR_RECEIPT_SECRET: "",
      SHIELD_SECRET: "",
      INGEST_SECRET: "",
      ADMIN_SECRET: "",
    });
    expect(resolveSigningSecret(emptyEnv)).toEqual({ secret: "", keyId: "none" });

    const unsignedReport = await makeSignedTestReport(emptyEnv);
    expect(unsignedReport.signature).toEqual({
      alg: "none",
      keyId: "none",
      sigPrefix: "",
      value: "",
    });
    const unsignedCheck = await verifyReportSignature(unsignedReport, emptyEnv);
    expect(unsignedCheck.verified).toBe(false);

    const signedEnv = makeEnv();
    const signedReport = await makeSignedTestReport(signedEnv);
    expect(signedReport.signature.alg).toBe("hmac-sha256");
    expect(signedReport.signature.sigPrefix).toHaveLength(12);
    expect(await verifyReportSignature(signedReport, signedEnv)).toEqual({
      verified: true,
      reason: "valid_hmac_sha256",
    });

    const tamperedScore: VerifyReportV2 = { ...signedReport, overallScore: 10 };
    expect(await verifyReportSignature(tamperedScore, signedEnv)).toEqual({
      verified: false,
      reason: "signature_mismatch",
    });

    const tamperedVerdict: VerifyReportV2 = { ...signedReport, finalVerdict: "FAIL" };
    expect(await verifyReportSignature(tamperedVerdict, signedEnv)).toEqual({
      verified: false,
      reason: "signature_mismatch",
    });

    // Stateless verification endpoint
    const verifyPostRes = await app.request(
      "https://agentied.work/api/v1/verify/report/verify-signature",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: tamperedScore }),
      },
      signedEnv,
    );
    expect(verifyPostRes.status).toBe(200);
    expect(await verifyPostRes.json()).toMatchObject({
      ok: true,
      reportId: signedReport.reportId,
      verified: false,
      reason: "signature_mismatch",
    });
  });

  it("normalizeCanonicalModel maps [按量]anthropic/claude-sonnet-5-5-20260514 and sonnet-5-5 identically", async () => {
    expect(normalizeCanonicalModel("[按量]anthropic/claude-sonnet-5-5-20260514")).toBe("claude-sonnet-5-5");
    expect(normalizeCanonicalModel("sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(normalizeCanonicalModel("claude-5-5-sonnet")).toBe("claude-sonnet-5-5");

    const k1 = await buildPoolKey({
      stationDomain: "Relay.Example.com",
      model: "[按量]anthropic/claude-sonnet-5-5-20260514",
      canonicalGroup: "default",
      protocol: "anthropic",
      timeBucket: "2026-12-10T00:00Z/PT24H",
    });
    const k2 = await buildPoolKey({
      stationDomain: "https://relay.example.com/v1",
      model: "sonnet-5-5",
      canonicalGroup: "DEFAULT",
      protocol: "anthropic",
      timeBucket: "2026-12-10T00:00Z/PT24H",
    });
    expect(k1).toBe(k2);
    expect(k1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("reuse pool: enforces 403 on forged publish, A/B authoritativeLevel, self-flood dedup, filtering, invalidation & DB resilience", async () => {
    const { db } = createVerifyD1Mock();
    const env = makeEnv({ DB: db, AUTH_KV: makeMemoryKv() });

    // 1. Forged/tampered signature rejected with 403
    const signedByok = await makeSignedTestReport(env, {
      testMode: "byok",
      authoritativeLevel: "B",
      keyHashPrefix: "key_hash_1",
    });
    const forged: VerifyReportV2 = { ...signedByok, overallScore: 99 };
    const forgedRes = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: forged }),
      },
      env,
    );
    expect(forgedRes.status).toBe(403);

    // 2. Rejects FAIL and l0 reports
    const failReport = await makeSignedTestReport(env, { finalVerdict: "FAIL", keyHashPrefix: "key_hash_fail" });
    const failPub = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: failReport }),
      },
      env,
    );
    expect(failPub.status).toBe(400);

    const l0Report = await makeSignedTestReport(env, { tier: "l0", keyHashPrefix: "key_hash_l0" });
    const l0Pub = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: l0Report }),
      },
      env,
    );
    expect(l0Pub.status).toBe(400);

    // 3. BYOK publishes as authoritativeLevel "B" with riskBoundaryNote
    const byokRes = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: signedByok }),
      },
      env,
    );
    expect(byokRes.status).toBe(200);
    const byokJson = (await byokRes.json()) as { ok: boolean; published: boolean; entry: VerifyCommonsEntry };
    expect(byokJson.ok).toBe(true);
    expect(byokJson.published).toBe(true);
    expect(byokJson.entry.authoritativeLevel).toBe("B");
    expect(byokJson.entry.riskBoundaryNote).toBe(COMMONS_RISK_BOUNDARY_NOTE);

    // 4. Duplicate (poolKey, keyHashPrefix) self-flooding blocked with 409
    const duplicateKeyReport = await makeSignedTestReport(env, {
      testMode: "byok",
      authoritativeLevel: "B",
      keyHashPrefix: "key_hash_1",
      timeBucket: signedByok.timeBucket,
    });
    const dupRes = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: duplicateKeyReport }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // 5. platform_blind with a different keyHashPrefix upgrades pool entry to authoritativeLevel "A"
    const blindReport = await makeSignedTestReport(env, {
      testMode: "platform_blind",
      authoritativeLevel: "A",
      keyHashPrefix: "platform_blind_key",
      timeBucket: signedByok.timeBucket,
    });
    const blindPub = await publishReportToPool(env, blindReport);
    expect(blindPub.ok).toBe(true);
    expect(blindPub.entry?.authoritativeLevel).toBe("A");

    // 6. GET /api/v1/verify/commons returns fresh entries filtered by model alias
    const commonsRes = await app.request(
      "https://agentied.work/api/v1/verify/commons?stationDomain=relay.example.com&model=sonnet-5-5&protocol=anthropic",
      { method: "GET" },
      env,
    );
    expect(commonsRes.status).toBe(200);
    const commonsBody = (await commonsRes.json()) as {
      ok: boolean;
      count: number;
      entries: VerifyCommonsEntry[];
      riskBoundaryNote: string;
    };
    expect(commonsBody.ok).toBe(true);
    expect(commonsBody.count).toBe(1);
    expect(commonsBody.entries[0]?.authoritativeLevel).toBe("A");
    expect(commonsBody.entries[0]?.signatureValid).toBe(true);
    expect(commonsBody.riskBoundaryNote).toBe(COMMONS_RISK_BOUNDARY_NOTE);

    // 7. Invalidate station pool entries clears active commons lookup
    const invalidatedCount = await invalidateStationPoolEntries(env, "relay.example.com", "drift_detected");
    expect(invalidatedCount).toBe(1);
    const afterInvalidLookup = await lookupFreshCommonsReport(env, {
      stationDomain: "relay.example.com",
      model: "claude-sonnet-5-5",
      canonicalGroup: "default",
      protocol: "anthropic",
    });
    expect(afterInvalidLookup).toEqual({ matchedCount: 0, entry: null });

    // 8. Missing/throwing D1 degrades gracefully across all pool helpers
    const noDbEnv = makeEnv();
    expect(await saveVerifyReport(noDbEnv, signedByok)).toBe(false);
    expect(await getVerifyReportById(noDbEnv, signedByok.reportId)).toBeNull();
    expect(
      await lookupFreshCommonsReport(noDbEnv, {
        stationDomain: "relay.example.com",
        model: "claude-sonnet-5-5",
      }),
    ).toEqual({ matchedCount: 0, entry: null });
    expect(await listCommonsReports(noDbEnv)).toEqual([]);
    expect(await invalidateStationPoolEntries(noDbEnv, "relay.example.com", "test")).toBe(0);

    const notFoundRes = await app.request(
      "https://agentied.work/api/v1/verify/report/vr2_missing_report",
      { method: "GET" },
      noDbEnv,
    );
    expect(notFoundRes.status).toBe(404);

    // 9. Per-(ipHash, stationDomain) KV rate limit returns 429 after 5 publishes
    const rlKv = makeMemoryKv();
    const rlEnv = makeEnv({ DB: db, AUTH_KV: rlKv });
    for (let i = 0; i < 5; i++) {
      const r = await makeSignedTestReport(rlEnv, {
        stationDomain: "ratelimit.example.com",
        canonicalGroup: `g${i}`,
        keyHashPrefix: `rl_key_${i}`,
      });
      const res = await app.request(
        "https://agentied.work/api/v1/verify/commons/publish",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
          body: JSON.stringify({ report: r }),
        },
        rlEnv,
      );
      expect(res.status).toBe(200);
    }
    const overLimitReport = await makeSignedTestReport(rlEnv, {
      stationDomain: "ratelimit.example.com",
      canonicalGroup: "g5",
      keyHashPrefix: "rl_key_5",
    });
    const overLimitRes = await app.request(
      "https://agentied.work/api/v1/verify/commons/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
        body: JSON.stringify({ report: overLimitReport }),
      },
      rlEnv,
    );
    expect(overLimitRes.status).toBe(429);
  });
});
