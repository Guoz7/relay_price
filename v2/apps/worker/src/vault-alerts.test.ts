import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import { invalidatePriceShieldCache } from "./lib/price-shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import {
  buildWebhookPayload,
  detectWebhookProvider,
  sendWebhookWithTimeout,
} from "./routes/vault-alerts.js";

interface StoredKvEntry {
  value: string;
  expirationTtl?: number;
}

function createMemoryKv(
  initial?: Record<string, string>,
  opts?: { pageSize?: number },
) {
  const store = new Map<string, StoredKvEntry>(
    Object.entries(initial ?? {}).map(([k, v]) => [k, { value: v }]),
  );
  const listCalls: Array<{ prefix: string; limit: number; cursor?: string }> = [];

  const kv = {
    async get(key: string, type?: string) {
      const entry = store.get(key);
      if (!entry) return null;
      if (type === "json") return JSON.parse(entry.value);
      return entry.value;
    },
    async put(key: string, value: string, putOpts?: { expirationTtl?: number }) {
      store.set(key, { value: String(value), expirationTtl: putOpts?.expirationTtl });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(listOpts?: { prefix?: string; limit?: number; cursor?: string }) {
      const prefix = listOpts?.prefix ?? "";
      const limit = listOpts?.limit ?? 1000;
      const cursor = listOpts?.cursor;
      listCalls.push({ prefix, limit, cursor });

      const allKeys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort();

      const start = cursor ? Number(cursor) || 0 : 0;
      const pageSize = Math.min(limit, opts?.pageSize ?? limit);
      const slice = allKeys.slice(start, start + pageSize);
      const nextOffset = start + slice.length;
      const listComplete = nextOffset >= allKeys.length;

      return {
        keys: slice.map((name) => ({ name })),
        list_complete: listComplete,
        ...(listComplete ? {} : { cursor: String(nextOffset) }),
        cacheStatus: null,
      };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;

  return { kv, store, listCalls };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeStationTuple(
  domain: string,
  name: string,
  opts?: { status?: string; isFlagged?: boolean; flagReason?: string | null; uptime30d?: number; hbStrip?: string },
) {
  const flags = (opts?.isFlagged ? 1 : 0) | 16;
  return [
    domain, // 0
    name, // 1
    "A", // 2 grade
    88, // 3 score
    1, // 4 stage
    opts?.status ?? "active", // 5 status
    flags, // 6 flags
    opts?.flagReason ?? null, // 7 flagReason
    opts?.uptime30d ?? 99.5, // 8 uptime30d
    420, // 9 medianMs
    800, // 10 p90Ms
    opts?.hbStrip ?? "111111111111111111111111111111", // 11 hbStrip
    40000, // 12 trafficRank
    365, // 13 domainAgeDays
    94, // 14 stabilityScore
    80, // 15 offPct
    60, // 16 cheaperPct
    1.0, // 17 topupPrice
    "L2+", // 18 verifLevel
    65, // 19 verifTps
    380, // 20 verifTtftMs
    0.85, // 21 verifCacheRate
    100, // 22 modelCount
    3, // 23 groupCount
    80, // 24 cacheCoverage
    15, // 25 claudeMon
    2.5, // 26 claudeIn
    12.5, // 27 claudeOut
    14, // 28 gptMon
    1.5, // 29 gptIn
    7.5, // 30 gptOut
    2.5, // 31 dsMon
    0.3, // 32 dsIn
    1.2, // 33 dsOut
    "80,80,80,80,80,80,80", // 34 dimsCompact
    "2026-12-09T00:00:00Z", // 35 fetchedAt
    "2026-12-09T00:00:00Z", // 36 updatedAt
    null, // 37 brandCluster
    0, // 38 reviewCount
    null, // 39 reviewAvg
    `https://${domain}`, // 40 serverAddress
    null, // 41 topupNote
  ];
}

function makeSnapshotAssets(): Fetcher {
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-alerts-v1",
      updatedAt: "2026-12-09T12:00:00Z",
      corpus: {
        totalIndexed: 3,
        activeGateways: 3,
        pricedStations: 3,
        totalModels: 2,
        verifiedStations: 2,
        flaggedStations: 1,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 3,
          officialInCny: 20,
          officialOutCny: 100,
          officialCacheCny: 2,
          medianMonthlyCny: 15,
        },
      ],
      families: [{ id: "claude", count: 1 }],
      adSlots: [],
      changes: [
        [201, "hike-relay.example", "Hike Relay", "claude-sonnet-5-5", "Claude Sonnet 5.5", "up", 10.0, 14.0, 40, "2026-12-09T11:00:00Z"],
        [202, "drop-relay.example", "Drop Relay", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "down", 2.0, 1.0, -50, "2026-12-09T11:30:00Z"],
      ],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("hike-relay.example", "Hike Relay"),
        makeStationTuple("drop-relay.example", "Drop Relay"),
        makeStationTuple("flagged-relay.example", "Flagged Relay", {
          isFlagged: true,
          flagReason: "异常扣费与掉线频繁",
          uptime30d: 72,
        }),
      ],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function makeDummyDb(): D1Database {
  const err = new Error("D1_ERROR: unused in KV/snapshot tests");
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw err;
        },
        async all() {
          throw err;
        },
        async run() {
          throw err;
        },
      };
    },
  } as unknown as D1Database;
}

