import { Hono, type Context } from "hono";
import type { Env } from "../env.js";
import {
  ensureWallet,
  listModels,
  listUserApiKeys,
  listUserLedger,
  listUserUsageLogs,
  mintUserApiKey,
  redeemCodeAtomically,
  revokeUserApiKey,
  updateUserApiKey,
} from "../lib/gateway-store.js";
import { getAuthenticatedUsername, hashClientIp, isAllowedOrigin } from "../lib/shield.js";

export const gatewayAccountRoutes = new Hono<{ Bindings: Env }>();

const REDEEM_MAX_PER_MIN = 10;
const redeemAttempts = new Map<string, number[]>();

export function resetGatewayRedeemRateLimitForTests(): void {
  redeemAttempts.clear();
}

function checkRedeemRateLimit(key: string, nowMs = Date.now()): boolean {
  const windowStart = nowMs - 60_000;
  const recent = (redeemAttempts.get(key) ?? []).filter((ts) => ts >= windowStart);
  if (recent.length >= REDEEM_MAX_PER_MIN) {
    redeemAttempts.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  if (redeemAttempts.size > 4000) redeemAttempts.clear();
  redeemAttempts.set(key, recent);
  return true;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function resolvePublicOrigin(c: Context<{ Bindings: Env }>): string {
  const configured = (c.env.SITE_ORIGIN || "").trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // fall through
    }
  }
  try {
    return new URL(c.req.url).origin;
  } catch {
    return "https://agentied.work";
  }
}

function verifyMutationOriginIfPresent(c: Context<{ Bindings: Env }>): boolean {
  const secFetchSite = (c.req.header("sec-fetch-site") || "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return false;
  }
  const origin = (c.req.header("origin") || "").trim();
  if (origin) {
    if (isAllowedOrigin(origin, c.env)) return true;
    try {
      if (new URL(origin).origin === new URL(c.req.url).origin) return true;
    } catch {
      return false;
    }
    return false;
  }
  return true;
}

async function requireGatewayUsername(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; username: string } | { ok: false; response: Response }> {
  c.header("Cache-Control", "no-store");
  const username = await getAuthenticatedUsername(c);
  if (!username || username === "__authed__") {
    return {
      ok: false,
      response: c.json(
        {
          ok: false,
          error: "auth_required",
          message: "请先登录中转雷达账号",
        },
        401,
      ),
    };
  }
  return { ok: true, username };
}

function parsePositiveId(raw: string): number | null {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Public catalog (60s cache, zero upstream supplier exposure)
gatewayAccountRoutes.get("/catalog", async (c) => {
  const origin = resolvePublicOrigin(c);
  const models = await listModels(c.env.DB, { includeDisabled: false });

  c.header("Cache-Control", "public, max-age=60");
  return c.json({
    ok: true as const,
    brandName: "中转雷达 API",
    baseUrl: `${origin}/v1`,
    anthropicBaseUrl: origin,
    billingUnit: "CNY",
    models: models.map((m) => ({
      id: m.id,
      displayName: m.displayName,
      family: m.family,
      protocols: m.protocols,
      inputCnyPerM: m.inputCnyPerM,
      outputCnyPerM: m.outputCnyPerM,
      cacheReadCnyPerM: m.cacheReadCnyPerM,
      officialInputCnyPerM: m.officialInputCnyPerM,
      contextWindow: m.contextWindow,
      sortOrder: m.sortOrder,
      description: m.description,
    })),
    rechargeNotice: {
      supportQq: "547366488",
      cardShopUrl: null,
      onlinePayAvailable: false,
    },
  });
});

// Single-sign-on account summary (auto-initializes wallet on first access)
gatewayAccountRoutes.get("/account", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const [wallet, keys, recentLedger] = await Promise.all([
    ensureWallet(c.env.DB, auth.username),
    listUserApiKeys(c.env.DB, auth.username),
    listUserLedger(c.env.DB, auth.username, 20),
  ]);

  const activeKeyCount = keys.filter((k) => k.status === "active").length;
  return c.json({
    ok: true as const,
    username: auth.username,
    wallet,
    activeKeyCount,
    totalKeyCount: keys.length,
    recentLedger,
  });
});

// Atomic single-use redemption code credit
gatewayAccountRoutes.post("/redeem", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  const ipHash = await hashClientIp(c, c.env);
  if (!checkRedeemRateLimit(`u:${auth.username}`) || !checkRedeemRateLimit(`ip:${ipHash}`)) {
    c.header("Retry-After", "60");
    return c.json(
      { ok: false, error: "rate_limited", message: "兑换尝试过于频繁，请 1 分钟后再试" },
      429,
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  if (!isPlainObject(body) || typeof body.code !== "string") {
    return c.json({ ok: false, error: "invalid_code", message: "请填写充值码" }, 400);
  }

  let res: Awaited<ReturnType<typeof redeemCodeAtomically>>;
  try {
    res = await redeemCodeAtomically(c.env.DB, auth.username, body.code);
  } catch {
    return c.json(
      {
        ok: false,
        error: "redeem_storage_error",
        message: "充值入账暂时失败，充值码状态已保留，请稍后重试",
      },
      503,
    );
  }
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }

  return c.json({
    ok: true as const,
    creditedCny: res.amountCny,
    amountMicro: res.amountMicro,
    amountCny: res.amountCny,
    balanceMicro: res.balanceMicro,
    balanceCny: res.balanceCny,
    codeHint: res.codeHint,
  });
});

// List user API keys (masked prefixes only, never plaintext or hashes)
gatewayAccountRoutes.get("/keys", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const keys = await listUserApiKeys(c.env.DB, auth.username);
  return c.json({
    ok: true as const,
    keys,
  });
});

// Mint new user sk-rp-... API key (plaintext returned ONCE)
gatewayAccountRoutes.post("/keys", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  if (!isPlainObject(body)) {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
  }

  const res = await mintUserApiKey(c.env.DB, auth.username, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }

  return c.json(
    {
      ok: true as const,
      key: res.key,
      apiKey: res.apiKey,
    },
    201,
  );
});

// Update user API key (toggle active/disabled, rename, quota limit, allowedModels)
gatewayAccountRoutes.patch("/keys/:id", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  const keyId = parsePositiveId(c.req.param("id"));
  if (keyId === null) {
    return c.json({ ok: false, error: "invalid_key_id", message: "无效的密钥 ID" }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  if (!isPlainObject(body)) {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
  }

  const res = await updateUserApiKey(c.env.DB, auth.username, keyId, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }

  return c.json({
    ok: true as const,
    key: res.key,
  });
});

// Revoke/delete user API key
gatewayAccountRoutes.delete("/keys/:id", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  const keyId = parsePositiveId(c.req.param("id"));
  if (keyId === null) {
    return c.json({ ok: false, error: "invalid_key_id", message: "无效的密钥 ID" }, 400);
  }

  const revoked = await revokeUserApiKey(c.env.DB, auth.username, keyId);
  if (!revoked) {
    return c.json({ ok: false, error: "key_not_found", message: "未找到该 API Key" }, 404);
  }

  return c.json({
    ok: true as const,
    id: keyId,
    revoked: true,
  });
});

// User usage logs & wallet ledger (channel_id completely stripped!)
gatewayAccountRoutes.get("/usage", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const rawLimit = Number(c.req.query("limit") || 50);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 50;

  const [logs, ledger] = await Promise.all([
    listUserUsageLogs(c.env.DB, auth.username, limit),
    listUserLedger(c.env.DB, auth.username, Math.min(limit, 50)),
  ]);

  return c.json({
    ok: true as const,
    logs,
    ledger,
  });
});
