import { Hono } from "hono";
import { classifyPriceZone } from "@relay/shared";
import { type Env, isPrivateHost } from "../env.js";
import { applyAffiliateToUrl, getPartnerEntry } from "../lib/partners.js";
import {
  authRequiredJson,
  checkAndRecordReveal,
  checkApiRateLimit,
  classifyUaFamily,
  decodeGoTicket,
  encodeGoTicket,
  encodeSiteToken,
  extractCfSignals,
  getClientIpPrefix,
  hashClientIp,
  isAllowedOrigin,
  isAuthenticatedUser,
  isScraperUserAgent,
  mintSessionCookie,
  resolveDomainParam,
} from "../lib/shield.js";
import { getSnapshotStationByDomain, isD1QuotaError, loadCoreSnapshot } from "../lib/snapshot.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";

const VALID_INTENTS = new Set(["visit", "register", "token", "copy_url", "open_window"]);

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface OutboundRiskInfo {
  isRisky: boolean;
  isFlagged: boolean;
  isExtremeLowRisk: boolean;
  reasons: string[];
  stationName: string;
  uptime30d: number | null;
}

async function assessOutboundRisk(env: Env, domain: string): Promise<OutboundRiskInfo> {
  const snap = await getSnapshotStationByDomain(env, domain);
  if (!snap) {
    return {
      isRisky: false,
      isFlagged: false,
      isExtremeLowRisk: false,
      reasons: [],
      stationName: domain,
      uptime30d: null,
    };
  }

  const isFlagged = Boolean(snap.isFlagged);
  let isExtremeLowRisk = false;
  const reasons: string[] = [];

  if (isFlagged) {
    reasons.push(
      snap.flagReason
        ? `该站点已被标记风险预警：${snap.flagReason}`
        : "该站点已被标记风险预警，建议先核实近期服务状态与实测记录",
    );
  }

  if (snap.offPct != null && Number.isFinite(snap.offPct) && snap.offPct > 0 && snap.offPct < 5) {
    isExtremeLowRisk = true;
    reasons.push(`站点综合官价比例仅 ${snap.offPct}%（显著低于常规市场价格带）`);
  }

  const core = await loadCoreSnapshot(env);
  if (core && Array.isArray(core.flagships) && core.flagships.length > 0) {
    const findMedian = (preferredSlugs: string[], family: string): number | null => {
      for (const slug of preferredSlugs) {
        const match = core.flagships.find((f) => f.slug.toLowerCase() === slug);
        if (match && match.medianMonthlyCny != null && match.medianMonthlyCny > 0) {
          return match.medianMonthlyCny;
        }
      }
      const fam = core.flagships.find((f) => f.family === family && f.medianMonthlyCny != null && f.medianMonthlyCny > 0);
      return fam?.medianMonthlyCny ?? null;
    };

    const checks: Array<{ label: string; mon: number | null; median: number | null }> = [
      { label: "Claude", mon: snap.claudeMon, median: findMedian(["claude-sonnet-5-5"], "claude") },
      { label: "DeepSeek", mon: snap.dsMon, median: findMedian(["deepseek-v4.1-flash"], "deepseek") },
      { label: "GPT", mon: snap.gptMon, median: findMedian(["gpt-6.1-sol", "gpt-6-astra"], "gpt") },
    ];

    const extremeModels: string[] = [];
    for (const item of checks) {
      if (item.mon != null && item.mon > 0 && item.median != null && item.median > 0) {
        if (classifyPriceZone(item.mon, item.median) === "extreme-low-risk") {
          isExtremeLowRisk = true;
          extremeModels.push(item.label);
        }
      }
    }
    if (extremeModels.length > 0) {
      reasons.push(
        `${extremeModels.join(" / ")} 报价处于极低价风险带（低于同模型市场中位价 30%），请先小额试跑并核查稳定性与模型一致性`,
      );
    }
  }

  if ((isFlagged || isExtremeLowRisk) && snap.uptime30d != null && Number.isFinite(snap.uptime30d) && snap.uptime30d < 95) {
    reasons.push(`近 30 天探活可用率偏低（${snap.uptime30d.toFixed(1)}%），生产流量存在中断风险`);
  }

  if (isExtremeLowRisk && reasons.length === 0) {
    reasons.push("该站点处于极低价高风险价格带（< 30% 市场中位价），请先小额验证再投入正式流量");
  }

  return {
    isRisky: isFlagged || isExtremeLowRisk,
    isFlagged,
    isExtremeLowRisk,
    reasons,
    stationName: snap.name || domain,
    uptime30d: snap.uptime30d,
  };
}

