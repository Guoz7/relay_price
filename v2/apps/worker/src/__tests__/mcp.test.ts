import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { invalidatePartnerCache, PARTNER_REGISTRY_KV_KEY } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  FREE_SHOWCASE_MAX,
  MCP_POLICY_KV_KEY,
  resetMcpCachesForTests,
} from "../routes/mcp.js";

const ORIGIN = "https://agentied.work";

function makeKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
    async get(key: string, type?: string) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function buildStationRow(opts: {
  domain: string;
  name?: string;
  score?: number;
  status?: string;
  isFlagged?: boolean;
  hasFree?: boolean;
  hasAnthropic?: boolean;
  uptime30d?: number;
  medianMs?: number;
  offPct?: number;
  dsMon?: number | null;
  claudeMon?: number | null;
  gptMon?: number | null;
  modelCount?: number;
}): unknown[] {
  let flags = 0;
  if (opts.isFlagged) flags |= 1;
  if (opts.hasFree) flags |= 2;
  if (opts.hasAnthropic) flags |= 16;
  const r: unknown[] = new Array(42).fill(null);
  r[0] = opts.domain;
  r[1] = opts.name ?? opts.domain;
  r[2] = "A";
  r[3] = opts.score ?? 85;
  r[4] = 2;
  r[5] = opts.status ?? "active";
  r[6] = flags;
  r[7] = opts.isFlagged ? "suspect" : null;
  r[8] = opts.uptime30d ?? 99.2;
  r[9] = opts.medianMs ?? 480;
  r[10] = 900;
  r[11] = "111111111111";
  r[12] = 50000;
  r[13] = 400;
  r[14] = 95;
  r[15] = opts.offPct ?? 35;
  r[16] = 65;
  r[17] = 1;
  r[18] = "L2+";
  r[22] = opts.modelCount ?? 40;
  r[23] = 2;
  r[25] = opts.claudeMon ?? null;
  r[28] = opts.gptMon ?? null;
  r[31] = opts.dsMon ?? null;
  r[34] = "90,90,90,90,90,90,90";
  r[35] = "2026-12-28T10:00:00Z";
  r[36] = "2026-12-28T10:00:00Z";
  return r;
}

