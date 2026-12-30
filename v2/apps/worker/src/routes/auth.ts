import { Hono } from "hono";
import { timingSafeEqual, type Env } from "../env.js";
import {
  checkIpRegisterQuota,
  getTurnstileSitekey,
  recordIpRegistration,
  validateRegistrationEmail,
  verifyTurnstileToken,
} from "../lib/email-guard.js";
import { getClientIpPrefix, hashClientIp } from "../lib/shield.js";
import { normalizePartnerCode, verifyPartnerLandingToken } from "../lib/partner-token.js";
import { isAdminUsername } from "../lib/rate-overrides.js";
import { getUserSubscription, loadPriceShieldPolicy, redeemActivationCode } from "../lib/price-shield.js";
import {
  deleteVaultSiteItem,
  ensureVaultSiteItemsTable,
  getVaultSiteItem,
  getVaultSummary,
  upsertVaultSiteItem,
} from "../lib/e2ee-vault.js";

export const authRoutes = new Hono<{ Bindings: Env }>();

const KV_CANONICAL_PREFIX = "ce:";
// Raised from 2 -> 12 (protected by Turnstile + canonical email dedup) so developers behind
// shared X/Twitter proxy nodes or office NATs do not immediately hit HTTP 429 on user #3.
const REGISTER_DAILY_IP_LIMIT = 12;

const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{2,63}$/;
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SEC * 1000;
const MAX_VAULT_CIPHER_CHARS = 480_000;

const KV_USER_PREFIX = "u:";
const KV_SESSION_PREFIX = "s:";
const LOGIN_FAIL_WINDOW_SEC = 15 * 60;
const LOGIN_FAIL_IP_LIMIT = 15;
const LOGIN_FAIL_USER_LIMIT = 8;
const isolateLoginFailures = new Map<string, { count: number; expiresAtMs: number }>();

export function resetAuthLoginRateLimitForTests(): void {
  isolateLoginFailures.clear();
}

async function getLoginFailureState(
  env: Env,
  key: string,
  nowMs = Date.now(),
): Promise<{ count: number; expiresAtMs: number }> {
  let localCount = 0;
  let localExp = 0;
  const local = isolateLoginFailures.get(key);
  if (local) {
    if (local.expiresAtMs > nowMs) {
      localCount = local.count;
      localExp = local.expiresAtMs;
    } else {
      isolateLoginFailures.delete(key);
    }
  }
  if (env.AUTH_KV) {
    try {
      const raw = await env.AUTH_KV.get(key);
      if (raw) {
        let kvCount = 0;
        let kvExp = nowMs + LOGIN_FAIL_WINDOW_SEC * 1000;
        if (raw.startsWith("{")) {
          const parsed = JSON.parse(raw) as { count?: number; expiresAtMs?: number };
          kvCount = Math.max(0, Math.trunc(Number(parsed.count) || 0));
          kvExp = Math.trunc(Number(parsed.expiresAtMs) || 0);
          if (kvExp <= nowMs) {
            kvCount = 0;
            kvExp = 0;
          }
        } else {
          kvCount = Math.max(0, Number.parseInt(raw, 10) || 0);
        }
        if (kvCount > localCount) {
          return { count: kvCount, expiresAtMs: kvExp || localExp || nowMs + LOGIN_FAIL_WINDOW_SEC * 1000 };
        }
        if (kvCount === localCount && kvExp > localExp) {
          return { count: localCount, expiresAtMs: kvExp };
        }
      }
    } catch {
      return { count: localCount, expiresAtMs: localExp };
    }
  }
  return { count: localCount, expiresAtMs: localExp };
}

async function recordLoginFailure(
  env: Env,
  key: string,
  prevState: { count: number; expiresAtMs: number },
  nowMs = Date.now(),
): Promise<void> {
  const next = prevState.count + 1;
  const expiresAtMs = nowMs + LOGIN_FAIL_WINDOW_SEC * 1000;
  if (isolateLoginFailures.size > 4000) {
    isolateLoginFailures.clear();
  }
  isolateLoginFailures.set(key, { count: next, expiresAtMs });
  if (env.AUTH_KV) {
    try {
      await env.AUTH_KV.put(key, JSON.stringify({ count: next, expiresAtMs }), {
        expirationTtl: LOGIN_FAIL_WINDOW_SEC,
      });
    } catch {
      // non-fatal KV write error
    }
  }
}

async function clearLoginFailure(env: Env, key: string): Promise<void> {
  isolateLoginFailures.delete(key);
  if (env.AUTH_KV) {
    try {
      await env.AUTH_KV.delete(key);
    } catch {
      // non-fatal
    }
  }
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(new Uint8Array(digest));
}

async function signHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toHex(new Uint8Array(sigBuf));
}