function buildTestEnv(
  kv: KVNamespace,
  overrides: Partial<Env> = {},
): Env {
  return {
    DB: makeDummyDb(),
    AUTH_KV: kv,
    ASSETS: makeSnapshotAssets(),
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    CRON_SECRET: "test-cron-secret-abcdef123456",
    ...overrides,
  };
}

describe("Webhook provider detection & card formatting", () => {
  it("detects Feishu/Lark, WeCom, DingTalk, and generic webhook hosts", () => {
    expect(detectWebhookProvider("https://open.feishu.cn/open-apis/bot/v2/hook/abc")).toBe("feishu");
    expect(detectWebhookProvider("https://open.larksuite.com/open-apis/bot/v2/hook/abc")).toBe("feishu");
    expect(detectWebhookProvider("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xyz")).toBe("wecom");
    expect(detectWebhookProvider("https://oapi.dingtalk.com/robot/send?access_token=123")).toBe("dingtalk");
    expect(detectWebhookProvider("https://hooks.example.org/webhook?hint=open.feishu.cn")).toBe("generic");
  });

  it("builds valid protocol payloads for each webhook provider", () => {
    const input = {
      title: "Vault 涨价预警",
      lines: ["站点 A 暗中涨价 +40%", "建议切回备用通道"],
      actionUrl: "https://agentied.work/verify",
    };

    const feishu = buildWebhookPayload("feishu", input) as {
      msg_type: string;
      card: { header: { title: { content: string } }; elements: Array<{ content?: string; actions?: Array<{ url: string }> }> };
    };
    expect(feishu.msg_type).toBe("interactive");
    expect(feishu.card.header.title.content).toBe("Vault 涨价预警");
    expect(feishu.card.elements[0]?.content).toContain("暗中涨价 +40%");
    expect(feishu.card.elements[1]?.actions?.[0]?.url).toBe("https://agentied.work/verify");

    const wecom = buildWebhookPayload("wecom", input) as { msgtype: string; markdown: { content: string } };
    expect(wecom.msgtype).toBe("markdown");
    expect(wecom.markdown.content).toContain("### Vault 涨价预警");
    expect(wecom.markdown.content).toContain("https://agentied.work/verify");

    const dingtalk = buildWebhookPayload("dingtalk", input) as {
      msgtype: string;
      markdown: { title: string; text: string };
    };
    expect(dingtalk.msgtype).toBe("markdown");
    expect(dingtalk.markdown.title).toBe("Vault 涨价预警");
    expect(dingtalk.markdown.text).toContain("暗中涨价 +40%");

    const generic = buildWebhookPayload("generic", { ...input, event: "vault_alert" });
    expect(generic).toMatchObject({
      event: "vault_alert",
      title: "Vault 涨价预警",
      lines: ["站点 A 暗中涨价 +40%", "建议切回备用通道"],
      actionUrl: "https://agentied.work/verify",
    });
    expect(typeof generic.timestamp).toBe("string");
  });

  it("rejects SSRF private hosts and HTTP redirects in sendWebhookWithTimeout", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const ssrfRes = await sendWebhookWithTimeout("https://127.0.0.1/hook", { hello: 1 });
    expect(ssrfRes.delivered).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1/internal" } }),
    );
    const redirRes = await sendWebhookWithTimeout("https://open.feishu.cn/open-apis/bot/v2/hook/abc", { msg_type: "text" });
    expect(redirRes.delivered).toBe(false);
    expect(redirRes.httpStatus).toBe(302);
  });
});

