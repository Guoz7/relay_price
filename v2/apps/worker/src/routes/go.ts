import { Hono } from "hono";
import { type Env, isPrivateHost } from "../env.js";
import {
  authRequiredJson,
  checkAndRecordReveal,
  classifyUaFamily,
  decodeGoTicket,
  encodeGoTicket,
  encodeSiteToken,
  getClientIpPrefix,
  hashClientIp,
  isAllowedOrigin,
  isAuthenticatedUser,
  isScraperUserAgent,
  mintSessionCookie,
  resolveDomainParam,
} from "../lib/shield.js";
import { getSnapshotStationByDomain, isD1QuotaError } from "../lib/snapshot.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";

const VALID_INTENTS = new Set(["visit", "register", "token", "copy_url", "open_window"]);

function renderExpiredRedirectHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>跳转链接已过期 · RelayPrice</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
    .card{max-width:420px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;box-shadow:0 4px 20px rgba(15,23,42,.06);text-align:center}
    h1{font-size:18px;margin:0 0 10px}
    p{font-size:14px;line-height:1.6;color:#475569;margin:0 0 20px}
    a{display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:10px 20px;border-radius:10px}
  </style>
</head>
<body>
  <div class="card">
    <h1>安全跳转链接已失效或已过期</h1>
    <p>为防止恶意批量采集，站外直达票据有效期为 5 分钟且仅限当前网络环境使用。请返回 RelayPrice 页面重新点击打开。</p>
    <a href="/">返回 RelayPrice 首页</a>
  </div>
</body>
</html>`;
}

export const sessionAndRevealRoutes = new Hono<{ Bindings: Env }>();

/**
 * GET /api/v1/session/ping
 * Issues a 30-minute HttpOnly HMAC-signed edge session cookie (`rp_s`) for legitimate browsers.
 */
sessionAndRevealRoutes.get("/session/ping", async (c) => {
  c.header("Cache-Control", "no-store");
  const ua = c.req.header("user-agent");
  if (isScraperUserAgent(ua, { blockSearchBots: true })) {
    return c.json({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取接口" }, 403);
  }

  const origin = c.req.header("origin");
  const secFetchSite = (c.req.header("sec-fetch-site") || "").trim().toLowerCase();
  const rpClient = (c.req.header("x-rp-client") || "").trim();

  if (origin && !isAllowedOrigin(origin, c.env)) {
    return c.json({ ok: false, error: "cross_site_blocked" }, 403);
  }
  const originAllowed = Boolean(origin && isAllowedOrigin(origin, c.env));
  if (secFetchSite === "cross-site" && !originAllowed) {
    return c.json({ ok: false, error: "cross_site_blocked" }, 403);
  }

  const hasBrowserSignal =
    secFetchSite === "same-origin" ||
    secFetchSite === "same-site" ||
    originAllowed ||
    rpClient === "web-v2";

  if (!hasBrowserSignal) {
    return c.json({ ok: false, error: "cross_site_blocked" }, 403);
  }

  await mintSessionCookie(c);
  return c.json({ ok: true });
});

/**
 * POST /api/v1/reveal
 * Rate-limited on-demand reveal for masked/tokenized domains + 5-minute signed /go/:ticket URLs.
 */
sessionAndRevealRoutes.post("/reveal", async (c) => {
  c.header("Cache-Control", "no-store");
  const isLoggedIn = await isAuthenticatedUser(c);
  if (!isLoggedIn) {
    return authRequiredJson(c, "解锁站点真实地址、站内开窗与一键直达需先登录或注册账号");
  }

  const body = (await c.req.json().catch(() => null)) as {
    token?: unknown;
    domain?: unknown;
    intent?: unknown;
  } | null;

  const rawTarget =
    typeof body?.token === "string" && body.token.trim()
      ? body.token.trim()
      : typeof body?.domain === "string"
        ? body.domain.trim()
        : "";
  const rawIntent = typeof body?.intent === "string" ? body.intent.trim().toLowerCase() : "visit";
  const intent = VALID_INTENTS.has(rawIntent) ? rawIntent : "visit";

  const domain = await resolveDomainParam(rawTarget, c.env);
  if (!domain || isPrivateHost(domain)) {
    return c.json({ ok: false, error: "invalid_site_token", message: "无效的站点标识" }, 400);
  }

  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, domain);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  let row: { domain: string; server_address: string | null } | null = null;
  const snapStation = await getSnapshotStationByDomain(c.env, domain);
  if (snapStation) {
    row = { domain: snapStation.domain, server_address: snapStation.serverAddress };
  } else {
    try {
      row = await c.env.DB.prepare(
        `SELECT s.domain, d.server_address
         FROM stations s
         LEFT JOIN station_details d ON d.domain = s.domain
         WHERE s.domain = ?
         LIMIT 1`,
      )
        .bind(domain)
        .first<{ domain: string; server_address: string | null }>();
    } catch (err) {
      if (isD1QuotaError(err) && rawTarget.startsWith("rp_")) {
        // Signed opaque token already proves this domain was emitted by our own server.
        row = { domain, server_address: null };
      } else {
        throw err;
      }
    }
  }

  if (!row) {
    return c.json({ ok: false, error: "station_not_found", message: "未找到对应站点" }, 404);
  }

  const ipHash = await hashClientIp(c, c.env);
  const uaFamily = classifyUaFamily(c.req.header("user-agent"));
  const rate = await checkAndRecordReveal(c.env.DB, row.domain, intent, ipHash, uaFamily, isLoggedIn);
  if (!rate.allowed) {
    c.header("Retry-After", "60");
    return c.json(
      {
        ok: false,
        error: "reveal_rate_limited",
        message: "操作过于频繁，请稍等 1 分钟后再试（登录账号可提升至 30 次/分钟）",
      },
      429,
    );
  }

  const ipPrefix = getClientIpPrefix(c);
  const [siteToken, ticketVisit, ticketRegister, ticketToken] = await Promise.all([
    encodeSiteToken(row.domain, c.env),
    encodeGoTicket(row.domain, "", ipPrefix, c.env, 300),
    encodeGoTicket(row.domain, "/register", ipPrefix, c.env, 300),
    encodeGoTicket(row.domain, "/token", ipPrefix, c.env, 300),
  ]);

  const rawSrv = (row.server_address || "").trim().replace(/\/+$/, "");
  const baseUrl = /^https?:\/\//i.test(rawSrv) ? rawSrv : `https://${row.domain}`;

  return c.json({
    ok: true as const,
    siteToken,
    domain: row.domain,
    baseUrl,
    registerUrl: `https://${row.domain}/register`,
    tokenUrl: `https://${row.domain}/token`,
    goUrl: `/go/${ticketVisit}`,
    goRegisterUrl: `/go/${ticketRegister}`,
    goTokenUrl: `/go/${ticketToken}`,
    expiresInSec: 300,
    remainingMinute: rate.remainingMinute,
  });
});

export const goRedirectRoutes = new Hono<{ Bindings: Env }>();

/**
 * GET /go/:ticket
 * Verifies a 5-minute IP-bound HMAC ticket and 302-redirects with Referrer-Policy: no-referrer.
 */
goRedirectRoutes.get("/go/:ticket", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");

  if (isScraperUserAgent(c.req.header("user-agent"), { blockSearchBots: true })) {
    return c.html(renderExpiredRedirectHtml(), 410);
  }

  const ticket = (c.req.param("ticket") || "").trim();
  const decoded = await decodeGoTicket(ticket, getClientIpPrefix(c), c.env);
  if (!decoded) {
    return c.html(renderExpiredRedirectHtml(), 410);
  }

  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(`https://${decoded.domain}${decoded.path}`, 302);
});