async function dispatchCompareRegisterWebhook(env: Env, email: string): Promise<void> {
  const secret = (env.RADAR_WEBHOOK_SECRET || "").trim() || (env.RADAR_RECEIPT_SECRET || "").trim();
  if (!secret || !email || !email.includes("@")) return;
  const webhookUrl =
    (env.FREE_RADAR_WEBHOOK_URL || "").trim() || "https://free.agentied.top/api/welfare/webhooks/radar-verified";
  const ts = Math.floor(Date.now() / 1000);
  const emailHash = (await sha256Hex(email)).slice(0, 24);
  const bodyStr = JSON.stringify({
    event_id: `cmp_reg:${emailHash}`,
    email,
    host: "free.agentied.top",
    base_url: "https://free.agentied.top",
    action: "compare_register",
    passed: true,
    ts,
  });
  try {
    const hex = await signHmacSha256Hex(secret, bodyStr);
    await fetch(webhookUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Welfare-Signature": `sha256=${hex}`,
        "X-Welfare-Timestamp": String(ts),
      },
      body: bodyStr,
      signal: AbortSignal.timeout(4500),
    });
  } catch {
    // Best-effort welfare sync must never block RelayPrice registration
  }
}

async function hashAuthProof(proof: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(proof), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(`rp_srv:${saltHex}`),
      iterations: 60_000,
    },
    baseKey,
    256,
  );
  return toHex(new Uint8Array(bits));
}

interface UserRecord {
  id?: number;
  username: string;
  display_name: string;
  auth_salt: string;
  auth_hash: string;
  vault_salt: string;
  vault_cipher: string | null;
  vault_iv: string | null;
  vault_version: number;
  site_count: number;
  created_at: string;
  updated_at: string;
}

interface KvSessionRecord {
  username: string;
  expires_at: string;
  created_at: string;
}

function serializeUser(u: UserRecord, env?: Env) {
  return {
    username: u.username,
    displayName: u.display_name,
    vaultSalt: u.vault_salt,
    vaultVersion: u.vault_version,
    siteCount: u.site_count,
    updatedAt: u.updated_at,
    isAdmin: isAdminUsername(u.username, env),
  };
}

function friendlyStorageError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || "");
  if (/row write limit|D1_ERROR|quota/i.test(msg)) {
    return "云端数据库今日写入额度已满，请稍后再试（本机记录不受影响）";
  }
  return "云端服务暂时繁忙，请稍后重试";
}

// --- Storage Abstraction: Prefer isolated Cloudflare KV (AUTH_KV), fallback cleanly to D1 ---

async function findUser(env: Env, username: string): Promise<{ user: UserRecord; fromD1: boolean } | null> {
  if (env.AUTH_KV) {
    const raw = await env.AUTH_KV.get<UserRecord>(`${KV_USER_PREFIX}${username}`, "json");
    if (raw) return { user: raw, fromD1: false };
    // Read-only fallback to D1 so any pre-migration account can still log in and auto-migrate to KV
    try {
      const row = await env.DB.prepare(
        `SELECT id, username, display_name, auth_salt, auth_hash, vault_salt,
                vault_cipher, vault_iv, vault_version, site_count, created_at, updated_at
         FROM user_accounts WHERE username = ? LIMIT 1`,
      )
        .bind(username)
        .first<UserRecord>();
      if (row) return { user: row, fromD1: true };
    } catch {
      // ignore D1 read errors if KV is primary
    }
    return null;
  }

  const row = await env.DB.prepare(
    `SELECT id, username, display_name, auth_salt, auth_hash, vault_salt,
            vault_cipher, vault_iv, vault_version, site_count, created_at, updated_at
     FROM user_accounts WHERE username = ? LIMIT 1`,
  )
    .bind(username)
    .first<UserRecord>();
  return row ? { user: row, fromD1: true } : null;
}

async function saveUserKv(kv: KVNamespace, user: UserRecord): Promise<void> {
  await kv.put(`${KV_USER_PREFIX}${user.username}`, JSON.stringify(user));
}