describe("POST /api/v1/vault/alerts/test", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces auth, blocks 127.0.0.1 SSRF (400), sends real test card (200), falls back to saved URL, and rate limits 4th call (429)", async () => {
    const userToken = "a".repeat(64);
    const tokenHash = await sha256Hex(userToken);
    const future = new Date(Date.now() + 3_600_000).toISOString();

    const { kv, store } = createMemoryKv({
      [`s:${tokenHash}`]: JSON.stringify({ username: "pro@example.com", expires_at: future }),
      [`alert:pref:v1:pro@example.com`]: JSON.stringify({
        enabled: true,
        email: "pro@example.com",
        hikeThresholdPct: 10,
        notifyOutage: true,
        notifyPriceDrop: true,
        webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=saved-wecom",
        watchedDomains: ["hike-relay.example"],
        updatedAt: "2026-12-09T00:00:00Z",
      }),
    });
    const env = buildTestEnv(kv);

    // 1) Unauthenticated -> 401
    const unauth = await app.request(
      "https://agentied.work/api/v1/vault/alerts/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test" }),
      },
      env,
    );
    expect(unauth.status).toBe(401);

    // 2) SSRF 127.0.0.1 & http:// -> 400 (and must NOT consume hourly test quota)
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const badUrl of [
      "https://127.0.0.1/hook",
      "https://192.168.1.5/hook",
      "http://open.feishu.cn/open-apis/bot/v2/hook/insecure",
    ]) {
      const badRes = await app.request(
        "https://agentied.work/api/v1/vault/alerts/test",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
          body: JSON.stringify({ webhookUrl: badUrl }),
        },
        env,
      );
      expect(badRes.status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3) 1st valid test -> explicit Feishu URL
    const sentPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      sentPayloads.push({ url, body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown> });
      return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200 });
    });

    const test1 = await app.request(
      "https://agentied.work/api/v1/vault/alerts/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify({ webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/demo-1" }),
      },
      env,
    );
    expect(test1.status).toBe(200);
    const json1 = (await test1.json()) as {
      ok: boolean;
      delivered: boolean;
      provider: string;
      httpStatus: number;
      message: string;
    };
    expect(json1).toMatchObject({
      ok: true,
      delivered: true,
      provider: "feishu",
      httpStatus: 200,
    });
    expect(json1.message).toContain("飞书机器人");
    expect(JSON.stringify(sentPayloads[0]?.body)).toContain("https://agentied.work/verify");
    expect(JSON.stringify(sentPayloads[0]?.body)).toContain("暗中涨价");

    // 4) 2nd valid test -> omits webhookUrl, reads saved WeCom URL from KV
    const test2 = await app.request(
      "https://agentied.work/api/v1/vault/alerts/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(test2.status).toBe(200);
    const json2 = (await test2.json()) as { provider: string; delivered: boolean };
    expect(json2.provider).toBe("wecom");
    expect(json2.delivered).toBe(true);
    expect(sentPayloads[1]?.url).toBe("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=saved-wecom");
    expect(sentPayloads[1]?.body.msgtype).toBe("markdown");

    // 5) 3rd valid test -> provider returns errcode != 0 on HTTP 200 -> 502 delivered: false
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ errcode: 310000, errmsg: "keywords not in content" }), { status: 200 }),
    );
    const test3 = await app.request(
      "https://agentied.work/api/v1/vault/alerts/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify({ webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc" }),
      },
      env,
    );
    expect(test3.status).toBe(502);
    const json3 = (await test3.json()) as { ok: boolean; delivered: boolean; provider: string; error?: string };
    expect(json3.ok).toBe(false);
    expect(json3.delivered).toBe(false);
    expect(json3.provider).toBe("dingtalk");
    expect(json3.error).toContain("keywords not in content");

    // Verify hourly rate-limit KV key has TTL 3600s
    const rlEntries = Array.from(store.entries()).filter(([k]) => k.startsWith("alert:test_rl:v1:pro@example.com:"));
    expect(rlEntries).toHaveLength(1);
    expect(rlEntries[0]?.[1].value).toBe("3");
    expect(rlEntries[0]?.[1].expirationTtl).toBe(3600);

    // 6) 4th test in the same hour -> 429 rate limited
    const test4 = await app.request(
      "https://agentied.work/api/v1/vault/alerts/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify({ webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/demo-1" }),
      },
      env,
    );
    expect(test4.status).toBe(429);
    expect(await test4.json()).toMatchObject({ ok: false, delivered: false, error: "rate_limited" });
  });
});

