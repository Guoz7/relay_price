import { Hono, type Context } from "hono";
import { monthlyEstimateCny } from "@relay/shared";
import { type Env, timingSafeEqual } from "../env.js";
import { loadCoreSnapshot, loadModelsSnapshot } from "../lib/snapshot.js";
import {
  ORDER_NO_RE,
  closeUserPaymentOrder,
  createUserPaymentOrder,
  getUserPaymentOrder,
  listUserPaymentOrders,
  parseYuanStringToFen,
  resolvePaymentConfig,
  sanitizeTradeNo,
  settlePaymentOrderAtomically,
  verifyCustomPayWebhookSignature,
  verifyEpaySignature,
} from "../lib/gateway-payments.js";
import {
  buildGatewayApiEndpoints,
  ensureWallet,
  getGatewayPerModelTelemetry,
  getGatewayPublicStatus,
  getPrimaryActiveFreeCampaign,
  getUserFreeQuotaView,
  listModels,
  listUserApiKeys,
  listUserLedger,
  listUserUsageLogs,
  mintUserApiKey,
  reapExpiredHeldOrdersForUser,
  redeemCodeAtomically,
  revokeUserApiKey,
  updateUserApiKey,
} from "../lib/gateway-store.js";
import {
  getAuthenticatedUsername,
  getClientIp,
  getClientIpPrefix,
  hashClientIp,
  isAllowedOrigin,
  isScraperUserAgent,
} from "../lib/shield.js";
import { normalizePartnerCode, signPartnerLandingToken } from "../lib/partner-token.js";
import { clearGatewayInvalidKeyCache } from "./gateway-proxy.js";

export const gatewayAccountRoutes = new Hono<{ Bindings: Env }>();

const REDEEM_MAX_PER_MIN = 10;
const redeemAttempts = new Map<string, number[]>();

const PAY_ORDER_MAX_PER_MIN = 10;
const payOrderAttempts = new Map<string, number[]>();

const PARTNER_LOOKUP_MAX_PER_MIN = 30;
const partnerLookupAttempts = new Map<string, number[]>();

export function resetGatewayRedeemRateLimitForTests(): void {
  redeemAttempts.clear();
}

export function resetGatewayPayRateLimitForTests(): void {
  payOrderAttempts.clear();
}