function makeFixtureEnv(kv: KVNamespace) {
  // Build 25 free stations + 20 paid stations + 1 flagged + 1 cold station
  const rows: unknown[][] = [];
  for (let i = 1; i <= 25; i++) {
    rows.push(
      buildStationRow({
        domain: i === 2 ? "ai.factory.pub" : `secretfree${String(i).padStart(2, "0")}.example.com`,
        // Deliberately test name == domain AND name == root domain ("Factory.pub" for "ai.factory.pub")
        name: i === 1 ? "secretfree01.example.com" : i === 2 ? "Factory.pub" : `FreeStation ${i}`,
        score: 98 - i,
        hasFree: true,
        hasAnthropic: i <= 6,
        uptime30d: 99 - i * 0.1,
        medianMs: 300 + i * 20,
        dsMon: 25 + i,
        claudeMon: i <= 6 ? 90 + i : null,
        gptMon: 65 + i,
      }),
    );
  }
  // Bait/extreme-low-risk paid station (dsMon = 0.13 << median 30) that MUST be excluded from estimate_lazy_api_cost!
  rows.push(
    buildStationRow({
      domain: "bait-cheap.example.net",
      name: "BaitCheap",
      score: 99,
      hasFree: false,
      hasAnthropic: true,
      uptime30d: 99.9,
      offPct: 40,
      dsMon: 0.13,
      claudeMon: 0.64,
      gptMon: 0.26,
    }),
  );
  for (let i = 1; i <= 20; i++) {
    rows.push(
      buildStationRow({
        domain: `paidrelay${String(i).padStart(2, "0")}.example.net`,
        name: `PaidRelay ${i}`,
        score: 95 - i,
        hasFree: false,
        hasAnthropic: true,
        uptime30d: 99.5,
        medianMs: 400 + i * 10,
        offPct: 40,
        dsMon: 15 + i * 2,
        claudeMon: 60 + i * 5,
        gptMon: 45 + i * 4,
      }),
    );
  }
  rows.push(
    buildStationRow({
      domain: "risky-scam.example.org",
      name: "RiskyScam",
      score: 20,
      isFlagged: true,
      hasFree: true,
      uptime30d: 60,
      offPct: 2,
      dsMon: 1,
    }),
  );
  rows.push(
    buildStationRow({
      domain: "cold-niche-99.example.org",
      name: "ColdNiche99",
      score: 50,
      hasFree: false,
      uptime30d: 92,
      dsMon: 99,
    }),
  );

  const coreSnap = {
    schema: 1,
    dataVersion: "test-v20261228",
    updatedAt: "2026-12-28T10:00:00Z",
    corpus: {
      totalIndexed: rows.length,
      activeGateways: rows.length,
      pricedStations: rows.length,
      totalModels: 200,
      verifiedStations: 10,
      flaggedStations: 1,
      freeStations: 25,
    },
    flagships: [
      {
        slug: "deepseek-v4.1-flash",
        canonical: "deepseek-v4.1-flash",
        displayName: "DeepSeek V4.1 Flash",
        family: "deepseek",
        stationCount: 20,
        officialInCny: 2,
        officialOutCny: 8,
        officialCacheCny: 0.2,
        medianMonthlyCny: 30,
      },
      {
        slug: "claude-sonnet-5-5",
        canonical: "claude-sonnet-5-5",
        displayName: "Claude Sonnet 5.5",
        family: "claude",
        stationCount: 20,
        officialInCny: 20,
        officialOutCny: 100,
        officialCacheCny: 2,
        medianMonthlyCny: 120,
      },
      {
        slug: "gpt-6.2-sol",
        canonical: "gpt-6.2-sol",
        displayName: "GPT 6.2 Sol",
        family: "gpt",
        stationCount: 20,
        officialInCny: 15,
        officialOutCny: 60,
        officialCacheCny: 1.5,
        medianMonthlyCny: 90,
      },
    ],
    families: [],
    adSlots: [],
    changes: [[1, "cold-niche-99.example.org", "ColdNiche99", "deepseek-v4.1-flash", "up", "standard", 10, 20, 100, "2026-12-27T00:00:00Z"]],
    verifications: {},
  };

  // Evidence stations fixture containing raw secret notice text that MUST NOT be dumped by MCP
  const evidenceJson = {
    schema: 1,
    stations: {
      "secretfree01.example.com": {
        featureFlags: 1 | 2 | 4,
        registrationEnabled: true,
        emailVerify: false,
        turnstile: false,
        oauthProviders: ["GitHub", "LinuxDO"],
        checkinEnabled: true,
        noticeExcerpt: "注册送 ¥50 体验金！RAW_INTERNAL_NOTICE_SECRET_DO_NOT_DUMP",
      },
      "cold-niche-99.example.org": {
        featureFlags: 1,
        registrationEnabled: false,
        emailVerify: true,
        turnstile: true,
        oauthProviders: [],
        checkinEnabled: false,
        noticeExcerpt: "COLD_RAW_NOTICE_SHOULD_NEVER_LEAK",
      },
    },
  };

  const unusedDb = {
    prepare() {
      throw new Error("D1 MUST NOT BE CALLED BY /mcp");
    },
  } as unknown as D1Database;

  const assets = {
    async fetch(req: Request | string) {
      const u = typeof req === "string" ? new URL(req) : new URL(req.url);
      if (u.pathname.endsWith("/core.json")) {
        return new Response(JSON.stringify(coreSnap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.pathname.endsWith("/stations.json")) {
        return new Response(JSON.stringify({ schema: 1, rows }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.pathname.endsWith("/evidence-stations.json")) {
        return new Response(JSON.stringify(evidenceJson), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;

  return {
    DB: unusedDb,
    AUTH_KV: kv,
    ASSETS: assets,
    SHIELD_SECRET: "mcp-security-test-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
  } as Env;
}

async function rpcCall(
  env: Env,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.42",
        ...headers,
      },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    env,
  );
}

beforeEach(() => {
  resetMcpCachesForTests();
  resetSnapshotCacheForTests();
  resetCurationCacheForTests();
  invalidatePartnerCache();
  invalidatePriceShieldCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hardened public /mcp endpoint (Streamable HTTP + 4 anti-theft locks)", () => {
  it("handles GET browser redirect, SSE 405, discovery JSON, initialize, notification, and strict tool schemas", async () => {
    const { kv } = makeKv();
    const env = makeFixtureEnv(kv);

    const htmlRes = await app.fetch(
      new Request(`${ORIGIN}/mcp`, { headers: { Accept: "text/html" } }),
      env,
    );
    expect(htmlRes.status).toBe(302);
    expect(htmlRes.headers.get("location")).toBe("/free#mcp");

    const sseRes = await app.fetch(
      new Request(`${ORIGIN}/mcp`, { headers: { Accept: "text/event-stream" } }),
      env,
    );
    expect(sseRes.status).toBe(405);

    const discRes = await app.fetch(
      new Request(`${ORIGIN}/mcp`, { headers: { Accept: "application/json" } }),
      env,
    );
    expect(discRes.status).toBe(200);
    const disc = (await discRes.json()) as { ok: boolean; tools: Array<{ name: string }> };
    expect(disc.ok).toBe(true);
    expect(disc.tools.map((t) => t.name)).toEqual([
      "recommend_lazy_free_pack",
      "check_station_health",
      "estimate_lazy_api_cost",
    ]);

    const initRes = await rpcCall(env, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "qwen-go", version: "1.0" } },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("Mcp-Session-Id")).toMatch(/^rpmcp_/);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("relayprice-mcp");

    const notifRes = await rpcCall(env, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notifRes.status).toBe(202);

    // Supports bounded JSON-RPC 2.0 batching (<= 5 items; notifications produce no response), rejects > 5 or > 8KB UTF-8
    const smallBatchRes = await rpcCall(env, [
      { jsonrpc: "2.0", id: "b1", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    expect(smallBatchRes.status).toBe(200);
    const smallBatchJson = (await smallBatchRes.json()) as Array<{ id: string }>;
    expect(smallBatchJson).toHaveLength(1);
    expect(smallBatchJson[0]!.id).toBe("b1");

    const oversizeBatchRes = await rpcCall(
      env,
      Array.from({ length: 6 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })),
    );
    expect(oversizeBatchRes.status).toBe(400);

    // Multi-byte UTF-8 payload > 8KB bytes (even with < 8192 UTF-16 code units!) is rejected 413
    const multibyteBigRes = await rpcCall(env, "中".repeat(3000));
    expect(multibyteBigRes.status).toBe(413);

    // DELETE /mcp returns 405 per stateless 2025-03-26 spec
    const delRes = await app.fetch(new Request(`${ORIGIN}/mcp`, { method: "DELETE" }), env);
    expect(delRes.status).toBe(405);

    // Invalid tool arguments return JSON-RPC -32602 instead of silently falling back to wrong model/flags
    const badArgsRes = await rpcCall(env, {
      jsonrpc: "2.0",
      id: "bad-1",
      method: "tools/call",
      params: {
        name: "estimate_lazy_api_cost",
        arguments: { model: "gpt", usage_tier: "typo_tier", need_invoice: true },
      },
    });
    expect(badArgsRes.status).toBe(400);
    const badArgsJson = (await badArgsRes.json()) as { error: { code: number } };
    expect(badArgsJson.error.code).toBe(-32602);

    // Spoofed URL path containing official domain MUST NOT be treated as official welfare station
    const spoofRes = await rpcCall(env, {
      jsonrpc: "2.0",
      id: "spoof-1",
      method: "tools/call",
      params: {
        name: "check_station_health",
        arguments: { query: "https://evil.example/free.agentied.top" },
      },
    });
    const spoofJson = (await spoofRes.json()) as { result: { structuredContent: { isOfficialFallback?: boolean; verdict: string } } };
    expect(spoofJson.result.structuredContent.isOfficialFallback).not.toBe(true);
    expect(spoofJson.result.structuredContent.verdict).toBe("not_found");
  });

  it("Lock #1 & #2: recommend_lazy_free_pack masks all 3rd-party domains, caps showcase pool, and uses 0 D1 reads", async () => {
    const { kv } = makeKv();
    const env = makeFixtureEnv(kv);

    const seenDetailUrls = new Set<string>();
    for (const client of ["claude_code", "cursor", "cherry_studio", "other"] as const) {
      for (const model of ["deepseek", "claude", "gpt", "gemini"] as const) {
        const res = await rpcCall(
          env,
          {
            jsonrpc: "2.0",
            id: `${client}-${model}`,
            method: "tools/call",
            params: {
              name: "recommend_lazy_free_pack",
              arguments: { client, model, prefer_checkin: true },
            },
          },
          { "Mcp-Session-Id": `sid-${client}-${model}` },
        );
        expect(res.status).toBe(200);
        const raw = await res.text();

        // ZERO plaintext third-party domains anywhere in payload (even when name == domain or name == root domain!)
        expect(raw).not.toMatch(/secretfree\d+\.example\.com/i);
        expect(raw).not.toMatch(/factory\.pub/i);
        expect(raw).not.toMatch(/paidrelay\d+\.example\.net/i);
        expect(raw).not.toContain("RAW_INTERNAL_NOTICE_SECRET_DO_NOT_DUMP");
        // Official fallback is explicitly present & clearly labeled
        expect(raw).toContain("free.agentied.top");
        expect(raw).toContain("官方公益保底");

        const parsed = JSON.parse(raw) as {
          result: {
            structuredContent: {
              thirdPartyPicks: Array<{ detailUrl: string; domainMasked: string; supportsAnthropic: boolean }>;
            };
          };
        };
        expect(parsed.result.structuredContent.thirdPartyPicks.length).toBeLessThanOrEqual(2);
        for (const p of parsed.result.structuredContent.thirdPartyPicks) {
          expect(p.detailUrl).toMatch(/^https:\/\/agentied\.work\/s\/rp_/);
          expect(p.domainMasked).toContain("***");
          if (client === "claude_code") {
            expect(p.supportsAnthropic).toBe(true);
          }
          seenDetailUrls.add(p.detailUrl);
        }
      }
    }

    // Total distinct free stations exposed across ALL enum combinations stays well within showcase cap
    expect(seenDetailUrls.size).toBeGreaterThan(0);
    expect(seenDetailUrls.size).toBeLessThanOrEqual(FREE_SHOWCASE_MAX);
  });

  it("Lock #3: check_station_health blocks API keys, downsamples fields, flags risky sites, and enforces enumeration cap", async () => {
    const { kv } = makeKv();
    const env = makeFixtureEnv(kv);

    // 1. Secret key rejection
    const keyRes = await rpcCall(
      env,
      {
        jsonrpc: "2.0",
        id: "k1",
        method: "tools/call",
        params: {
          name: "check_station_health",
          arguments: { query: "sk-proj-1234567890abcdef1234567890" },
        },
      },
      { "Mcp-Session-Id": "sid-check-1" },
    );
    const keyJson = (await keyRes.json()) as { result: { structuredContent: { verdict: string } } };
    expect(keyJson.result.structuredContent.verdict).toBe("rejected_secret");

    // 2. Risky station returns red verdict + masked alternatives + NO raw dump
    const riskyRes = await rpcCall(
      env,
      {
        jsonrpc: "2.0",
        id: "r1",
        method: "tools/call",
        params: {
          name: "check_station_health",
          arguments: { query: "risky-scam.example.org" },
        },
      },
      { "Mcp-Session-Id": "sid-check-2" },
    );
    const riskyRaw = await riskyRes.text();
    expect(riskyRaw).not.toContain("risky-scam.example.org");
    expect(riskyRaw).not.toMatch(/secretfree\d+\.example\.com/i);
    expect(riskyRaw).not.toContain("111111111111");
    const riskyJson = JSON.parse(riskyRaw) as {
      result: {
        structuredContent: {
          verdict: string;
          qualificationLabel: string;
          alternatives: Array<{ detailUrl: string }>;
        };
      };
    };
    expect(riskyJson.result.structuredContent.verdict).toBe("red");
    expect(riskyJson.result.structuredContent.qualificationLabel).toBe("资质待核");
    expect(riskyJson.result.structuredContent.alternatives.length).toBeGreaterThan(0);

    // 3. Per-client & forged-session enumeration cap (default 5 per 10 min; rotating fake Mcp-Session-Id CANNOT bypass!)
    const enumIp = "203.0.113.88";
    for (let i = 1; i <= 5; i++) {
      const r = await rpcCall(
        env,
        {
          jsonrpc: "2.0",
          id: `e${i}`,
          method: "tools/call",
          params: {
            name: "check_station_health",
            arguments: { query: `probe-target-${i}.example.io` },
          },
        },
        { "CF-Connecting-IP": enumIp, "Mcp-Session-Id": `forged-sid-${i}` },
      );
      expect(r.status).toBe(200);
    }
    const sixthRes = await rpcCall(
      env,
      {
        jsonrpc: "2.0",
        id: "e6",
        method: "tools/call",
        params: {
          name: "check_station_health",
          arguments: { query: "probe-target-6.example.io" },
        },
      },
      { "CF-Connecting-IP": enumIp, "Mcp-Session-Id": "forged-sid-6-bypass-attempt" },
    );
    const sixthJson = (await sixthRes.json()) as { result: { structuredContent: { verdict: string } } };
    expect(sixthJson.result.structuredContent.verdict).toBe("rate_limited_to_web");
  });

  it("estimate_lazy_api_cost ranks neutrally, marks unverified as 资质待核, masks domains, and adds zero affiliate params", async () => {
    const { kv } = makeKv({
      [PARTNER_REGISTRY_KV_KEY]: JSON.stringify([
        {
          domain: "paidrelay02.example.net",
          tier: "certified",
          affiliateEnabled: true,
          affiliateParamName: "aff",
          affiliateCode: "secret-aff-code",
          affiliateUrl: "",
          supportsInvoice: true,
          supportsContract: true,
          supportsSla: true,
          note: "verified",
          updatedAt: "2026-12-28T00:00:00Z",
        },
      ]),
    });
    const env = makeFixtureEnv(kv);

    const res = await rpcCall(
      env,
      {
        jsonrpc: "2.0",
        id: "cost-1",
        method: "tools/call",
        params: {
          name: "estimate_lazy_api_cost",
          arguments: { model: "deepseek", usage_tier: "coding_daily", need_invoice: false },
        },
      },
      { "Mcp-Session-Id": "sid-cost-1" },
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toMatch(/paidrelay\d+\.example\.net/i);
    expect(raw).not.toContain("secret-aff-code");
    expect(raw).not.toMatch(/[?&]aff=/i);

    const parsed = JSON.parse(raw) as {
      result: {
        structuredContent: {
          offers: Array<{ stationName: string; estimatedMonthlyCny: number; qualificationLabel: string; detailUrl: string }>;
          links: { compareUrl: string };
        };
      };
    };
    const offers = parsed.result.structuredContent.offers;
    expect(offers.length).toBe(3);
    // Extreme-low-risk bait station (dsMon=0.13) MUST be excluded; cheapest healthy station (PaidRelay 1) stays #1!
    expect(offers.some((o) => o.stationName === "BaitCheap")).toBe(false);
    expect(offers[0]!.stationName).toBe("PaidRelay 1");
    expect(offers[0]!.qualificationLabel).toBe("资质待核");
    expect(offers[1]!.stationName).toBe("PaidRelay 2");
    expect(offers[1]!.qualificationLabel).toBe("已核验可开票");
    expect(offers[0]!.estimatedMonthlyCny).toBeLessThan(offers[1]!.estimatedMonthlyCny);
    expect(parsed.result.structuredContent.links.compareUrl).toMatch(/^https:\/\/agentied\.work\/compare\?sites=rp_/);
  });

  it("Lock #4: honors KV kill-switch (disabled -> 503, showcase_only -> degrades cold lookup)", async () => {
    const { kv } = makeKv({
      [MCP_POLICY_KV_KEY]: JSON.stringify({
        enabled: true,
        mode: "showcase_only",
        maxCheckQueriesPer10Min: 5,
      }),
    });
    const env = makeFixtureEnv(kv);

    const coldRes = await rpcCall(
      env,
      {
        jsonrpc: "2.0",
        id: "cold-1",
        method: "tools/call",
        params: {
          name: "check_station_health",
          arguments: { query: "cold-niche-99.example.org" },
        },
      },
      { "Mcp-Session-Id": "sid-cold-mode" },
    );
    const coldJson = (await coldRes.json()) as { result: { structuredContent: { verdict: string } } };
    expect(coldJson.result.structuredContent.verdict).toBe("degraded_to_web");

    // Now disable completely via KV kill-switch
    await kv.put(MCP_POLICY_KV_KEY, JSON.stringify({ enabled: false, mode: "showcase_only" }));
    resetMcpCachesForTests();

    const offRes = await rpcCall(env, { jsonrpc: "2.0", id: "off-1", method: "ping" });
    expect(offRes.status).toBe(503);
  });
});