async function createSession(env: Env, user: UserRecord): Promise<string> {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const exp = new Date(now.getTime() + SESSION_TTL_MS);

  if (env.AUTH_KV) {
    const rec: KvSessionRecord = {
      username: user.username,
      expires_at: exp.toISOString(),
      created_at: now.toISOString(),
    };
    await env.AUTH_KV.put(`${KV_SESSION_PREFIX}${tokenHash}`, JSON.stringify(rec), {
      expirationTtl: SESSION_TTL_SEC,
    });
    return token;
  }

  await env.DB.prepare(
    "INSERT INTO user_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(tokenHash, user.id, exp.toISOString(), now.toISOString())
    .run();
  return token;
}

async function authenticateBearer(
  env: Env,
  authHeader: string | undefined,
): Promise<{ user: UserRecord; tokenHash: string; viaKv: boolean } | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (token.length < 32 || token.length > 128) return null;
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();

  if (env.AUTH_KV) {
    const sess = await env.AUTH_KV.get<KvSessionRecord>(`${KV_SESSION_PREFIX}${tokenHash}`, "json");
    if (sess && sess.expires_at > nowIso) {
      const user = await env.AUTH_KV.get<UserRecord>(`${KV_USER_PREFIX}${sess.username}`, "json");
      // Re-registering an email must not reconnect an earlier account's sessions.
      if (user && (!sess.created_at || Date.parse(sess.created_at) >= Date.parse(user.created_at))) {
        return { user, tokenHash, viaKv: true };
      }
    }
    // Read-only fallback to D1 sessions for existing logged-in browsers
    try {
      const row = await env.DB.prepare(
        `SELECT u.id, u.username, u.display_name, u.auth_salt, u.auth_hash, u.vault_salt,
                u.vault_cipher, u.vault_iv, u.vault_version, u.site_count, u.created_at, u.updated_at
         FROM user_sessions s
         JOIN user_accounts u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?
         LIMIT 1`,
      )
        .bind(tokenHash, nowIso)
        .first<UserRecord>();
      if (row) {
        // Also check if a newer version already lives in KV
        const kvUser = await env.AUTH_KV.get<UserRecord>(`${KV_USER_PREFIX}${row.username}`, "json");
        return { user: kvUser ?? row, tokenHash, viaKv: Boolean(kvUser) };
      }
    } catch {
      // ignore D1 fallback errors
    }
    return null;
  }

  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.auth_salt, u.auth_hash, u.vault_salt,
            u.vault_cipher, u.vault_iv, u.vault_version, u.site_count, u.created_at, u.updated_at
     FROM user_sessions s
     JOIN user_accounts u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?
     LIMIT 1`,
  )
    .bind(tokenHash, nowIso)
    .first<UserRecord>();
  if (!row) return null;
  return { user: row, tokenHash, viaKv: false };
}

/**
 * GET /api/v1/auth/config
 * Public authentication & Turnstile widget metadata for the web client.
 */
authRoutes.get("/auth/config", (c) => {
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    ok: true as const,
    turnstileSitekey: getTurnstileSitekey(c.env),
    strictAuthGate: true,
    registerDailyIpLimit: REGISTER_DAILY_IP_LIMIT,
    emailRequired: true,
  });
});

/**
 * GET /api/v1/auth/welfare-check?email=...
 * HMAC-authenticated endpoint for free.agentied.top to verify whether an email
 * has registered on RelayPrice (stored in AUTH_KV, with read-only D1 fallback).
 */
authRoutes.get("/auth/welfare-check", async (c) => {
  const secret = (c.env.RADAR_WEBHOOK_SECRET || "").trim() || (c.env.RADAR_RECEIPT_SECRET || "").trim();
  if (!secret) {
    return c.json({ ok: false, error: "welfare check secret not configured" }, 503);
  }
  const email = String(c.req.query("email") || "").trim().toLowerCase();
  const tsStr = String(c.req.header("x-welfare-timestamp") || "").trim();
  const sigHdr = String(c.req.header("x-welfare-signature") || "").trim().toLowerCase();
  const tsNum = Number.parseInt(tsStr, 10);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!email || !email.includes("@") || !Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) {
    return c.json({ ok: false, error: "invalid email or expired timestamp" }, 400);
  }
  const cleanSig = sigHdr.startsWith("sha256=") ? sigHdr.slice(7) : sigHdr;
  const expectedSig = await signHmacSha256Hex(secret, `${tsStr}:${email}`);
  if (!cleanSig || !(await timingSafeEqual(cleanSig, expectedSig))) {
    return c.json({ ok: false, error: "forbidden" }, 403);
  }

  let registered = false;
  const direct = await findUser(c.env, email);
  if (direct) {
    registered = true;
  } else if (c.env.AUTH_KV) {
    const emailCheck = validateRegistrationEmail(email);
    if (emailCheck.ok) {
      const aliasOwner = await c.env.AUTH_KV.get(`${KV_CANONICAL_PREFIX}${emailCheck.canonicalEmail}`);
      if (aliasOwner) registered = true;
    }
  }
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, registered, email });
});

/**
 * POST /api/v1/auth/register
 * Registers a zero-knowledge account gated by Turnstile, real non-disposable email,
 * canonical email dedup, and per-IP daily quota. Server NEVER receives plaintext password or API keys.
 */
authRoutes.post("/auth/register", async (c) => {
  let body: {
    username?: string;
    displayName?: string;
    authProof?: string;
    vaultSalt?: string;
    vaultCipher?: string | null;
    vaultIv?: string | null;
    siteCount?: number;
    turnstileToken?: string;
    "cf-turnstile-response"?: string;
    partnerCode?: string;
    partnerConfirmed?: boolean;
    partnerSourcePath?: string;
    partnerLandingToken?: string;
    partnerEntryMode?: "link" | "manual_code";
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "请求体格式无效" }, 400);
  }

  const clientIp = (c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "local")
    .split(",")[0]
    ?.trim() || "local";
  const tsToken = String(body.turnstileToken || body["cf-turnstile-response"] || "").trim();
  const tsCheck = await verifyTurnstileToken(c.env, tsToken, "signup", clientIp);
  if (!tsCheck.ok) {
    return c.json({ ok: false, code: "turnstile_failed", error: tsCheck.error }, 403);
  }

  const rawUsername = String(body.username || "").trim().toLowerCase();
  const emailCheck = validateRegistrationEmail(rawUsername);
  if (!emailCheck.ok) {
    return c.json({ ok: false, code: emailCheck.code, error: emailCheck.error }, 400);
  }
  const username = emailCheck.email;
  const canonicalEmail = emailCheck.canonicalEmail;

  const displayName = String(body.displayName || username.split("@")[0] || username).trim().slice(0, 32) || username;
  const authProof = String(body.authProof || "").trim();
  const vaultSalt = String(body.vaultSalt || "").trim();
  const vaultCipher = body.vaultCipher ? String(body.vaultCipher) : null;
  const vaultIv = body.vaultIv ? String(body.vaultIv).trim() : null;
  const siteCount = Math.max(0, Math.min(500, Math.floor(Number(body.siteCount || 0) || 0)));

  if (!USERNAME_RE.test(username)) {
    return c.json({ ok: false, error: "邮箱格式无效（需为 6–64 位合法邮箱）" }, 400);
  }
  if (authProof.length < 32 || authProof.length > 256) {
    return c.json({ ok: false, error: "认证凭证无效" }, 400);
  }
  if (vaultSalt.length < 16 || vaultSalt.length > 128) {
    return c.json({ ok: false, error: "加密参数无效" }, 400);
  }
  if (vaultCipher && vaultCipher.length > MAX_VAULT_CIPHER_CHARS) {
    return c.json({ ok: false, error: "同步数据超出上限（最大 450KB）" }, 413);
  }

  const ipHash = await hashClientIp(c, c.env);
  const ipQuota = await checkIpRegisterQuota(c.env, ipHash, REGISTER_DAILY_IP_LIMIT);
  if (!ipQuota.allowed) {
    c.header("Retry-After", "86400");
    return c.json(
      {
        ok: false,
        code: "ip_register_limit",
        error: `当前网络今日注册已达上限（每个 IP 每日最多注册 ${REGISTER_DAILY_IP_LIMIT} 个账号），请明天再试或直接登录已有账号`,
      },
      429,
    );
  }

  try {
    const existing = await findUser(c.env, username);
    if (existing) {
      return c.json({ ok: false, error: "该邮箱已注册，请直接登录" }, 409);
    }
    if (c.env.AUTH_KV) {
      const aliasOwner = await c.env.AUTH_KV.get(`${KV_CANONICAL_PREFIX}${canonicalEmail}`);
      if (aliasOwner) {
        return c.json({ ok: false, error: "该邮箱（或其别名）已注册过账号，请直接登录" }, 409);
      }
    }

    const authSalt = randomHex(16);
    const authHash = await hashAuthProof(authProof, authSalt);
    const nowIso = new Date().toISOString();
    const initialVer = vaultCipher ? 1 : 0;

    const user: UserRecord = {
      username,
      display_name: displayName,
      auth_salt: authSalt,
      auth_hash: authHash,
      vault_salt: vaultSalt,
      vault_cipher: vaultCipher,
      vault_iv: vaultIv,
      vault_version: initialVer,
      site_count: siteCount,
      created_at: nowIso,
      updated_at: nowIso,
    };

    if (c.env.AUTH_KV) {
      await saveUserKv(c.env.AUTH_KV, user);
      await c.env.AUTH_KV.put(`${KV_CANONICAL_PREFIX}${canonicalEmail}`, username);
    } else {
      const ins = await c.env.DB.prepare(
        `INSERT INTO user_accounts
           (username, display_name, auth_salt, auth_hash, vault_salt, vault_cipher, vault_iv, vault_version, site_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          username,
          displayName,
          authSalt,
          authHash,
          vaultSalt,
          vaultCipher,
          vaultIv,
          initialVer,
          siteCount,
          nowIso,
          nowIso,
        )
        .run();
      const userId = Number(ins.meta.last_row_id || 0);
      if (!userId) {
        return c.json({ ok: false, error: "注册失败，请重试" }, 500);
      }
      user.id = userId;
    }

    await recordIpRegistration(c.env, ipQuota.key, ipQuota.used);

    // Optional explicit new-user partner attribution:
    // Strictly gated to /api + explicit user confirmation + valid HMAC landing token
    // + anti-farming check (never binds previously existing wallets, orders, or deleted/tombstoned emails).
    let boundPartnerCode: string | null = null;
    const normPartnerCode = normalizePartnerCode(body.partnerCode);
    const rawPartnerSource = String(body.partnerSourcePath || "").trim();
    const entryMode = body.partnerEntryMode === "manual_code" ? "manual_code" : "link";
    if (
      body.partnerConfirmed === true &&
      normPartnerCode &&
      (rawPartnerSource === "/api" || rawPartnerSource === "/api/") &&
      c.env.DB
    ) {
      const ipPrefix = getClientIpPrefix(c);
      const tokenValid = await verifyPartnerLandingToken(
        c.env,
        body.partnerLandingToken,
        normPartnerCode,
        ipPrefix,
      );
      if (tokenValid) {
        try {
          const [partnerRow, priorAttr, priorWallet, priorOrder] = await Promise.all([
            c.env.DB.prepare(
              `SELECT code, attribution_window_days
               FROM gw_partners
               WHERE code = ?
                 AND status = 'active'
                 AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))`,
            )
              .bind(normPartnerCode)
              .first<{ code: string; attribution_window_days: number }>(),
            c.env.DB.prepare(
              `SELECT username FROM gw_partner_attributions
               WHERE username = ? OR (canonical_email != '' AND canonical_email = ?)
               LIMIT 1`,
            )
              .bind(username, canonicalEmail)
              .first<{ username: string }>(),
            c.env.DB.prepare(`SELECT username FROM api_wallets WHERE username = ? LIMIT 1`)
              .bind(username)
              .first<{ username: string }>()
              .catch(() => null),
            c.env.DB.prepare(`SELECT username FROM gw_orders WHERE username = ? LIMIT 1`)
              .bind(username)
              .first<{ username: string }>()
              .catch(() => null),
          ]);

          if (partnerRow && !priorAttr && !priorWallet && !priorOrder) {
            const days = Math.max(1, Math.min(365, Math.trunc(Number(partnerRow.attribution_window_days) || 180)));
            const insAttr = await c.env.DB.prepare(
              `INSERT OR IGNORE INTO gw_partner_attributions
                 (username, canonical_email, partner_code, confirmed_explicitly, source_path, entry_mode, bound_at, expires_at)
               VALUES (?, ?, ?, 1, '/api', ?, datetime('now'), datetime('now', '+' || ? || ' days'))`,
            )
              .bind(username, canonicalEmail, partnerRow.code, entryMode, String(days))
              .run();
            if (Number(insAttr.meta.changes || 0) > 0) {
              boundPartnerCode = partnerRow.code;
            }
          }
        } catch (attrErr) {
          const msg = attrErr instanceof Error ? attrErr.message : String(attrErr);
          if (!/no such table/i.test(msg)) {
            console.error("auth_register_partner_bind_error:", msg);
          }
        }
      }
    }

    const hookPromise = dispatchCompareRegisterWebhook(c.env, username);
    let hasWaitUntil = false;
    try {
      if (c.executionCtx && typeof c.executionCtx.waitUntil === "function") {
        c.executionCtx.waitUntil(hookPromise);
        hasWaitUntil = true;
      }
    } catch {
      hasWaitUntil = false;
    }
    if (!hasWaitUntil) {
      await hookPromise;
    }

    const token = await createSession(c.env, user);
    return c.json({
      ok: true,
      token,
      user: serializeUser(user, c.env),
      partnerBound: boundPartnerCode,
      vault: {
        cipher: vaultCipher,
        iv: vaultIv,
        version: initialVer,
      },
    });
  } catch (err) {
    console.error("auth_register_error:", err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: friendlyStorageError(err) }, 500);
  }
});