function checkWindowRateLimit(
  bucket: Map<string, number[]>,
  maxPerMin: number,
  key: string,
  nowMs = Date.now(),
): boolean {
  const windowStart = nowMs - 60_000;
  const recent = (bucket.get(key) ?? []).filter((ts) => ts >= windowStart);
  if (recent.length >= maxPerMin) {
    bucket.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  if (bucket.size > 4000) bucket.clear();
  bucket.set(key, recent);
  return true;
}

function checkRedeemRateLimit(key: string, nowMs = Date.now()): boolean {
  return checkWindowRateLimit(redeemAttempts, REDEEM_MAX_PER_MIN, key, nowMs);
}

function checkPayOrderRateLimit(key: string, nowMs = Date.now()): boolean {
  return checkWindowRateLimit(payOrderAttempts, PAY_ORDER_MAX_PER_MIN, key, nowMs);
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
  const { primaryOrigin, endpoints } = buildGatewayApiEndpoints(c.env, origin);
  const [models, freeCampaign, activeChannelRow, coreSnap, modelsSnap] = await Promise.all([
    listModels(c.env.DB, { includeDisabled: false, includeRecruiting: true }),
    getPrimaryActiveFreeCampaign(c.env.DB),
    c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM api_upstream_channels WHERE status = 'active'")
      .first<{ cnt: number }>()
      .catch(() => null),
    loadCoreSnapshot(c.env).catch(() => null),
    loadModelsSnapshot(c.env).catch(() => null),
  ]);
  const telemetryMap = await getGatewayPerModelTelemetry(c.env.DB, models).catch(
    () => new Map(),
  );
  const payCfg = resolvePaymentConfig(c.env);
  const multiChannelActive = Number(activeChannelRow?.cnt ?? 0) >= 2;
  const corpus = coreSnap?.corpus ?? null;

  c.header("Cache-Control", "public, max-age=60");
  return c.json({
    ok: true as const,
    brandName: "中转雷达 API",
    baseUrl: `${primaryOrigin}/v1`,
    anthropicBaseUrl: primaryOrigin,
    billingUnit: "CNY",
    multiChannelActive,
    marketSummary: corpus
      ? {
          totalIndexedStations: corpus.totalIndexed,
          pricedStations: corpus.pricedStations,
          verifiedStations: corpus.verifiedStations,
          flaggedStations: corpus.flaggedStations,
          anomalyQuotes: corpus.anomalyQuotes,
        }
      : null,
    models: models.map((m) => {
      const isRecruiting = m.supplyStatus === "recruiting" || !m.enabled;
      const key = m.id.toLowerCase();
      const snapModel = modelsSnap?.bySlug.get(key) ?? modelsSnap?.byCanonical.get(key) ?? null;
      const selfMonthlyCny =
        !isRecruiting && (m.inputCnyPerM > 0 || m.outputCnyPerM > 0)
          ? monthlyEstimateCny(m.inputCnyPerM, m.outputCnyPerM, m.cacheReadCnyPerM)
          : null;
      const medianMonthlyCny =
        snapModel && snapModel.medianMonthlyCny != null && snapModel.medianMonthlyCny > 0
          ? Number(snapModel.medianMonthlyCny.toFixed(2))
          : null;
      const normalizedSelfMonthly =
        selfMonthlyCny != null ? Number(selfMonthlyCny.toFixed(2)) : null;
      const savingsVsMedianPct =
        !isRecruiting &&
        medianMonthlyCny != null &&
        normalizedSelfMonthly != null &&
        normalizedSelfMonthly < medianMonthlyCny
          ? Math.max(
              1,
              Math.round(((medianMonthlyCny - normalizedSelfMonthly) / medianMonthlyCny) * 100),
            )
          : null;

      return {
        id: m.id,
        displayName: m.displayName,
        family: m.family,
        supplyStatus: isRecruiting ? ("recruiting" as const) : ("available" as const),
        recruitNote: m.recruitNote ?? null,
        protocols: m.protocols,
        inputCnyPerM: m.inputCnyPerM,
        outputCnyPerM: m.outputCnyPerM,
        cacheReadCnyPerM: m.cacheReadCnyPerM,
        cacheWriteCnyPerM: m.cacheWriteCnyPerM,
        officialInputCnyPerM: m.officialInputCnyPerM,
        officialOutputCnyPerM: m.officialOutputCnyPerM,
        longContextTier: m.longContextTier ?? null,
        contextWindow: m.contextWindow,
        sortOrder: m.sortOrder,
        description: m.description,
        telemetry: isRecruiting ? null : (telemetryMap.get(m.id) ?? null),
        marketBenchmark:
          snapModel && snapModel.stationCount > 0
            ? {
                stationCount: snapModel.stationCount,
                medianMonthlyCny,
                selfMonthlyCny: normalizedSelfMonthly,
                savingsVsMedianPct,
              }
            : normalizedSelfMonthly != null
              ? {
                  stationCount: 0,
                  medianMonthlyCny: null,
                  selfMonthlyCny: normalizedSelfMonthly,
                  savingsVsMedianPct: null,
                }
              : null,
      };
    }),
    freeCampaign,
    apiEndpoints: endpoints,
    rechargeNotice: {
      supportQq: "547366488",
      cardShopUrl: payCfg.cardShopUrl,
      onlinePayAvailable: payCfg.onlinePayAvailable,
      channels: payCfg.channels,
      presetsCny: payCfg.presetsCny,
      minCny: payCfg.minCny,
      maxCny: payCfg.maxCny,
    },
  });
});

