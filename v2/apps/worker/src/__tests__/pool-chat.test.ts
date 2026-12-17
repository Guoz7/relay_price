import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import { resetPlaygroundStateForTests } from "../routes/playground.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function buildEnv(): Env {
  const unusedDb = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw new Error("D1 unused in pool-chat tests");
        },
        async all() {
          throw new Error("D1 unused in pool-chat tests");
        },
        async run() {
          throw new Error("D1 unused in pool-chat tests");
        },
      };
    },
  } as unknown as D1Database;

  const unusedAssets = {
    async fetch() {
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;

  return {
    DB: unusedDb,
    ASSETS: unusedAssets,
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "7.2",
    OFFICIAL_PLAN_CNY: "140",
  };
}

function makePoolChatRequest(body: unknown, extraHeaders?: Record<string, string>): Request {
  return new Request("https://agentied.work/api/v1/playground/pool-chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      Origin: "https://agentied.work",
      "X-RP-Client": "web-v2",
      "CF-Connecting-IP": "198.51.100.77",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/playground/pool-chat", () => {
  beforeEach(() => {
    resetPlaygroundStateForTests();
    resetApiRateLimitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("automatically fails over from Channel #1 (HTTP 429) to Channel #2 (HTTP 200 OpenAI)", async () => {
    const env = buildEnv();
    const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const parsedBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      calls.push({ url, auth: headers.get("authorization"), body: parsedBody });

      if (url === "https://station-one.example/v1/chat/completions") {
        return new Response(
          JSON.stringify({ error: { message: "Rate limit exceeded for current quota" } }),
          { status: 429, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url === "https://station-two.example/v1/chat/completions") {
        return new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash-202611",
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "Hello from Station Two!",
                },
              },
            ],
            usage: {
              prompt_tokens: 42,
              completion_tokens: 18,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const res = await app.fetch(
      makePoolChatRequest({
        channels: [
          {
            id: "st-1",
            label: "公益站一号",
            baseUrl: "https://station-one.example",
            apiKey: "sk-station-one-111111",
            modelName: "deepseek-v4.1-flash",
            protocol: "openai",
          },
          {
            id: "st-2",
            label: "公益站二号",
            baseUrl: "https://station-two.example/v1/",
            apiKey: "sk-station-two-222222",
            modelName: "deepseek-v4.1-flash",
            protocol: "openai",
          },
        ],
        messages: [{ role: "user", content: "Say hello" }],
        maxTokens: 256,
        temperature: 0.4,
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const data = (await res.json()) as {
      ok: boolean;
      reply: string;
      usedChannel: { label: string; domain: string; modelName: string; protocol: string };
      returnedModel: string | null;
      elapsedMs: number;
      usage: { inputTokens: number | null; outputTokens: number | null };
      attempts: Array<{
        label: string;
        domain: string;
        modelName: string;
        ok: boolean;
        httpStatus: number;
        elapsedMs: number;
        error?: string;
      }>;
    };

    expect(data.ok).toBe(true);
    expect(data.reply).toBe("Hello from Station Two!");
    expect(data.usedChannel).toEqual({
      label: "公益站二号",
      domain: "station-two.example",
      modelName: "deepseek-v4.1-flash",
      protocol: "openai",
    });
    expect(data.returnedModel).toBe("deepseek-v4.1-flash-202611");
    expect(data.usage).toEqual({ inputTokens: 42, outputTokens: 18 });
    expect(data.elapsedMs).toBeGreaterThanOrEqual(1);
    expect(data.attempts).toHaveLength(2);

    expect(data.attempts[0]).toMatchObject({
      label: "公益站一号",
      domain: "station-one.example",
      modelName: "deepseek-v4.1-flash",
      ok: false,
      httpStatus: 429,
    });
    expect(data.attempts[0]?.error).toContain("429");

    expect(data.attempts[1]).toMatchObject({
      label: "公益站二号",
      domain: "station-two.example",
      modelName: "deepseek-v4.1-flash",
      ok: true,
      httpStatus: 200,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.auth).toBe("Bearer sk-station-one-111111");
    expect(calls[1]?.auth).toBe("Bearer sk-station-two-222222");
    expect(calls[1]?.body).toMatchObject({
      model: "deepseek-v4.1-flash",
      max_tokens: 256,
      temperature: 0.4,
      stream: false,
    });
  });

  it("supports Anthropic Messages protocol with x-api-key, anthropic-version, system extraction, and content[0].text", async () => {
    const env = buildEnv();
    let capturedUrl = "";
    let capturedHeaders: Headers | null = null;
    let capturedBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      capturedHeaders = new Headers(init?.headers);
      capturedBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;

      return new Response(
        JSON.stringify({
          id: "msg_01abc",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-5-20260901",
          content: [{ type: "text", text: "Anthropic protocol works cleanly." }],
          usage: { input_tokens: 88, output_tokens: 12 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.fetch(
      makePoolChatRequest({
        channels: [
          {
            label: "Claude 公益站",
            baseUrl: "https://claude-relay.example",
            apiKey: "sk-ant-test-key-999999",
            modelName: "claude-sonnet-5-5",
            protocol: "anthropic",
          },
        ],
        messages: [
          { role: "system", content: "You are a concise assistant." },
          { role: "user", content: "Ping?" },
        ],
        maxTokens: 512,
        temperature: 0.5,
      }),
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      reply: string;
      usedChannel: { label: string; domain: string; modelName: string; protocol: string };
      returnedModel: string | null;
      usage: { inputTokens: number | null; outputTokens: number | null };
      attempts: Array<{ ok: boolean; httpStatus: number }>;
    };

    const hdrs = capturedHeaders as Headers | null;
    expect(capturedUrl).toBe("https://claude-relay.example/v1/messages");
    expect(hdrs?.get("x-api-key")).toBe("sk-ant-test-key-999999");
    expect(hdrs?.get("anthropic-version")).toBe("2023-06-01");
    expect(hdrs?.get("authorization")).toBeNull();
    expect(capturedBody).toMatchObject({
      model: "claude-sonnet-5-5",
      system: "You are a concise assistant.",
      messages: [{ role: "user", content: "Ping?" }],
      max_tokens: 512,
      temperature: 0.5,
      stream: false,
    });

    expect(data.ok).toBe(true);
    expect(data.reply).toBe("Anthropic protocol works cleanly.");
    expect(data.usedChannel).toEqual({
      label: "Claude 公益站",
      domain: "claude-relay.example",
      modelName: "claude-sonnet-5-5",
      protocol: "anthropic",
    });
    expect(data.returnedModel).toBe("claude-sonnet-5-5-20260901");
    expect(data.usage).toEqual({ inputTokens: 88, outputTokens: 12 });
    expect(data.attempts).toHaveLength(1);
    expect(data.attempts[0]).toMatchObject({ ok: true, httpStatus: 200 });
  });

  it("blocks SSRF loopback/private/metadata targets with 403 ssrf_blocked without calling fetch", async () => {
    const env = buildEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const blockedUrls = [
      "http://127.0.0.1:8080/v1",
      "http://169.254.169.254",
      "http://169.254.169.254/latest/meta-data",
      "http://localhost:3000/v1",
      "http://10.0.0.5:8000",
    ];

    for (const badUrl of blockedUrls) {
      const res = await app.fetch(
        makePoolChatRequest({
          channels: [
            {
              label: "Public First",
              baseUrl: "https://public-station.example/v1",
              apiKey: "sk-public-123456",
              modelName: "deepseek-v4.1-flash",
            },
            {
              label: "SSRF Target",
              baseUrl: badUrl,
              apiKey: "sk-ssrf-test-123456",
              modelName: "deepseek-v4.1-flash",
            },
          ],
          messages: [{ role: "user", content: "test ssrf" }],
        }),
        env,
      );

      expect(res.status, `${badUrl} should be rejected with 403`).toBe(403);
      expect(await res.json()).toMatchObject({
        ok: false,
        error: "ssrf_blocked",
      });
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("redacts API keys (exact key, sk-*, and Bearer *) echoed by upstream errors", async () => {
    const env = buildEnv();
    const leakedKey = "sk-secret-key-123456";
    const extraBearerToken = "tok-super-secret-999888";

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          error: {
            message: `Invalid auth header Bearer ${extraBearerToken} for key ${leakedKey}`,
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.fetch(
      makePoolChatRequest({
        channels: [
          {
            label: "Leaking Relay",
            baseUrl: "https://leak.example/v1",
            apiKey: leakedKey,
            modelName: "gpt-4o-mini",
            protocol: "openai",
          },
        ],
        messages: [{ role: "user", content: "hi" }],
      }),
      env,
    );

    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(rawText).not.toContain(leakedKey);
    expect(rawText).not.toContain(extraBearerToken);

    const data = JSON.parse(rawText) as {
      ok: boolean;
      error: string;
      message: string;
      attempts: Array<{ ok: boolean; httpStatus: number; error?: string }>;
    };

    expect(data.ok).toBe(false);
    expect(data.error).toBe("all_channels_failed");
    expect(data.attempts).toHaveLength(1);
    expect(data.attempts[0]?.ok).toBe(false);
    expect(data.attempts[0]?.httpStatus).toBe(401);
    expect(data.attempts[0]?.error).toContain("[REDACTED]");
  });

  it("rejects scraper UAs (403) and enforces message/channel Zod validation (400)", async () => {
    const env = buildEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const botRes = await app.fetch(
      makePoolChatRequest(
        {
          channels: [
            {
              label: "Station",
              baseUrl: "https://relay.example",
              apiKey: "sk-valid-123456",
              modelName: "deepseek-v4.1-flash",
            },
          ],
          messages: [{ role: "user", content: "hello" }],
        },
        { "User-Agent": "curl/8.7.1" },
      ),
      env,
    );
    expect(botRes.status).toBe(403);
    expect(await botRes.json()).toMatchObject({ ok: false, error: "bot_blocked" });

    // Exceeds 16,000 total message characters (5 * 3500 = 17,500)
    const tooLongRes = await app.fetch(
      makePoolChatRequest({
        channels: [
          {
            label: "Station",
            baseUrl: "https://relay.example",
            apiKey: "sk-valid-123456",
            modelName: "deepseek-v4.1-flash",
          },
        ],
        messages: Array.from({ length: 5 }, () => ({ role: "user", content: "a".repeat(3500) })),
      }),
      env,
    );
    expect(tooLongRes.status).toBe(400);
    expect(await tooLongRes.json()).toMatchObject({ ok: false, error: "invalid_request" });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