/**
 * POST /api/v1/auth/login
 */
authRoutes.post("/auth/login", async (c) => {
  let body: {
    username?: string;
    authProof?: string;
    turnstileToken?: string;
    "cf-turnstile-response"?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "请求体格式无效" }, 400);
  }

  const clientIp = (c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "local")
    .split(",")[0]
    ?.trim() || "local";
  const tsToken = String(body.turnstileToken || body["cf-turnstile-response"] || "").trim();
  const tsCheck = await verifyTurnstileToken(c.env, tsToken, "login", clientIp);
  if (!tsCheck.ok) {
    return c.json({ ok: false, code: "turnstile_failed", error: tsCheck.error }, 403);
  }

  const username = String(body.username || "").trim().toLowerCase();
  const authProof = String(body.authProof || "").trim();
  if (!username || authProof.length < 32) {
    return c.json({ ok: false, error: "请输入账号与密码" }, 400);
  }

  const ipHash = await hashClientIp(c, c.env);
  const ipFailKey = `lfail:ip:${ipHash}`;
  const userFailKey = `lfail:u:${await sha256Hex(username)}`;
  const nowMs = Date.now();
  const [ipFailState, userFailState] = await Promise.all([
    getLoginFailureState(c.env, ipFailKey, nowMs),
    getLoginFailureState(c.env, userFailKey, nowMs),
  ]);
  const ipBlocked = ipFailState.count >= LOGIN_FAIL_IP_LIMIT;
  const userBlocked = userFailState.count >= LOGIN_FAIL_USER_LIMIT;
  if (ipBlocked || userBlocked) {
    const blockingExpMs = Math.max(
      ipBlocked ? ipFailState.expiresAtMs : 0,
      userBlocked ? userFailState.expiresAtMs : 0,
    );
    const retryAfterSec = Math.max(
      1,
      Math.min(LOGIN_FAIL_WINDOW_SEC, Math.ceil((blockingExpMs - nowMs) / 1000)),
    );
    c.header("Retry-After", String(retryAfterSec));
    return c.json(
      {
        ok: false,
        code: "login_rate_limited",
        error: userBlocked
          ? "该账号登录失败次数过多，请稍后再试"
          : "当前网络登录失败次数过多，请稍后再试",
      },
      429,
    );
  }

  try {
    const found = await findUser(c.env, username);
    if (!found) {
      await Promise.all([
        recordLoginFailure(c.env, ipFailKey, ipFailState, nowMs),
        recordLoginFailure(c.env, userFailKey, userFailState, nowMs),
      ]);
      return c.json({ ok: false, error: "账号或密码不正确" }, 401);
    }
    const { user, fromD1 } = found;

    const candidate = await hashAuthProof(authProof, user.auth_salt);
    const ok = await timingSafeEqual(candidate, user.auth_hash);
    if (!ok) {
      await Promise.all([
        recordLoginFailure(c.env, ipFailKey, ipFailState, nowMs),
        recordLoginFailure(c.env, userFailKey, userFailState, nowMs),
      ]);
      return c.json({ ok: false, error: "账号或密码不正确" }, 401);
    }

    if (userFailState.count > 0) {
      await clearLoginFailure(c.env, userFailKey);
    }

    if (c.env.AUTH_KV) {
      // Seamlessly migrate legacy D1 account into AUTH_KV on first login
      if (fromD1) {
        await saveUserKv(c.env.AUTH_KV, user);
      }
    } else if (user.id) {
      await c.env.DB.prepare("DELETE FROM user_sessions WHERE user_id = ? AND expires_at <= ?")
        .bind(user.id, new Date().toISOString())
        .run();
    }

    const token = await createSession(c.env, user);
    return c.json({
      ok: true,
      token,
      user: serializeUser(user, c.env),
      vault: {
        cipher: user.vault_cipher,
        iv: user.vault_iv,
        version: user.vault_version,
      },
    });
  } catch (err) {
    console.error("auth_login_error:", err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: friendlyStorageError(err) }, 500);
  }
});