// Public gateway status (30s cache, zero supplier/channel leakage)
gatewayAccountRoutes.get("/status", async (c) => {
  const origin = resolvePublicOrigin(c);
  const { endpoints } = buildGatewayApiEndpoints(c.env, origin);
  const status = await getGatewayPublicStatus(c.env.DB, endpoints);

  c.header("Cache-Control", "public, max-age=30");
  return c.json({
    ok: true as const,
    ...status,
  });
});

// Authenticated user free-trial quota status (no-store)
gatewayAccountRoutes.get("/free-quota", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const quota = await getUserFreeQuotaView(c.env.DB, auth.username);
  return c.json({
    ok: true as const,
    ...quota,
  });
});

// Single-sign-on account summary (auto-initializes wallet on first access)
gatewayAccountRoutes.get("/account", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  await reapExpiredHeldOrdersForUser(c.env.DB, auth.username, 10);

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
  if (body.status === "active" && res.key.status === "active") {
    clearGatewayInvalidKeyCache();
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

// ================= ONLINE PAYMENT ORDERS (USER SSO) =================

gatewayAccountRoutes.post("/pay/orders", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  const ipHash = await hashClientIp(c, c.env);
  if (!checkPayOrderRateLimit(`u:${auth.username}`) || !checkPayOrderRateLimit(`ip:${ipHash}`)) {
    c.header("Retry-After", "60");
    return c.json(
      { ok: false, error: "rate_limited", message: "下单过于频繁，请 1 分钟后再试" },
      429,
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const res = await createUserPaymentOrder(c.env.DB, c.env, auth.username, body, {
    publicOrigin: resolvePublicOrigin(c),
    clientIpHash: ipHash,
    clientIp: getClientIp(c),
  });
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }

  return c.json({ ok: true as const, order: res.order }, 201);
});

gatewayAccountRoutes.get("/pay/orders", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const rawLimit = Number(c.req.query("limit") || 20);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.trunc(rawLimit))) : 20;
  const orders = await listUserPaymentOrders(c.env.DB, auth.username, limit);

  return c.json({
    ok: true as const,
    orders,
  });
});

gatewayAccountRoutes.get("/pay/orders/:orderNo", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  const orderNo = c.req.param("orderNo").trim();
  if (!ORDER_NO_RE.test(orderNo)) {
    return c.json({ ok: false, error: "invalid_order_no", message: "无效的订单号" }, 400);
  }

  const order = await getUserPaymentOrder(c.env.DB, auth.username, orderNo);
  if (!order) {
    return c.json({ ok: false, error: "order_not_found", message: "未找到该充值订单" }, 404);
  }
  const wallet = await ensureWallet(c.env.DB, auth.username);

  return c.json({
    ok: true as const,
    order,
    walletBalanceCny: wallet.balanceCny,
  });
});

gatewayAccountRoutes.post("/pay/orders/:orderNo/close", async (c) => {
  const auth = await requireGatewayUsername(c);
  if (!auth.ok) return auth.response;

  if (!verifyMutationOriginIfPresent(c)) {
    return c.json(
      { ok: false, error: "csrf_rejected", message: "跨站请求已被安全策略拦截" },
      403,
    );
  }

  const orderNo = c.req.param("orderNo").trim();
  if (!ORDER_NO_RE.test(orderNo)) {
    return c.json({ ok: false, error: "invalid_order_no", message: "无效的订单号" }, 400);
  }

  const res = await closeUserPaymentOrder(c.env.DB, auth.username, orderNo);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }

  return c.json({
    ok: true as const,
    order: res.order,
  });
});

// ================= PAYMENT GATEWAY CALLBACKS (CRYPTOGRAPHICALLY SIGNED, NO SSO/CSRF) =================

const MAX_NOTIFY_BODY_BYTES = 65_536;