function renderRiskConfirmHtml(domain: string, risk: OutboundRiskInfo, ticket: string): string {
  const escapedDomain = escapeHtml(domain);
  const escapedName = escapeHtml(risk.stationName);
  const showName = risk.stationName && risk.stationName.toLowerCase() !== domain.toLowerCase();
  const badgeText = risk.isFlagged
    ? risk.isExtremeLowRisk
      ? "风险预警 · 极低价高风险"
      : "风险预警站点"
    : "极低价风险提示（< 30% 中位价）";
  const reasonItems = risk.reasons
    .map((r) => `<li>${escapeHtml(r)}</li>`)
    .join("");
  const safeConfirmHref = escapeHtml(`/go/${encodeURIComponent(ticket)}?confirm=1`);

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>风险提示与稳健对照确认 · RelayPrice</title>
  <style>
    body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;box-sizing:border-box}
    .card{max-width:520px;width:100%;background:#fff;border:1px solid #fecdd3;border-radius:16px;padding:28px;box-shadow:0 8px 30px rgba(15,23,42,.08)}
    .badge{display:inline-block;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;margin-bottom:14px}
    h1{font-size:20px;line-height:1.35;margin:0 0 8px;color:#0f172a}
    .target{font-size:14px;color:#475569;margin:0 0 16px;word-break:break-all}
    .target strong{color:#0f172a}
    .reasons{background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 16px;margin:0 0 16px}
    .reasons-title{font-size:13px;font-weight:700;color:#92400e;margin:0 0 8px}
    .reasons ul{margin:0;padding-left:18px;font-size:13px;line-height:1.65;color:#78350f}
    .note{font-size:13px;line-height:1.65;color:#475569;margin:0 0 22px}
    .actions{display:flex;flex-direction:column;gap:10px}
    .btn-primary{display:block;text-align:center;background:#2563eb;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 18px;border-radius:10px}
    .btn-primary:hover{background:#1d4ed8}
    .btn-secondary{display:block;text-align:center;background:#f8fafc;color:#475569;border:1px solid #cbd5e1;text-decoration:none;font-weight:600;font-size:13px;padding:10px 16px;border-radius:10px;word-break:break-all}
    .btn-secondary:hover{background:#f1f5f9;color:#0f172a}
    .foot{margin-top:16px;text-align:center;font-size:12px;color:#64748b}
    .foot a{color:#2563eb;text-decoration:none}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${escapeHtml(badgeText)}</div>
    <h1>前往第三方站点前的风险提示</h1>
    <p class="target">即将前往：<strong>${escapedDomain}</strong>${showName ? `（${escapedName}）` : ""}</p>
    <div class="reasons">
      <p class="reasons-title">触发本次前置确认的原因</p>
      <ul>${reasonItems}</ul>
    </div>
    <p class="note">RelayPrice 遵循透明中立原则，不以低价为由隐藏第三方渠道，但对预警或低于市场中位价 30% 的极低价通道进行前置风险提示。如用于生产业务，建议先查看近 30 天高稳对照；如需体验，请仅小额试跑并核对实际扣费与模型一致性。</p>
    <div class="actions">
      <a class="btn-primary" href="/?scene=production">返回查看生产稳态对照 →</a>
      <a class="btn-secondary" href="${safeConfirmHref}" rel="noopener noreferrer">我已知晓风险，仍继续前往 ${escapedDomain}</a>
    </div>
    <div class="foot"><a href="/governance">了解 RelayPrice 价格区间带与中立治理原则</a></div>
  </div>
</body>
</html>`;
}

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

  // Reject bare scripts forging only UA + X-RP-Client without browser Sec-Fetch-* / Origin / Accept-Language headers
  const hasRealBrowserContext =
    secFetchSite === "same-origin" ||
    secFetchSite === "same-site" ||
    originAllowed ||
    Boolean((c.req.header("accept-language") || "").trim());
  if (!hasRealBrowserContext) {
    return c.json({ ok: false, error: "browser_signal_required" }, 403);
  }

  const cfSignals = extractCfSignals(c.req.raw);
  const ipHash = await hashClientIp(c, c.env);
  const rl = checkApiRateLimit(ipHash, cfSignals.isDatacenter ? "session_ping_dc" : "session_ping");
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSec));
    return c.json({ ok: false, error: "rate_limited", message: "会话签发过于频繁，请稍后再试" }, 429);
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
 * Verifies a 5-minute IP-bound HMAC ticket, renders a risk-confirmation interstitial for
 * flagged or extreme-low-risk destinations unless `?confirm=1` is passed, applies host-locked
 * affiliate params if configured, emits a privacy-safe JSON log (zero KV writes), and 302-redirects.
 */
goRedirectRoutes.get("/go/:ticket", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Referrer-Policy", "no-referrer");

  if (isScraperUserAgent(c.req.header("user-agent"), { blockSearchBots: true })) {
    return c.html(renderExpiredRedirectHtml(), 410);
  }

  const ticket = (c.req.param("ticket") || "").trim();
  const decoded = await decodeGoTicket(ticket, getClientIpPrefix(c), c.env);
  if (!decoded) {
    return c.html(renderExpiredRedirectHtml(), 410);
  }

  const riskConfirmed = c.req.query("confirm") === "1";
  if (!riskConfirmed) {
    const risk = await assessOutboundRisk(c.env, decoded.domain);
    if (risk.isRisky) {
      return c.html(renderRiskConfirmHtml(decoded.domain, risk, ticket), 200);
    }
  }

  const baseTarget = `https://${decoded.domain}${decoded.path}`;
  const [partner, ipHash] = await Promise.all([
    getPartnerEntry(c.env, decoded.domain),
    hashClientIp(c, c.env),
  ]);
  const { url: finalTarget, affiliateApplied } = applyAffiliateToUrl(baseTarget, decoded.domain, partner);

  console.log(
    JSON.stringify({
      event: "go_outbound",
      domain: decoded.domain,
      path: decoded.path,
      affiliateApplied,
      riskConfirmed,
      ipHash,
    }),
  );

  return c.redirect(finalTarget, 302);
});
