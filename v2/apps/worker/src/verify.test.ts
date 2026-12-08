import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import app from "./index.js";
import { dispatchWelfareRadarWebhook } from "./routes/verify.js";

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