describe("POST /api/v1/internal/alerts/dispatch", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 503 when CRON_SECRET is missing and 401 when Bearer token does not match", async () => {
    const { kv } = createMemoryKv();

    const noSecretEnv = buildTestEnv(kv, { CRON_SECRET: undefined });
    const res503 = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer anything" } },
      noSecretEnv,
    );
    expect(res503.status).toBe(503);
    expect(await res503.json()).toMatchObject({ ok: false, error: "cron_secret_not_configured" });

    const validEnv = buildTestEnv(kv);
    const resNoAuth = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST" },
      validEnv,
    );
    expect(resNoAuth.status).toBe(401);

    const resWrongAuth = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer wrong-secret" } },
      validEnv,
    );
    expect(resWrongAuth.status).toBe(401);
  });

  it("traverses multi-page KV cursor, dispatches to every enabled webhook user regardless of subscription, formats Feishu/WeCom/DingTalk cards, and deduplicates for 24h", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    const { kv, store, listCalls } = createMemoryKv(
      {
        // No subscription record at all -> still dispatches (alerts are free for every logged-in user)
        "alert:pref:v1:free@example.com": JSON.stringify({
          enabled: true,
          email: "free@example.com",
          hikeThresholdPct: 10,
          notifyOutage: true,
          notifyPriceDrop: true,
          webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/free-should-send",
          watchedDomains: ["hike-relay.example"],
          updatedAt: "2026-12-09T00:00:00Z",
        }),
        // Expired legacy subscription -> still dispatches (subscription no longer gates cron dispatch)
        "alert:pref:v1:expired@example.com": JSON.stringify({
          enabled: true,
          email: "expired@example.com",
          hikeThresholdPct: 10,
          notifyOutage: true,
          notifyPriceDrop: true,
          webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/expired-should-send",
          watchedDomains: ["hike-relay.example"],
          updatedAt: "2026-12-09T00:00:00Z",
        }),
        "sub:user:v1:expired@example.com": JSON.stringify({
          username: "expired@example.com",
          plan: "pro",
          status: "active",
          activatedAt: "2026-11-01T00:00:00Z",
          expiresAt: past,
          source: "code",
        }),
        // Pro user 1 (Feishu, via sub:user:v1) -> hike + outage
        "alert:pref:v1:pro1@example.com": JSON.stringify({
          enabled: true,
          email: "pro1@example.com",
          hikeThresholdPct: 10,
          notifyOutage: true,
          notifyPriceDrop: false,
          webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/pro1",
          watchedDomains: ["hike-relay.example", "flagged-relay.example", "drop-relay.example"],
          updatedAt: "2026-12-09T00:00:00Z",
        }),
        "sub:user:v1:pro1@example.com": JSON.stringify({
          username: "pro1@example.com",
          plan: "pro",
          status: "active",
          activatedAt: "2026-12-01T00:00:00Z",
          expiresAt: future,
          source: "code",
        }),
        // Pro user 2 (WeCom, via sub:user:v1, opted into price_drop)
        "alert:pref:v1:pro2@example.com": JSON.stringify({
          enabled: true,
          email: "pro2@example.com",
          hikeThresholdPct: 10,
          notifyOutage: true,
          notifyPriceDrop: true,
          webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=pro2",
          watchedDomains: ["drop-relay.example"],
          updatedAt: "2026-12-09T00:00:00Z",
        }),
        "sub:user:v1:pro2@example.com": JSON.stringify({
          username: "pro2@example.com",
          plan: "pro",
          status: "active",
          activatedAt: "2026-12-01T00:00:00Z",
          expiresAt: future,
          source: "code",
        }),
        // User 3 (DingTalk, no subscription record at all)
        "alert:pref:v1:admin@agentied.work": JSON.stringify({
          enabled: true,
          email: "admin@agentied.work",
          hikeThresholdPct: 10,
          notifyOutage: true,
          notifyPriceDrop: false,
          webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=admin3",
          watchedDomains: ["hike-relay.example"],
          updatedAt: "2026-12-09T00:00:00Z",
        }),
      },
      { pageSize: 2 }, // Force 3 KV list pages across 5 pref keys!
    );

    const env = buildTestEnv(kv);
    const deliveredHooks: Array<{ url: string; payload: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      deliveredHooks.push({
        url,
        payload: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ code: 0, errcode: 0 }), { status: 200 });
    });

    // Run #1
    const res1 = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer test-cron-secret-abcdef123456" } },
      env,
    );
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      ok: boolean;
      scannedUsers: number;
      eligibleProUsers: number;
      sentUsers: number;
      failedUsers: number;
      skippedDedup: number;
      deferredUsers: number;
      alertsDispatched: number;
    };

    // Multi-page KV cursor pagination verified (5 keys / pageSize 2 => 3 calls)
    expect(listCalls).toHaveLength(3);
    expect(listCalls[0]?.cursor).toBeUndefined();
    expect(listCalls[1]?.cursor).toBe("2");
    expect(listCalls[2]?.cursor).toBe("4");

    expect(json1).toEqual({
      ok: true,
      scannedUsers: 5,
      eligibleProUsers: 5,
      sentUsers: 5,
      failedUsers: 0,
      skippedDedup: 0,
      deferredUsers: 0,
      // free: hike = 1
      // expired: hike = 1
      // pro1: hike + flagged (drop excluded because notifyPriceDrop=false) = 2
      // pro2: drop = 1
      // admin: hike = 1
      alertsDispatched: 6,
    });

    // Subscription no longer gates dispatch: no-subscription & expired-subscription users ARE contacted
    const urlsSent = deliveredHooks.map((h) => h.url);
    expect(urlsSent).toContain("https://open.feishu.cn/open-apis/bot/v2/hook/free-should-send");
    expect(urlsSent).toContain("https://open.feishu.cn/open-apis/bot/v2/hook/expired-should-send");

    const feishuHook = deliveredHooks.find((h) => h.url.endsWith("/hook/pro1"))!;
    expect(feishuHook.payload.msg_type).toBe("interactive");
    expect(JSON.stringify(feishuHook.payload)).toContain("Hike Relay");
    expect(JSON.stringify(feishuHook.payload)).toContain("Flagged Relay");
    expect(JSON.stringify(feishuHook.payload)).not.toContain("Drop Relay");

    const wecomHook = deliveredHooks.find((h) => h.url.includes("qyapi.weixin.qq.com"))!;
    expect(wecomHook.payload.msgtype).toBe("markdown");
    expect(JSON.stringify(wecomHook.payload)).toContain("Drop Relay");

    const dingHook = deliveredHooks.find((h) => h.url.includes("oapi.dingtalk.com"))!;
    expect(dingHook.payload.msgtype).toBe("markdown");
    expect(JSON.stringify(dingHook.payload)).toContain("Hike Relay");

    // Check 24h TTL on idempotency keys + dispatch summary key
    const sentKeys = Array.from(store.entries()).filter(([k]) => k.startsWith("alert:sent:v1:"));
    expect(sentKeys).toHaveLength(6);
    for (const [, entry] of sentKeys) {
      expect(entry.expirationTtl).toBe(86400);
    }
    const lastSummary = JSON.parse(store.get("alert:dispatch:last")!.value) as {
      sentUsers: number;
      alertsDispatched: number;
    };
    expect(lastSummary.sentUsers).toBe(5);
    expect(lastSummary.alertsDispatched).toBe(6);

    // Run #2 immediately after: 24h idempotent deduplication skips everything
    deliveredHooks.length = 0;
    const res2 = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer test-cron-secret-abcdef123456" } },
      env,
    );
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as typeof json1;
    expect(json2).toEqual({
      ok: true,
      scannedUsers: 5,
      eligibleProUsers: 5,
      sentUsers: 0,
      failedUsers: 0,
      skippedDedup: 6,
      deferredUsers: 0,
      alertsDispatched: 0,
    });
    expect(deliveredHooks).toHaveLength(0);
  });

  it("caps single dispatch at 40 concurrent webhooks (deferredUsers) and does not mark failed webhooks as sent", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 42; i++) {
      const idx = String(i).padStart(2, "0");
      const uname = `pro${idx}@example.com`;
      initial[`alert:pref:v1:${uname}`] = JSON.stringify({
        enabled: true,
        email: uname,
        hikeThresholdPct: 10,
        notifyOutage: true,
        notifyPriceDrop: false,
        webhookUrl: `https://hooks.example.com/u/${idx}`,
        watchedDomains: ["hike-relay.example"],
        updatedAt: "2026-12-09T00:00:00Z",
      });
      initial[`sub:user:v1:${uname}`] = JSON.stringify({
        username: uname,
        plan: "pro",
        status: "active",
        activatedAt: "2026-12-01T00:00:00Z",
        expiresAt: future,
        source: "code",
      });
    }

    const { kv, store } = createMemoryKv(initial, { pageSize: 20 });
    const env = buildTestEnv(kv);

    let fetchCount = 0;
    let failUser01 = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      fetchCount++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      // Simulate failure for pro01 in Run 1 so its idempotency key must NOT be written
      if (failUser01 && url.endsWith("/u/01")) {
        return new Response("upstream error", { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // Run 1: sends 40, fails 1 (pro01), defers 2 (pro41, pro42)
    const run1 = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer test-cron-secret-abcdef123456" } },
      env,
    );
    expect(run1.status).toBe(200);
    const j1 = (await run1.json()) as {
      scannedUsers: number;
      eligibleProUsers: number;
      sentUsers: number;
      failedUsers: number;
      deferredUsers: number;
      alertsDispatched: number;
    };
    expect(fetchCount).toBe(40);
    expect(j1).toMatchObject({
      scannedUsers: 42,
      eligibleProUsers: 42,
      sentUsers: 39,
      failedUsers: 1,
      deferredUsers: 2,
      alertsDispatched: 39,
    });
    expect(store.has("alert:sent:v1:pro01@example.com:up:201")).toBe(false);
    expect(store.has("alert:sent:v1:pro02@example.com:up:201")).toBe(true);

    // Run 2: pro02..pro40 are deduped (39), pro01 retries and succeeds + pro41 & pro42 now dispatch (3 total)
    fetchCount = 0;
    failUser01 = false;
    const run2 = await app.request(
      "https://agentied.work/api/v1/internal/alerts/dispatch",
      { method: "POST", headers: { Authorization: "Bearer test-cron-secret-abcdef123456" } },
      env,
    );
    expect(run2.status).toBe(200);
    const j2 = (await run2.json()) as {
      sentUsers: number;
      failedUsers: number;
      skippedDedup: number;
      deferredUsers: number;
      alertsDispatched: number;
    };
    expect(fetchCount).toBe(3);
    expect(j2).toMatchObject({
      sentUsers: 3,
      failedUsers: 0,
      skippedDedup: 39,
      deferredUsers: 0,
      alertsDispatched: 3,
    });
  });
});


