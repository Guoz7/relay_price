import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import { resetRegisterRateLimitForTests } from "../lib/email-guard.js";
import { upsertVaultSiteItem } from "../lib/e2ee-vault.js";
import { tokenizeModelQuery } from "../lib/model-search.js";
import { authRoutes } from "../routes/auth.js";
import { verifyRoutes } from "../routes/verify.js";

afterEach(() => {
  vi.restoreAllMocks();
  resetRegisterRateLimitForTests();
});

describe("S5-B1 model aliases", () => {
  it("prefers the long banana alias and only expands ds at letter boundaries", () => {
    expect(tokenizeModelQuery("小香蕉")).toEqual(["nano", "banana"]);
    expect(tokenizeModelQuery("ds")).toEqual(["deepseek"]);
    expect(tokenizeModelQuery("DS4")).toEqual(["deepseek", "4"]);
    expect(tokenizeModelQuery("claude-3.5-sonnet")).toEqual(["claude", "3", "5", "sonnet"]);
    expect(tokenizeModelQuery("embeds dsl")).toEqual(["embeds", "dsl"]);
  });
});

describe("S5-B1 account deletion", () => {
  it("keeps KV retryable on a D1 failure, then removes only this owner's ciphertext and releases the email", async () => {
    const sqliteModule = "node:sqlite";
    const { DatabaseSync } = await import(/* @vite-ignore */ sqliteModule);
    const db = new DatabaseSync(":memory:");
    const store = new Map<string, string>();
    const env = {
      SHIELD_SECRET: "local-test-only",
      AUTH_KV: {
        async get(key: string, type?: string) {
          const value = store.get(key);
          return value && type === "json" ? JSON.parse(value) : value ?? null;
        },
        async put(key: string, value: string) { store.set(key, value); },
        async delete(key: string) { store.delete(key); },
      },
      DB: {
        prepare(sql: string) {
          const statement = (...params: unknown[]) => ({
            first: async () => null, // No legacy D1 user or session.
            run: async () => ({ success: true, meta: db.prepare(sql).run(...params) }),
          });
          return { ...statement(), bind: statement };
        },
        batch: async (statements: Array<{ run: () => Promise<unknown> }>) => Promise.all(statements.map(s => s.run())),
      },
    } as unknown as Env;
    const username = "alice.bob+test@googlemail.com";
    const owner = `u:${username}`;
    const alias = "ce:alicebob@gmail.com";
    const authProof = "a".repeat(64);
    const register = () => authRoutes.request("/auth/register", {
      method: "POST", body: JSON.stringify({ username, authProof, vaultSalt: "b".repeat(32) }),
    }, env);
    try {
      const first = await register();
      expect(first.status).toBe(200);
      const { token } = await first.json() as { token: string };
      expect(store.get(alias)).toBe(username);
      const remove = () => authRoutes.request("/auth/account", {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ authProof }),
      }, env);
      for (const key of [owner, "u:other@example.com"]) {
        for (const domain of ["one.example", "two.example"]) {
          await upsertVaultSiteItem(env, key, { domain, cipher: "c".repeat(32), iv: "i".repeat(12) });
        }
      }
      const count = (key: string) => db.prepare("SELECT COUNT(*) AS n FROM vault_site_items WHERE owner_key = ?").get(key).n;
      expect(count(owner)).toBe(2);
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(env.DB, "batch").mockRejectedValueOnce(new Error("D1_ERROR: write limit"));
      const failed = await remove();
      expect(failed.status).toBe(500);
      expect(await failed.json()).toMatchObject({ ok: false });
      expect(store.get(alias)).toBe(username);
      expect(count(owner)).toBe(2);
      const deleted = await remove();
      expect(await deleted.json()).toEqual({ ok: true });
      expect(store.has(alias)).toBe(false);
      expect(store.has(owner)).toBe(false);
      expect(count(owner)).toBe(0);
      expect(count("u:other@example.com")).toBe(2);
      expect((await register()).status).toBe(200);
    } finally {
      db.close();
    }
  });
});

function verify(baseUrl: string) {
  return verifyRoutes.request("/verify", {
    method: "POST",
    body: JSON.stringify({ baseUrl, apiKey: "sk-test-123456", model: "glm-5.3", protocol: "openai" }),
  }, {} as Env);
}

describe("S5-B1 quick verification", () => {
  it.each(["chat/completions", "messages", "responses", "models"])("normalizes /v1/%s and never follows a 302", async (suffix) => {
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) =>
      init?.redirect === "manual"
        ? new Response(null, { status: 302, headers: { Location: "https://landing.example" } })
        : new Response("landing page", { status: 200 }),
    );
    const response = await verify(`https://relay.example/proxy/v1/${suffix}/`);
    expect(await response.json()).toMatchObject({ ok: false, httpStatus: 302 });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledWith("https://relay.example/proxy/v1/chat/completions", expect.objectContaining({ redirect: "manual" }));
  });

  it("rejects private and loopback destinations before any network call", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
    for (const host of [
      "localhost", "127.0.0.1", "127.1", "2130706433", "0177.0.0.1", "10.0.0.5", "169.254.169.254",
      "[::]", "[::1]", "[fc00::1]", "[fd12::1]", "[fe80::1]", "[febf::1]", "[::ffff:127.0.0.1]",
      "relay.local", "relay.internal.",
    ]) {
      const response = await verify(`https://${host}/v1`);
      expect(response.status, host).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false });
    }
    expect(upstream).not.toHaveBeenCalled();
  });
});