/**
 * GET /api/v1/auth/me
 * Returns current signed-in user metadata and latest encrypted vault blob.
 */
authRoutes.get("/auth/me", async (c) => {
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "登录状态已过期，请重新登录" }, 401);
  }
  const { user } = authed;
  return c.json({
    ok: true,
    user: serializeUser(user, c.env),
    vault: {
      cipher: user.vault_cipher,
      iv: user.vault_iv,
      version: user.vault_version,
    },
  });
});

/**
 * PUT /api/v1/auth/vault
 * Saves client-side AES-256-GCM encrypted vault blob (sites, accounts, keys).
 */
authRoutes.put("/auth/vault", async (c) => {
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "请先登录后再同步云端档案" }, 401);
  }
  let body: { vaultCipher?: string; vaultIv?: string; siteCount?: number; displayName?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "请求体格式无效" }, 400);
  }

  const cipher = String(body.vaultCipher || "").trim();
  const iv = String(body.vaultIv || "").trim();
  const siteCount = Math.max(0, Math.min(500, Math.floor(Number(body.siteCount || 0) || 0)));
  const displayName = body.displayName ? String(body.displayName).trim().slice(0, 32) : authed.user.display_name;

  if (!cipher || !iv || iv.length < 12 || iv.length > 64) {
    return c.json({ ok: false, error: "缺少有效加密密文" }, 400);
  }
  if (cipher.length > MAX_VAULT_CIPHER_CHARS) {
    return c.json({ ok: false, error: "同步数据超出上限（最大 450KB）" }, 413);
  }

  const nowIso = new Date().toISOString();
  const nextVer = authed.user.vault_version + 1;

  try {
    if (c.env.AUTH_KV) {
      const updated: UserRecord = {
        ...authed.user,
        vault_cipher: cipher,
        vault_iv: iv,
        vault_version: nextVer,
        site_count: siteCount,
        display_name: displayName,
        updated_at: nowIso,
      };
      await saveUserKv(c.env.AUTH_KV, updated);
    } else {
      await c.env.DB.prepare(
        `UPDATE user_accounts
         SET vault_cipher = ?, vault_iv = ?, vault_version = ?, site_count = ?, display_name = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(cipher, iv, nextVer, siteCount, displayName, nowIso, authed.user.id)
        .run();
    }

    return c.json({
      ok: true,
      vaultVersion: nextVer,
      siteCount,
      updatedAt: nowIso,
    });
  } catch (err) {
    console.error("auth_vault_put_error:", err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: friendlyStorageError(err) }, 500);
  }
});

/**
 * POST /api/v1/auth/logout
 */
authRoutes.post("/auth/logout", async (c) => {
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (authed) {
    try {
      if (c.env.AUTH_KV) {
        await c.env.AUTH_KV.delete(`${KV_SESSION_PREFIX}${authed.tokenHash}`);
      } else {
        await c.env.DB.prepare("DELETE FROM user_sessions WHERE token_hash = ?").bind(authed.tokenHash).run();
      }
    } catch {
      // best-effort logout cleanup
    }
  }
  return c.json({ ok: true });
});

/**
 * DELETE /api/v1/auth/vault
 * Clears encrypted cloud vault ciphertext while keeping the user account active.
 */
authRoutes.delete("/auth/vault", async (c) => {
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "登录状态已过期，请重新登录" }, 401);
  }

  const nextVer = authed.user.vault_version + 1;
  const nowIso = new Date().toISOString();

  try {
    if (c.env.AUTH_KV) {
      const updated: UserRecord = {
        ...authed.user,
        vault_cipher: null,
        vault_iv: null,
        site_count: 0,
        vault_version: nextVer,
        updated_at: nowIso,
      };
      await saveUserKv(c.env.AUTH_KV, updated);
    } else {
      await c.env.DB.prepare(
        `UPDATE user_accounts
         SET vault_cipher = NULL, vault_iv = NULL, site_count = 0, vault_version = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(nextVer, nowIso, authed.user.id)
        .run();
    }

    return c.json({ ok: true, vaultVersion: nextVer });
  } catch (err) {
    console.error("auth_vault_del_error:", err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: friendlyStorageError(err) }, 500);
  }
});

