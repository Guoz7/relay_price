import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import app from "../index.js";
import {
  getDomainProbeObservations,
  recordCommunityByokContribution,
  revokeCommunityContribution,
  signDisposableProbeReceipt,
  verifyDisposableProbeReceipt,
} from "../lib/probe-measurements.js";
import { KV_RATE_OVERRIDES_KEY } from "../lib/rate-overrides.js";
import { encodeSiteToken } from "../lib/shield.js";

const INIT_SQL = readFileSync(new URL("../../migrations/0001_init.sql", import.meta.url), "utf8");
const PROBE_MIGRATION_SQL = readFileSync(
  new URL("../../migrations/0014_probe_measurements.sql", import.meta.url),
  "utf8",
);

interface SqliteStatementLike {
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => { changes: number | bigint };
}

interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
}

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (location: string) => SqliteDatabaseLike;
};

function createSqliteD1(): { db: D1Database; raw: SqliteDatabaseLike } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(INIT_SQL);
  raw.exec(PROBE_MIGRATION_SQL);

  type BoundStmt = {
    sql: string;
    params: unknown[];
    bind: (...params: unknown[]) => BoundStmt;
    first: <T = Record<string, unknown>>() => Promise<T | null>;
    all: <T = Record<string, unknown>>() => Promise<{ success: true; results: T[]; meta: { changes: number } }>;
    run: () => Promise<{ success: true; results: unknown[]; meta: { changes: number } }>;
  };

  function runSingle(sql: string, params: unknown[]) {
    const stmt = raw.prepare(sql);
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith("SELECT")) {
      const rows = stmt.all(...(params as never[])) as Record<string, unknown>[];
      return { success: true as const, results: rows, meta: { changes: 0 } };
    }
    const info = stmt.run(...(params as never[]));
    return { success: true as const, results: [], meta: { changes: Number(info.changes ?? 0) } };
  }

  const makeStmt = (sql: string, params: unknown[] = []): BoundStmt => ({
    sql,
    params,
    bind(...nextParams: unknown[]) {
      return makeStmt(sql, nextParams);
    },
    async first<T = Record<string, unknown>>() {
      const res = runSingle(sql, params);
      return (res.results[0] as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      const res = runSingle(sql, params);
      return { success: true as const, results: res.results as T[], meta: res.meta };
    },
    async run() {
      return runSingle(sql, params);
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: BoundStmt[]) {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((s) => runSingle(s.sql, s.params));
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return { db, raw };
}

function createMemoryKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const putCalls: Array<{ key: string; value: string }> = [];

  const kv = {
    async get(key: string, type?: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
      putCalls.push({ key, value: String(value) });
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

  return { kv, store, putCalls };
}

function seedAuthSession(store: Map<string, string>, token: string, username: string) {
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  store.set(`s:${hash}`, JSON.stringify({ username, expires_at: expiresAt }));
}

function makeEnv(
  db: D1Database,
  kv: KVNamespace,
  overrides: Partial<Env> = {},
): Env {
  return {
    DB: db,
    AUTH_KV: kv,
    ASSETS: { fetch: async () => new Response("ok") } as unknown as Fetcher,
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "test-shield-secret-stage2b-abcdef0123456789",
    RADAR_WEBHOOK_SECRET: "whsec_stage2b_test_secret_987654",
    FREE_RADAR_WEBHOOK_URL: "https://webhook.test.local/api/welfare/webhooks/radar-verified",
    ...overrides,
  };
}

function decodeReceiptPayload(token: string): Record<string, unknown> {
  const payloadB64 = token.split(".")[0] ?? "";
  const padded = payloadB64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payloadB64.length + 3) % 4);
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as Record<string, unknown>;
}

describe("Stage 2B: disposable /verify sandbox & probe_measurements isolation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces HTTPS-only (400), private-IP SSRF block (403), and Cache-Control: no-store in disposable mode", async () => {
    const { db } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = makeEnv(db, kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Plain HTTP rejected with 400 https_required_in_disposable_mode on both quick and deep endpoints
    for (const path of ["/api/v1/verify", "/api/v1/verify/deep-check"]) {
      const res = await app.request(
        `https://agentied.work${path}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: "http://relay.example.com",
            apiKey: "sk-disposable-http-blocked-12345",
            model: "gpt-5.4",
            protocol: "openai",
            disposable: true,
          }),
        },
        env,
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe("https_required_in_disposable_mode");
    }

    // 2. Private/loopback targets rejected with 403 on both endpoints
    for (const baseUrl of ["https://127.0.0.1", "https://10.0.0.8", "https://192.168.1.5", "https://localhost"]) {
      for (const path of ["/api/v1/verify", "/api/v1/verify/deep-check"]) {
        const res = await app.request(
          `https://agentied.work${path}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              baseUrl,
              apiKey: "sk-disposable-ssrf-blocked-12345",
              model: "gpt-5.4",
              protocol: "openai",
              disposable: true,
            }),
          },
          env,
        );
        expect(res.status).toBe(403);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks 302 redirects without following on quick and deep disposable probes", async () => {
    const { db } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = makeEnv(db, kv);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil-attacker.example.com/steal" },
      });
    });

    const quickRes = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://redirect.example.com",
          apiKey: "sk-redirect-secret-must-not-follow",
          model: "gpt-5.4",
          protocol: "openai",
          disposable: true,
        }),
      },
      env,
    );
    expect(quickRes.status).toBe(200);
    expect(quickRes.headers.get("cache-control")).toBe("no-store");
    const quickBody = (await quickRes.json()) as { ok: boolean; httpStatus: number; errorCode?: string };
    expect(quickBody.ok).toBe(false);
    expect(quickBody.httpStatus).toBe(302);
    expect(quickBody.errorCode).toBe("upstream_redirect_blocked");
    expect(JSON.stringify(quickBody)).not.toContain("evil-attacker.example.com");
    expect(JSON.stringify(quickBody)).not.toContain("sk-redirect-secret-must-not-follow");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Deep check with cache (normally 2 turns) must abort immediately after turn 1 redirect without sending turn 2
    fetchSpy.mockClear();
    const deepRes = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://redirect.example.com",
          apiKey: "sk-redirect-secret-deep-check",
          model: "gpt-5.4",
          protocol: "openai",
          checks: ["ttft", "cache"],
          disposable: true,
        }),
      },
      env,
    );
    expect(deepRes.status).toBe(200);
    expect(deepRes.headers.get("cache-control")).toBe("no-store");
    const deepBody = (await deepRes.json()) as {
      ok: boolean;
      checks: Record<string, { status: string; httpStatus?: number; failureCode?: string }>;
    };
    expect(deepBody.ok).toBe(false);
    expect(deepBody.checks.ttft?.status).toBe("fail");
    expect(deepBody.checks.ttft?.failureCode).toBe("upstream_redirect_blocked");
    expect(deepBody.checks.cache?.status).toBe("fail");
    expect(deepBody.checks.cache?.failureCode).toBe("upstream_redirect_blocked");
    // 1 call for ttft + 1 call for cache turn 1 (no turn 2, no redirect follow!)
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("unconditionally disables welfare radar webhook in disposable mode even with valid radarTicket", async () => {
    const { db } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = makeEnv(db, kv);
    const seenUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      return new Response(
        JSON.stringify({
          model: "glm-5.3",
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 8, completion_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://free.agentied.top",
          apiKey: "sk-disposable-welfare-no-hook-1234",
          model: "glm-5.3",
          protocol: "openai",
          radarTicket: "v1.42.0123456789abcdef.2000000000.0123456789abcdef0123456789abcdef",
          disposable: true,
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: boolean; welfare_webhook?: unknown };
    expect(body.ok).toBe(true);
    expect(body.welfare_webhook).toBeUndefined();
    expect(seenUrls).toEqual(["https://free.agentied.top/v1/chat/completions"]);
  });

  it("maps thrown fetch errors and upstream HTTP errors to safe classified codes without leaking sensitive strings", async () => {
    const { db } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = makeEnv(db, kv);
    const leakedSecret = "sk-ultra-sensitive-header-leak-999999";

    // 1. Thrown network error containing secret string
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error(`ECONNRESET while sending Authorization: Bearer ${leakedSecret} to https://internal-edge.secret/v1`),
    );

    const netRes = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: leakedSecret,
          model: "gpt-5.4",
          protocol: "openai",
          disposable: true,
        }),
      },
      env,
    );
    expect(netRes.status).toBe(200);
    expect(netRes.headers.get("cache-control")).toBe("no-store");
    const netBody = (await netRes.json()) as { ok: boolean; errorCode?: string; error?: string };
    expect(netBody.ok).toBe(false);
    expect(netBody.errorCode).toBe("network_error");
    expect(JSON.stringify(netBody)).not.toContain(leakedSecret);
    expect(JSON.stringify(netBody)).not.toContain("internal-edge.secret");

    // 2. AbortError maps strictly to timeout
    const abortErr = new Error(`Aborted with key ${leakedSecret}`);
    abortErr.name = "AbortError";
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(abortErr);

    const toRes = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: leakedSecret,
          model: "gpt-5.4",
          protocol: "openai",
          disposable: true,
        }),
      },
      env,
    );
    expect(toRes.status).toBe(200);
    const toBody = (await toRes.json()) as { ok: boolean; errorCode?: string };
    expect(toBody.errorCode).toBe("timeout");
    expect(JSON.stringify(toBody)).not.toContain(leakedSecret);

    // 3. Upstream HTTP 401 echoing API key maps strictly to upstream_http_error without echoing raw body
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: `Bad key: ${leakedSecret}` } }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const httpRes = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: "https://relay.example.com",
          apiKey: leakedSecret,
          model: "gpt-5.4",
          protocol: "openai",
          disposable: true,
        }),
      },
      env,
    );
    expect(httpRes.status).toBe(200);
    const httpBody = (await httpRes.json()) as { ok: boolean; httpStatus: number; errorCode?: string };
    expect(httpBody.ok).toBe(false);
    expect(httpBody.httpStatus).toBe(401);
    expect(httpBody.errorCode).toBe("upstream_http_error");
    expect(JSON.stringify(httpBody)).not.toContain(leakedSecret);
  });

  it("mints sanitized signed contributionReceipt (zero key/reply/URL), enforces signature/user binding, idempotency, source='community_byok', and revocation", async () => {
    const { db, raw } = createSqliteD1();
    const { kv, store } = createMemoryKv();
    const env = makeEnv(db, kv);

    const aliceToken = "tok_alice_0123456789abcdef0123456789abcdef";
    const bobToken = "tok_bob___0123456789abcdef0123456789abcdef";
    seedAuthSession(store, aliceToken, "alice_dev");
    seedAuthSession(store, bobToken, "bob_dev");

    const secretKey = "sk-alice-disposable-secret-key-888888";
    const secretReply = "SENSITIVE_REPLY_CONTENT_NEVER_IN_RECEIPT";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: "claude-sonnet-5-5-20260514",
          content: [{ type: "text", text: secretReply }],
          usage: { input_tokens: 12, output_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const probeRes = await app.request(
      "https://agentied.work/api/v1/verify",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RP-Auth": aliceToken,
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({
          baseUrl: "https://relay-clean.example.com/custom/path/v1",
          apiKey: secretKey,
          model: "claude-sonnet-5-5",
          protocol: "anthropic",
          disposable: true,
        }),
      },
      env,
    );

    expect(probeRes.status).toBe(200);
    expect(probeRes.headers.get("cache-control")).toBe("no-store");
    const probeBody = (await probeRes.json()) as {
      ok: boolean;
      contributionReceipt?: string;
      contributionPreview?: Record<string, unknown>;
    };
    expect(probeBody.ok).toBe(true);
    expect(typeof probeBody.contributionReceipt).toBe("string");

    const receiptToken = probeBody.contributionReceipt!;
    const decoded = decodeReceiptPayload(receiptToken);
    const decodedStr = JSON.stringify(decoded);
    expect(decodedStr).not.toContain(secretKey);
    expect(decodedStr).not.toContain(secretReply);
    expect(decodedStr).not.toContain("/custom/path");
    expect(decodedStr).not.toContain("https://");
    expect(decoded.domain).toBe("relay-clean.example.com");
    expect(decoded.groupName).toBe("unknown"); // NEVER default-filled to 'default'
    expect(decoded.rawModel).toBe("claude-sonnet-5-5");
    expect(decoded.protocol).toBe("anthropic");
    expect(decoded.scopeKind).toBe("quick_probe");
    expect(decoded.ok).toBe(true);
    expect(decoded.httpStatus).toBe(200);

    // Tampered signature must fail (400)
    const tampered = `${receiptToken.slice(0, -4)}AAAA`;
    const tamperedRes = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": aliceToken },
        body: JSON.stringify({ receiptToken: tampered }),
      },
      env,
    );
    expect(tamperedRes.status).toBe(400);
    expect(tamperedRes.headers.get("cache-control")).toBe("no-store");

    // Mismatched user (Bob submitting Alice's receipt) must fail (403)
    const wrongUserRes = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": bobToken },
        body: JSON.stringify({ receiptToken }),
      },
      env,
    );
    expect(wrongUserRes.status).toBe(403);

    // Expired receipt must fail (400)
    const expiredToken = await signDisposableProbeReceipt(env, {
      scopeKind: "quick_probe",
      username: "alice_dev",
      domain: "relay-clean.example.com",
      rawModel: "claude-sonnet-5-5",
      protocol: "anthropic",
      ok: true,
      httpStatus: 200,
      elapsedMs: 420,
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const expCheck = await verifyDisposableProbeReceipt(env, expiredToken, "alice_dev");
    expect(expCheck).toEqual({ ok: false, code: "receipt_expired" });

    // Valid contribution by Alice — attempt to spoof source='self_paid_blind' & arbitrary report_json, must be ignored!
    const contrib1 = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RP-Auth": aliceToken,
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({
          receiptToken,
          consentVersion: "community_byok_v1",
          source: "self_paid_blind",
          report_json: { tampered: true },
        }),
      },
      env,
    );
    expect(contrib1.status).toBe(201);
    expect(contrib1.headers.get("cache-control")).toBe("no-store");
    const c1Body = (await contrib1.json()) as {
      ok: boolean;
      created: boolean;
      duplicate: boolean;
      measurementId: string;
      source: string;
    };
    expect(c1Body.ok).toBe(true);
    expect(c1Body.created).toBe(true);
    expect(c1Body.duplicate).toBe(false);
    expect(c1Body.source).toBe("community_byok");

    // Re-submitting exact same receipt is idempotent (0 duplicate rows)
    const contrib2 = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RP-Auth": aliceToken,
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ receiptToken, consentVersion: "community_byok_v1" }),
      },
      env,
    );
    expect(contrib2.status).toBe(200);
    const c2Body = (await contrib2.json()) as { created: boolean; duplicate: boolean; measurementId: string };
    expect(c2Body.created).toBe(false);
    expect(c2Body.duplicate).toBe(true);
    expect(c2Body.measurementId).toBe(c1Body.measurementId);

    const dbRows = raw.prepare("SELECT source, group_name, submitter_hash, cluster_hash FROM probe_measurements").all() as Array<{
      source: string;
      group_name: string;
      submitter_hash: string;
      cluster_hash: string;
    }>;
    expect(dbRows).toHaveLength(1);
    expect(dbRows[0]?.source).toBe("community_byok");
    expect(dbRows[0]?.group_name).toBe("unknown");
    expect(dbRows[0]?.submitter_hash).not.toContain("alice_dev");
    expect(dbRows[0]?.cluster_hash).not.toContain("203.0.113.10");

    // Bob cannot revoke Alice's measurement (403)
    const bobRevoke = await app.request(
      "https://agentied.work/api/v1/verify/contribute/revoke",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": bobToken },
        body: JSON.stringify({ measurementId: c1Body.measurementId }),
      },
      env,
    );
    expect(bobRevoke.status).toBe(403);

    // Alice revokes her own measurement -> excluded from observations immediately
    const aliceRevoke = await app.request(
      "https://agentied.work/api/v1/verify/contribute/revoke",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": aliceToken },
        body: JSON.stringify({ measurementId: c1Body.measurementId }),
      },
      env,
    );
    expect(aliceRevoke.status).toBe(200);
    expect(aliceRevoke.headers.get("cache-control")).toBe("no-store");

    const obsAfterRevoke = await getDomainProbeObservations(env, "relay-clean.example.com");
    expect(obsAfterRevoke.communityByok.total).toBe(0);
    expect(obsAfterRevoke.communityByok.buckets).toHaveLength(0);
  });

  it("mints deep_probe contributionReceipt on disposable deep-check and rejects unauthenticated contribute (401)", async () => {
    const { db, raw } = createSqliteD1();
    const { kv, store } = createMemoryKv();
    const env = makeEnv(db, kv);

    const devToken = "tok_deep_dev_0123456789abcdef0123456789ab";
    seedAuthSession(store, devToken, "deep_tester");
    const secretKey = "sk-deep-disposable-key-777777";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (Array.isArray(reqBody.tools) && reqBody.tools.length > 0) {
        return new Response(
          JSON.stringify({
            model: "gpt-5.4",
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"city":"Beijing"}' } }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          model: "gpt-5.4",
          choices: [{ finish_reason: "stop", message: { content: '{"ans":907}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const deepRes = await app.request(
      "https://agentied.work/api/v1/verify/deep-check",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": devToken, "CF-Connecting-IP": "198.51.100.42" },
        body: JSON.stringify({
          baseUrl: "https://deep-ok.example.com/v1",
          apiKey: secretKey,
          model: "gpt-5.4",
          protocol: "openai",
          checks: ["tool", "iq"],
          groupName: "pro-tier",
          disposable: true,
        }),
      },
      env,
    );
    expect(deepRes.status).toBe(200);
    expect(deepRes.headers.get("cache-control")).toBe("no-store");
    const deepBody = (await deepRes.json()) as {
      ok: boolean;
      disposable?: boolean;
      contributionReceipt?: string;
    };
    expect(deepBody.ok).toBe(true);
    expect(deepBody.disposable).toBe(true);
    expect(typeof deepBody.contributionReceipt).toBe("string");

    const decoded = decodeReceiptPayload(deepBody.contributionReceipt!);
    expect(JSON.stringify(decoded)).not.toContain(secretKey);
    expect(decoded.scopeKind).toBe("deep_probe");
    expect(decoded.domain).toBe("deep-ok.example.com");
    expect(decoded.groupName).toBe("pro-tier");
    expect(decoded.toolOk).toBe(true);
    expect(decoded.ok).toBe(true);

    // Unauthenticated contribution must be rejected with 401
    const unauthRes = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiptToken: deepBody.contributionReceipt }),
      },
      env,
    );
    expect(unauthRes.status).toBe(401);

    // Authenticated contribution records deep_probe with source='community_byok'
    const okRes = await app.request(
      "https://agentied.work/api/v1/verify/contribute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RP-Auth": devToken, "CF-Connecting-IP": "198.51.100.42" },
        body: JSON.stringify({ receiptToken: deepBody.contributionReceipt, consentVersion: "community_byok_v1" }),
      },
      env,
    );
    expect(okRes.status).toBe(201);
    const row = raw
      .prepare("SELECT source, scope_kind, group_name, tool_ok, ok FROM probe_measurements LIMIT 1")
      .get() as { source: string; scope_kind: string; group_name: string; tool_ok: number; ok: number };
    expect(row).toEqual({
      source: "community_byok",
      scope_kind: "deep_probe",
      group_name: "pro-tier",
      tool_ok: 1,
      ok: 1,
    });
  });

  it("enforces 3-user / 3-cluster / 2-window consensus gate, flags conflicting pass+fail buckets, and isolates merchant_sponsored", async () => {
    const { db, raw } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = makeEnv(db, kv);
    const domain = "consensus.example.com";

    const tWin1 = "2026-12-22T10:15:00.000Z";
    const tWin1B = "2026-12-22T10:45:00.000Z";
    const tWin2 = "2026-12-22T13:10:00.000Z"; // > 2 hours later -> distinct 2h window
    const asOf = "2026-12-22T14:00:00.000Z";

    const addCommunity = async (opts: {
      user: string;
      ipHash: string;
      model: string;
      ok: boolean;
      observedAt: string;
      groupName?: string;
    }) => {
      const token = await signDisposableProbeReceipt(env, {
        scopeKind: "quick_probe",
        username: opts.user,
        domain,
        groupName: opts.groupName ?? "unknown",
        rawModel: opts.model,
        protocol: "openai",
        ok: opts.ok,
        httpStatus: opts.ok ? 200 : 502,
        elapsedMs: opts.ok ? 650 : 1200,
        failureCode: opts.ok ? "" : "upstream_http_error",
        observedAt: opts.observedAt,
      });
      const rec = await recordCommunityByokContribution(env, {
        receiptToken: token,
        username: opts.user,
        ipHash: opts.ipHash,
      });
      expect(rec.ok).toBe(true);
      return rec;
    };

    // Bucket A: 3 users, 3 clusters, ONLY 1 two-hour window -> consensusReady MUST be false
    await addCommunity({ user: "u1", ipHash: "ip_1", model: "gpt-5.4", ok: true, observedAt: tWin1 });
    await addCommunity({ user: "u2", ipHash: "ip_2", model: "gpt-5.4", ok: true, observedAt: tWin1B });
    await addCommunity({ user: "u3", ipHash: "ip_3", model: "gpt-5.4", ok: true, observedAt: tWin1B });

    let obs = await getDomainProbeObservations(env, domain, asOf);
    const bucketSingleWin = obs.communityByok.buckets.find((b) => b.rawModel === "gpt-5.4");
    expect(bucketSingleWin).toBeDefined();
    expect(bucketSingleWin?.distinctUsers).toBe(3);
    expect(bucketSingleWin?.distinctClusters).toBe(3);
    expect(bucketSingleWin?.distinctWindows).toBe(1);
    expect(bucketSingleWin?.consensusReady).toBe(false);
    expect(bucketSingleWin?.verdict).toBe("insufficient");

    // Bucket B: 3 users, 2 windows, ONLY 2 clusters (sybil sharing ip_a) -> consensusReady MUST be false
    await addCommunity({ user: "s1", ipHash: "ip_a", model: "deepseek-v4.1-flash", ok: true, observedAt: tWin1 });
    await addCommunity({ user: "s2", ipHash: "ip_a", model: "deepseek-v4.1-flash", ok: true, observedAt: tWin2 });
    await addCommunity({ user: "s3", ipHash: "ip_b", model: "deepseek-v4.1-flash", ok: true, observedAt: tWin2 });

    obs = await getDomainProbeObservations(env, domain, asOf);
    const bucketSybil = obs.communityByok.buckets.find((b) => b.rawModel === "deepseek-v4.1-flash");
    expect(bucketSybil?.distinctUsers).toBe(3);
    expect(bucketSybil?.distinctClusters).toBe(2);
    expect(bucketSybil?.distinctWindows).toBe(2);
    expect(bucketSybil?.consensusReady).toBe(false);
    expect(bucketSybil?.verdict).toBe("insufficient");

    // Bucket C: 3 users, 3 clusters, 2 distinct 2-hour windows -> consensusReady MUST be true & verdict 'passed'
    await addCommunity({ user: "p1", ipHash: "ip_p1", model: "claude-sonnet-5-5", ok: true, observedAt: tWin1, groupName: "vip" });
    await addCommunity({ user: "p2", ipHash: "ip_p2", model: "claude-sonnet-5-5", ok: true, observedAt: tWin1B, groupName: "vip" });
    await addCommunity({ user: "p3", ipHash: "ip_p3", model: "claude-sonnet-5-5", ok: true, observedAt: tWin2, groupName: "vip" });

    // Bucket D: pass + fail in same bucket -> verdict 'conflicting' ("结果有分歧"), exposing BOTH passed & failed counts
    await addCommunity({ user: "c1", ipHash: "ip_c1", model: "gpt-4o-mini", ok: true, observedAt: tWin1 });
    await addCommunity({ user: "c2", ipHash: "ip_c2", model: "gpt-4o-mini", ok: false, observedAt: tWin1B });
    await addCommunity({ user: "c3", ipHash: "ip_c3", model: "gpt-4o-mini", ok: true, observedAt: tWin2 });

    // Add a merchant_sponsored row directly into D1 and verify strict separation from communityByok
    raw
      .prepare(
        `INSERT INTO probe_measurements (
           measurement_id, source_event_id, probe_run_id, source, scope_kind,
           domain, group_name, raw_model, protocol, ok, http_status, elapsed_ms,
           observed_at, expires_at, created_at
         ) VALUES (?, ?, ?, 'merchant_sponsored', 'sponsored_test', ?, 'vip', 'claude-sonnet-5-5', 'anthropic', 1, 200, 310, ?, '2027-01-22T00:00:00.000Z', ?)`,
      )
      .run("pm_sponsor_1", "se_sponsor_1", "pr_sponsor_1", domain, tWin2, tWin2);

    // Revoke one of the 3 consensus users via helper to verify revocation drops consensus
    obs = await getDomainProbeObservations(env, domain, asOf);

    const bucketPassed = obs.communityByok.buckets.find((b) => b.rawModel === "claude-sonnet-5-5");
    expect(bucketPassed?.groupName).toBe("vip");
    expect(bucketPassed?.consensusReady).toBe(true);
    expect(bucketPassed?.verdict).toBe("passed");
    expect(bucketPassed?.passed).toBe(3);
    expect(bucketPassed?.failed).toBe(0);

    const bucketConflict = obs.communityByok.buckets.find((b) => b.rawModel === "gpt-4o-mini");
    expect(bucketConflict?.consensusReady).toBe(true);
    expect(bucketConflict?.verdict).toBe("conflicting");
    expect(bucketConflict?.verdictLabel).toBe("结果有分歧");
    expect(bucketConflict?.passed).toBe(2);
    expect(bucketConflict?.failed).toBe(1);

    // Merchant sponsored stays strictly separated and never merged into community buckets
    expect(obs.merchantSponsored.total).toBe(1);
    expect(obs.merchantSponsored.passed).toBe(1);
    expect(obs.merchantSponsored.failed).toBe(0);
    expect(obs.merchantSponsored.excludedFromRanking).toBe(true);
    expect(obs.communityByok.total).toBe(12);

    // GET /api/v1/verify/observations/:slug resolves rp_ token without exposing raw domain
    const siteToken = await encodeSiteToken(domain, env);
    const httpObsRes = await app.request(`https://agentied.work/api/v1/verify/observations/${siteToken}`, {}, env);
    expect(httpObsRes.status).toBe(200);
    expect(httpObsRes.headers.get("cache-control")).toBe("no-store");
    const httpObsBody = (await httpObsRes.json()) as {
      ok: boolean;
      domain: string;
      merchantSponsored: { total: number };
      communityByok: { total: number };
    };
    expect(httpObsBody.ok).toBe(true);
    expect(httpObsBody.domain).not.toBe(domain);
    expect(httpObsBody.domain).toContain("*");
    expect(httpObsBody.merchantSponsored.total).toBe(1);
    expect(httpObsBody.communityByok.total).toBe(12);

    // Confirm revoking a measurement via helper works and excludes it from observations
    const p3Row = raw
      .prepare("SELECT measurement_id FROM probe_measurements WHERE raw_model = 'claude-sonnet-5-5' AND source = 'community_byok' ORDER BY observed_at DESC LIMIT 1")
      .get() as { measurement_id: string };
    const revRes = await revokeCommunityContribution(env, { measurementId: p3Row.measurement_id, username: "p3" });
    expect(revRes.ok).toBe(true);

    const obsAfterDrop = await getDomainProbeObservations(env, domain, asOf);
    const bucketDropped = obsAfterDrop.communityByok.buckets.find((b) => b.rawModel === "claude-sonnet-5-5");
    expect(bucketDropped?.distinctUsers).toBe(2);
    expect(bucketDropped?.consensusReady).toBe(false);
    expect(bucketDropped?.verdict).toBe("insufficient");
  });

  it("confirms arbitrary community_byok and merchant_sponsored rows make ZERO modifications to rate:overrides:v1 or station ratings", async () => {
    const { db, raw } = createSqliteD1();
    const initialOverrides = JSON.stringify({
      "isolated.example.com": { rateCny: 2.5, grade: "L-A", rateFlag: "VERIFIED" },
    });
    const { kv, store, putCalls } = createMemoryKv({
      [KV_RATE_OVERRIDES_KEY]: initialOverrides,
    });
    const env = makeEnv(db, kv);
    const nowIso = new Date().toISOString();

    // Seed baseline station row in D1
    raw
      .prepare(
        `INSERT INTO stations (
           domain, name, score, grade, stage, status, uptime_30d, topup_price, verif_level, fetched_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("isolated.example.com", "Isolated Relay", 78.5, "B", 2, "active", 98.2, 2.5, "L2+", nowIso, nowIso);

    const beforeStation = raw
      .prepare("SELECT score, grade, verif_level, uptime_30d, topup_price FROM stations WHERE domain = ?")
      .get("isolated.example.com");

    // Contribute multiple community_byok observations (pass & fail) + insert merchant_sponsored rows
    for (let i = 1; i <= 4; i++) {
      const token = await signDisposableProbeReceipt(env, {
        scopeKind: "deep_probe",
        username: `dev_user_${i}`,
        domain: "isolated.example.com",
        groupName: "pro",
        rawModel: "gpt-5.4",
        protocol: "openai",
        ok: i !== 4,
        httpStatus: i !== 4 ? 200 : 500,
        elapsedMs: 400 + i * 50,
        ttftMs: 220 + i * 10,
        toolOk: i !== 4,
        cacheHit: true,
        failureCode: i !== 4 ? "" : "upstream_http_error",
        observedAt: new Date(Date.now() - i * 3_600_000).toISOString(),
      });
      const rec = await recordCommunityByokContribution(env, {
        receiptToken: token,
        username: `dev_user_${i}`,
        ipHash: `cluster_${i}`,
      });
      expect(rec.ok).toBe(true);
    }

    raw
      .prepare(
        `INSERT INTO probe_measurements (
           measurement_id, source_event_id, probe_run_id, source, scope_kind,
           domain, group_name, raw_model, protocol, ok, http_status, elapsed_ms,
           observed_at, expires_at, created_at
         ) VALUES (?, ?, ?, 'merchant_sponsored', 'sponsored_test', 'isolated.example.com', 'pro', 'gpt-5.4', 'openai', 1, 200, 120, ?, '2027-01-22T00:00:00.000Z', ?)`,
      )
      .run("pm_sp_iso", "se_sp_iso", "pr_sp_iso", nowIso, nowIso);

    const obs = await getDomainProbeObservations(env, "isolated.example.com");
    expect(obs.communityByok.total).toBe(4);
    expect(obs.merchantSponsored.total).toBe(1);

    // ZERO writes to rate:overrides:v1 KV key
    expect(store.get(KV_RATE_OVERRIDES_KEY)).toBe(initialOverrides);
    expect(putCalls.filter((c) => c.key === KV_RATE_OVERRIDES_KEY)).toHaveLength(0);

    // ZERO mutations to stations table score, grade, verif_level, uptime_30d, topup_price
    const afterStation = raw
      .prepare("SELECT score, grade, verif_level, uptime_30d, topup_price FROM stations WHERE domain = ?")
      .get("isolated.example.com");
    expect(afterStation).toEqual(beforeStation);
  });
});
