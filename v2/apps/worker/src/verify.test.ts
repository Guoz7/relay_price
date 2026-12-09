import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import app from "./index.js";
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