async function readLimitedRequestBodyBytes(
  req: Request,
  maxBytes = MAX_NOTIFY_BODY_BYTES,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; tooLarge: true }> {
  const clRaw = req.headers.get("content-length");
  if (clRaw !== null) {
    const cl = Number(clRaw.trim());
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }
  const body = req.body;
  if (!body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return { ok: true, bytes: merged };
}

const notifyTextDec = new TextDecoder();

async function extractEpayNotifyParams(
  c: Context<{ Bindings: Env }>,
): Promise<{ ok: true; params: Record<string, string> } | { ok: false; tooLarge: true }> {
  const params: Record<string, string> = {};
  try {
    const url = new URL(c.req.url);
    url.searchParams.forEach((v, k) => {
      params[k] = v;
    });
  } catch {
    // ignore malformed URL
  }

  if (c.req.method === "POST") {
    const rawRead = await readLimitedRequestBodyBytes(c.req.raw, MAX_NOTIFY_BODY_BYTES);
    if (!rawRead.ok) {
      return { ok: false, tooLarge: true };
    }
    const ctHeader = c.req.header("content-type") || "";
    const ct = ctHeader.toLowerCase();
    try {
      if (ct.includes("multipart/form-data")) {
        const bodyCopy = new Uint8Array(rawRead.bytes.byteLength);
        bodyCopy.set(rawRead.bytes);
        const fd = await new Response(bodyCopy, {
          headers: { "content-type": ctHeader },
        }).formData();
        fd.forEach((v, k) => {
          if (typeof v === "string") params[k] = v;
        });
      } else if (ct.includes("application/json")) {
        const rawText = notifyTextDec.decode(rawRead.bytes);
        if (rawText.trim()) {
          const parsed = JSON.parse(rawText) as unknown;
          if (isPlainObject(parsed)) {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
                params[k] = String(v);
              }
            }
          }
        }
      } else {
        const rawText = notifyTextDec.decode(rawRead.bytes);
        if (rawText.trim()) {
          const sp = new URLSearchParams(rawText);
          sp.forEach((v, k) => {
            params[k] = v;
          });
        }
      }
    } catch {
      // keep query params parsed so far
    }
  }

  return { ok: true, params };
}

async function handleEpayNotify(c: Context<{ Bindings: Env }>): Promise<Response> {
  c.header("Cache-Control", "no-store");

  const pid = (c.env.PAY_EPAY_PID || "").trim();
  const key = (c.env.PAY_EPAY_KEY || "").trim();
  if (!pid || !key) {
    return c.text("fail", 503);
  }

  const extracted = await extractEpayNotifyParams(c);
  if (!extracted.ok) {
    return c.text("fail", 413);
  }
  const params = extracted.params;

  if (!(await timingSafeEqual((params.pid || "").trim(), pid))) {
    return c.text("fail", 403);
  }
  if (!(await verifyEpaySignature(params, key))) {
    return c.text("fail", 403);
  }
  if ((params.trade_status || "").trim() !== "TRADE_SUCCESS") {
    return c.text("fail", 400);
  }

  const outTradeNo = (params.out_trade_no || "").trim();
  const tradeNo = sanitizeTradeNo(params.trade_no);
  const expectedPayAmountFen = parseYuanStringToFen(params.money);
  if (!ORDER_NO_RE.test(outTradeNo) || !tradeNo || expectedPayAmountFen === null) {
    return c.text("fail", 400);
  }

  try {
    const settled = await settlePaymentOrderAtomically(c.env.DB, {
      orderNo: outTradeNo,
      provider: "epay",
      tradeNo,
      expectedPayAmountFen,
    });
    if (!settled.ok) {
      return c.text("fail", 400);
    }
    return c.text("success", 200);
  } catch {
    return c.text("fail", 503);
  }
}

gatewayAccountRoutes.get("/pay/notify/epay", (c) => handleEpayNotify(c));
gatewayAccountRoutes.post("/pay/notify/epay", (c) => handleEpayNotify(c));