/**
 * DELETE /api/v1/auth/account
 * Re-verifies password proof and permanently deletes user sessions + account.
 */
authRoutes.delete("/auth/account", async (c) => {
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "登录状态已过期，请重新登录" }, 401);
  }

  let body: { authProof?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "请求体格式无效" }, 400);
  }

  const authProof = String(body.authProof || "").trim();
  if (authProof.length < 32 || authProof.length > 256) {
    return c.json({ ok: false, error: "请输入当前登录密码以确认注销" }, 400);
  }

  const candidate = await hashAuthProof(authProof, authed.user.auth_salt);
  const ok = await timingSafeEqual(candidate, authed.user.auth_hash);
  if (!ok) {
    return c.json({ ok: false, error: "密码验证失败，无法注销账号" }, 401);
  }

  try {
    const { username, id } = authed.user;
    // Pre-inspect gateway schema BEFORE deleting anything so we commit ALL D1 cleanup
    // (vault + gateway key revocation + wallet freeze + sessions + account) in ONE atomic db.batch().
    // A broken partial migration (only one of api_keys / api_wallets present) fails closed cleanly.
    await ensureVaultSiteItemsTable(c.env);
    const gwTablesCheck = await c.env.DB.prepare(
      `SELECT
         EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_keys') AS has_keys,
         EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_wallets') AS has_wallets`,
    ).first<{ has_keys?: number; has_wallets?: number }>();
    const hasApiKeys = Number(gwTablesCheck?.has_keys ?? 0) === 1;
    const hasApiWallets = Number(gwTablesCheck?.has_wallets ?? 0) === 1;
    if (hasApiKeys !== hasApiWallets) {
      console.error("auth_account_del_partial_schema:", { hasApiKeys, hasApiWallets });
      return c.json({ ok: false, error: "账户网关存储迁移不完整，已中止注销，请联系管理员" }, 503);
    }

    const cleanup: D1PreparedStatement[] = [
      c.env.DB.prepare("DELETE FROM vault_site_items WHERE owner_key = ?").bind(`u:${username}`),
    ];
    if (hasApiKeys && hasApiWallets) {
      cleanup.push(
        c.env.DB.prepare(
          "UPDATE api_keys SET status = 'revoked', updated_at = datetime('now') WHERE username = ? AND status != 'revoked'",
        ).bind(username),
        c.env.DB.prepare(
          "UPDATE api_wallets SET status = 'frozen', updated_at = datetime('now') WHERE username = ? AND status != 'frozen'",
        ).bind(username),
      );
    }
    if (id) {
      cleanup.push(
        c.env.DB.prepare("DELETE FROM user_sessions WHERE user_id = ?").bind(id),
        c.env.DB.prepare("DELETE FROM user_accounts WHERE id = ?").bind(id),
      );
    }
    const results = await c.env.DB.batch(cleanup);
    if (results.some((result) => !result.success)) throw new Error("D1 account cleanup failed");

    // Tombstone any active partner attribution so deleting & re-registering cannot silently inherit
    // or farm referral commissions on a recycled email address.
    try {
      await c.env.DB.prepare(
        `UPDATE gw_partner_attributions
         SET revoked_at = datetime('now')
         WHERE username = ? AND revoked_at IS NULL`,
      )
        .bind(username)
        .run();
    } catch (attrRevokeErr) {
      const msg = attrRevokeErr instanceof Error ? attrRevokeErr.message : String(attrRevokeErr);
      if (!/no such table/i.test(msg)) {
        console.error("auth_account_del_partner_revoke_warn:", msg);
      }
    }

    // Cross-store KV cleanup: all D1 statements above are idempotent, so delete canonical alias first,
    // then user record (which immediately invalidates all sessions on read), and finally the current session token.
    // If alias or user deletion fails transiently, the caller can safely retry DELETE /auth/account with the same token.
    const kv = c.env.AUTH_KV;
    if (kv) {
      const emailCheck = validateRegistrationEmail(username);
      if (emailCheck.ok) {
        const aliasKey = `${KV_CANONICAL_PREFIX}${emailCheck.canonicalEmail}`;
        if ((await kv.get(aliasKey)) === username) await kv.delete(aliasKey);
      }
      await kv.delete(`${KV_USER_PREFIX}${username}`);
      // Once `u:${username}` is deleted, authentication already rejects all sessions for this user;
      // a transient failure deleting the redundant session key must not misreport account deletion as 500.
      try {
        await kv.delete(`${KV_SESSION_PREFIX}${authed.tokenHash}`);
      } catch (sessErr) {
        console.error(
          "auth_account_del_kv_session_cleanup_warn:",
          sessErr instanceof Error ? sessErr.message : String(sessErr),
        );
      }
    }
    return c.json({ ok: true });
  } catch (err) {
    console.error("auth_account_del_error:", err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: friendlyStorageError(err) }, 500);
  }
});