describe("Vault alerts: free for every logged-in user (check / prefs)", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setup() {
    const userToken = "c".repeat(64);
    const tokenHash = await sha256Hex(userToken);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { kv, store } = createMemoryKv({
      [`s:${tokenHash}`]: JSON.stringify({ username: "member@example.com", expires_at: future }),
    });
    return { userToken, kv, store, env: buildTestEnv(kv) };
  }

  const putPrefs = (env: Env, userToken: string, body: Record<string, unknown>) =>
    app.request(
      "https://agentied.work/api/v1/vault/alerts/prefs",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify(body),
      },
      env,
    );

  it("/check requires login, then returns the full alert list (isMember, no truncation) for any logged-in user", async () => {
    const { userToken, env } = await setup();
    const payload = {
      items: [{ domain: "hike-relay.example" }, { domain: "drop-relay.example" }, { domain: "flagged-relay.example" }],
      thresholdPct: 10,
    };

    const unauth = await app.request(
      "https://agentied.work/api/v1/vault/alerts/check",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
      env,
    );
    expect(unauth.status).toBe(401);

    const res = await app.request(
      "https://agentied.work/api/v1/vault/alerts/check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      isMember: boolean;
      isSubscriber: boolean;
      truncatedCount: number;
      counts: { total: number };
      alerts: unknown[];
    };
    expect(json.ok).toBe(true);
    expect(json.isMember).toBe(true);
    expect(json.isSubscriber).toBe(true);
    expect(json.truncatedCount).toBe(0);
    expect(json.counts.total).toBeGreaterThanOrEqual(3);
    expect(json.alerts).toHaveLength(json.counts.total);
  });

  it("GET /prefs reports isMember + maxWatchedDomains 50; PUT caps watched domains at 50", async () => {
    const { userToken, env, store } = await setup();

    const getRes = await app.request(
      "https://agentied.work/api/v1/vault/alerts/prefs",
      { method: "GET", headers: { "X-RP-Auth": userToken } },
      env,
    );
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({ ok: true, isMember: true, isSubscriber: true, maxWatchedDomains: 50 });

    const many = Array.from({ length: 80 }, (_, i) => `relay-${i}.example`);
    const putRes = await putPrefs(env, userToken, {
      enabled: true,
      email: "member@example.com",
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/member",
      watchedDomains: many,
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { ok: boolean; prefs: { watchedDomains: string[] } };
    expect(putJson.ok).toBe(true);
    expect(putJson.prefs.watchedDomains).toHaveLength(50);
    expect(putJson.prefs.watchedDomains[0]).toBe("relay-0.example");
    const saved = JSON.parse(store.get("alert:pref:v1:member@example.com")!.value) as { watchedDomains: string[] };
    expect(saved.watchedDomains).toHaveLength(50);
  });

  it("PUT /prefs rate limits saves to 20 per user per hour (21st -> 429 rate_limited)", async () => {
    const { userToken, env } = await setup();
    for (let i = 1; i <= 20; i++) {
      const ok = await putPrefs(env, userToken, { enabled: false, watchedDomains: ["hike-relay.example"] });
      expect(ok.status).toBe(200);
    }
    const limited = await putPrefs(env, userToken, { enabled: false, watchedDomains: ["hike-relay.example"] });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("blocks non-https, localhost, private (10.x) and cloud-metadata (169.254.169.254) webhook URLs on both save and test", async () => {
    const { userToken, env, store } = await setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const badUrls = [
      "http://open.feishu.cn/open-apis/bot/v2/hook/insecure",
      "https://localhost/hook",
      "https://10.0.0.8/hook",
      "https://169.254.169.254/latest/meta-data/",
    ];

    for (const badUrl of badUrls) {
      const saveRes = await putPrefs(env, userToken, {
        enabled: true,
        webhookUrl: badUrl,
        watchedDomains: ["hike-relay.example"],
      });
      expect(saveRes.status).toBe(400);
      expect(await saveRes.json()).toMatchObject({ ok: false });

      const testRes = await app.request(
        "https://agentied.work/api/v1/vault/alerts/test",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": userToken },
          body: JSON.stringify({ webhookUrl: badUrl }),
        },
        env,
      );
      expect(testRes.status).toBe(400);
      expect(await testRes.json()).toMatchObject({ ok: false, delivered: false });
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(store.has("alert:pref:v1:member@example.com")).toBe(false);
  });
});