gatewayAccountRoutes.post("/pay/notify/custom", async (c) => {
  c.header("Cache-Control", "no-store");

  const secret = (c.env.PAY_WEBHOOK_SECRET || "").trim();
  if (!secret) {
    return c.json({ ok: false, error: "webhook_not_configured" }, 503);
  }

  const rawRead = await readLimitedRequestBodyBytes(c.req.raw, MAX_NOTIFY_BODY_BYTES);
  if (!rawRead.ok) {
    return c.json({ ok: false, error: "payload_too_large" }, 413);
  }
  const rawBody = notifyTextDec.decode(rawRead.bytes);

  const sigCheck = await verifyCustomPayWebhookSignature({
    timestampHeader: c.req.header("x-pay-timestamp"),
    signatureHeader: c.req.header("x-pay-signature"),
    rawBody,
    secret,
  });
  if (!sigCheck.ok) {
    return c.json({ ok: false, error: sigCheck.error }, 403);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }
  if (!isPlainObject(body)) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const orderNo = typeof body.orderNo === "string" ? body.orderNo.trim() : "";
  const tradeNo = sanitizeTradeNo(body.tradeNo);
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  const amountFen =
    typeof body.amountFen === "number" && Number.isSafeInteger(body.amountFen) && body.amountFen > 0
      ? body.amountFen
      : null;

  if (!ORDER_NO_RE.test(orderNo) || amountFen === null) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  if (!tradeNo) {
    return c.json({ ok: false, error: "invalid_trade_no", message: "支付流水号无效" }, 400);
  }
  if (status !== "paid") {
    return c.json({ ok: false, error: "unsupported_status" }, 400);
  }

  try {
    const settled = await settlePaymentOrderAtomically(c.env.DB, {
      orderNo,
      provider: "custom_webhook",
      tradeNo,
      expectedPayAmountFen: amountFen,
    });
    if (!settled.ok) {
      return c.json({ ok: false, error: settled.error, message: settled.message }, settled.status);
    }
    return c.json({
      ok: true as const,
      alreadyPaid: settled.alreadyPaid,
      order: settled.order,
      walletBalanceCny: settled.wallet.balanceCny,
    });
  } catch {
    return c.json(
      { ok: false, error: "settlement_error", message: "入账暂时失败，请稍后重试" },
      503,
    );
  }
});

// Public read-only partner/invite code check (used ONLY on /api to display honest disclosure
// and mint a short-lived HMAC landingToken that prevents cross-page attribution spoofing).
gatewayAccountRoutes.get("/partner/:code", async (c) => {
  c.header("Cache-Control", "no-store");
  const ua = (c.req.header("user-agent") || "").trim();
  if (ua && isScraperUserAgent(ua, { blockSearchBots: true })) {
    return c.json({ ok: false, error: "forbidden" }, 403);
  }
  const ipHash = await hashClientIp(c, c.env);
  if (!checkWindowRateLimit(partnerLookupAttempts, PARTNER_LOOKUP_MAX_PER_MIN, ipHash)) {
    return c.json({ ok: false, error: "rate_limited", message: "校验过于频繁，请稍后再试" }, 429);
  }

  let rawParam = "";
  try {
    rawParam = decodeURIComponent(c.req.param("code") || "");
  } catch {
    rawParam = c.req.param("code") || "";
  }
  const code = normalizePartnerCode(rawParam);
  if (!code) {
    return c.json({ ok: true as const, valid: false, partner: null });
  }
  try {
    const row = await c.env.DB.prepare(
      `SELECT code, display_name, attribution_window_days
       FROM gw_partners
       WHERE code = ?
         AND status = 'active'
         AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))`,
    )
      .bind(code)
      .first<{
        code: string;
        display_name: string;
        attribution_window_days: number;
      }>();
    if (!row) {
      return c.json({ ok: true as const, valid: false, partner: null });
    }
    const ipPrefix = getClientIpPrefix(c);
    const landingToken = await signPartnerLandingToken(c.env, {
      code: row.code,
      ipPrefix,
      ttlSec: 1800,
    });
    return c.json({
      ok: true as const,
      valid: true,
      partner: {
        code: row.code,
        displayName: row.display_name,
        attributionWindowDays: Math.max(1, Math.min(365, Math.trunc(Number(row.attribution_window_days) || 180))),
        landingToken,
      },
    });
  } catch {
    return c.json({ ok: true as const, valid: false, partner: null });
  }
});