/**
 * GET /api/v1/auth/subscription
 * Returns authenticated user's Pro subscription status & expiration.
 */
authRoutes.get("/auth/subscription", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "登录状态已过期，请重新登录" }, 401);
  }
  const username = authed.user.username.toLowerCase();
  const sub = await getUserSubscription(c.env, username);
  // Paid membership is retired: every logged-in user has all former member capabilities for free.
  // `isSubscriber`/`plan` are deprecated aliases for older clients.
  return c.json({
    ok: true as const,
    isMember: true,
    isSubscriber: true,
    plan: "member",
    expiresAt: sub?.expiresAt ?? null,
    source: sub?.source ?? null,
  });
});

/**
 * POST /api/v1/auth/redeem-code
 * Redeems a one-time UUID Pro activation code (`RP-PRO-XXXX-XXXX-XXXX`) atomically.
 */
authRoutes.post("/auth/redeem-code", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) {
    return c.json({ ok: false, error: "请先登录账号后再兑换会员激活码" }, 401);
  }
  const body = (await c.req.json().catch(() => null)) as { code?: unknown } | null;
  const rawCode = typeof body?.code === "string" ? body.code : "";
  const ipHash = await hashClientIp(c, c.env);
  const res = await redeemActivationCode(c.env, authed.user.username, rawCode, ipHash);
  if (!res.ok) {
    return c.json({ ok: false, code: res.code, error: res.error }, res.status);
  }
  return c.json({
    ok: true as const,
    durationDays: res.durationDays,
    subscription: res.subscription,
  });
});

// ================= UNIFIED PER-DOMAIN E2EE CLOUD VAULT (ZERO-KNOWLEDGE) =================

authRoutes.get("/auth/vault/sites/summary", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) return c.json({ ok: false, error: "登录已过期" }, 401);
  const summary = await getVaultSummary(c.env, `u:${authed.user.username}`);
  return c.json({ ok: true as const, ...summary });
});

authRoutes.get("/auth/vault/site/:domain", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) return c.json({ ok: false, error: "登录已过期" }, 401);
  const item = await getVaultSiteItem(c.env, `u:${authed.user.username}`, c.req.param("domain"));
  return c.json({ ok: true as const, item });
});

authRoutes.put("/auth/vault/site/:domain", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) return c.json({ ok: false, error: "登录已过期" }, 401);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ ok: false, error: "invalid_payload" }, 400);
  const res = await upsertVaultSiteItem(c.env, `u:${authed.user.username}`, {
    domain: c.req.param("domain"),
    cipher: String(body.cipher || ""),
    iv: String(body.iv || ""),
    hasCookies: Boolean(body.hasCookies),
    hasKey: Boolean(body.hasKey),
  });
  if (!res.ok) return c.json(res, 400);
  return c.json(res);
});

authRoutes.delete("/auth/vault/site/:domain", async (c) => {
  c.header("Cache-Control", "no-store");
  const authed = await authenticateBearer(c.env, c.req.header("Authorization"));
  if (!authed) return c.json({ ok: false, error: "登录已过期" }, 401);
  await deleteVaultSiteItem(c.env, `u:${authed.user.username}`, c.req.param("domain"));
  return c.json({ ok: true as const });
});
