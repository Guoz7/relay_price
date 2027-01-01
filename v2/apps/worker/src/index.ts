import { saveTraffic } from "./lib/traffic.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env.js";
import {
  checkApiRateLimit,
  checkSiteEnumerationLimit,
  extractCfSignals,
  getAuthenticatedUsername,
  hashClientIp,
  isAllowedOrigin,
  isForbiddenInternalPath,
  isKvBanned,
  isScraperUserAgent,
  isSuspiciousDatacenterSpoof,
  normalizeSecurityPath,
  recordStrikeAndMaybeBan,
  verifySessionCookie,
} from "./lib/shield.js";
import { isAdminUsername } from "./lib/rate-overrides.js";
import { loadCoreSnapshot } from "./lib/snapshot.js";
import { adminRoutes, publicAdRoutes } from "./routes/admin.js";
import { badgeRoutes } from "./routes/badge.js";
import { inboxRoutes } from "./routes/inbox.js";
import { authRoutes } from "./routes/auth.js";
import { goRedirectRoutes, sessionAndRevealRoutes } from "./routes/go.js";
import { ingestRoutes } from "./routes/ingest.js";
import { communityRoutes } from "./routes/community.js";
import { intelRoutes } from "./routes/intel.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { marketRoutes } from "./routes/market.js";
import { mcpRoutes } from "./routes/mcp.js";
import { merchantRoutes } from "./routes/merchant.js";
import { modelRoutes } from "./routes/models.js";
import { playgroundRoutes } from "./routes/playground.js";
import { gatewayAccountRoutes } from "./routes/gateway-account.js";
import { gatewayProxyRoutes } from "./routes/gateway-proxy.js";
import { selfApiRoutes } from "./routes/self-api.js";
import { shotsRoutes } from "./routes/shots.js";
import { signalRoutes } from "./routes/signals.js";
import { siteRoutes } from "./routes/sites.js";
import { telemetryRoutes } from "./routes/telemetry.js";
import { vaultAlertRoutes } from "./routes/vault-alerts.js";
import { handleVerifyPost, verifyRoutes } from "./routes/verify.js";
import {
  INDEXNOW_KEY,
  handleIndexNowKey,
  handleLlmsTxt,
  handleRobotsTxt,
  handleSitemapXml,
  serveSpaWithSeo,
} from "./seo.js";

const app = new Hono<{ Bindings: Env }>();

// Earliest global security barrier (runs BEFORE all routes & static asset fallback):
// 1. Strictly deny ANY single/multi-slash, encoded, mixed-case, or traversal access to `_internal_snap` or dotfiles.
// 2. Reject multi-slash path confusion on `/api/` so middleware prefixes can never be desynced from route handlers.
app.use("*", async (c, next) => {
  const rawPathname = new URL(c.req.url).pathname;
  if (isForbiddenInternalPath(rawPathname) || isForbiddenInternalPath(c.req.path)) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "forbidden" }, 403);
  }
  const normPath = normalizeSecurityPath(rawPathname);
  if ((rawPathname.includes("//") || rawPathname.includes("\\")) && normPath.toLowerCase().startsWith("/api/")) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "invalid_path" }, 400);
  }
  await next();
});

// Explicit route guard kept as second defense layer for `/_internal_snap/*`
app.all("/_internal_snap/*", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ ok: false, error: "forbidden" }, 403);
});

const SHIELD_PROTECTED_PREFIXES = [
  "/api/v1/market",
  "/api/v1/leaderboard",
  "/api/v1/models",
  "/api/v1/sites",
  "/api/v1/changes",
  "/api/v1/trust",
  "/api/v1/compare",
  "/api/v1/search",
  "/api/v1/reveal",
  "/api/v1/probe-embed",
];

// Public read-only data endpoints that don't require an edge session cookie (e.g. feeds/SLO),
// but MUST still reject automated scraper user-agents (python-requests, curl, scrapy, GPTBot, etc.).
const BOT_BLOCKED_PUBLIC_PREFIXES = [
  "/api/v1/community",
  "/api/v1/quality",
  "/api/v1/governance/rate-audit-log",
  "/api/v1/governance/pipeline-status",
  "/api/v1/verify/observations",
  "/api/v1/self-api",
];

function matchesAnyPrefix(path: string, prefixes: readonly string[]): boolean {
  const norm = normalizeSecurityPath(path).toLowerCase();
  return prefixes.some((prefix) => norm === prefix || norm.startsWith(`${prefix}/`));
}

function isShieldProtectedPath(path: string): boolean {
  return matchesAnyPrefix(path, SHIELD_PROTECTED_PREFIXES);
}

// Structured JSON observability & security headers
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  c.header("X-Response-Time", `${ms}ms`);
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/v1/")) {
    console.log(
      JSON.stringify({
        event: c.req.path.startsWith("/v1/") ? "gateway_request" : "api_request",
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms,
      }),
    );
  }
});

app.use(
  "/api/*",
  cors({
    origin: (origin, c) => (origin && isAllowedOrigin(origin, c.env) ? origin : ""),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-RP-Client", "X-RP-Auth"],
    credentials: true,
  }),
);

// Anti-scraping shield middleware on protected data & reveal endpoints
app.use("/api/v1/*", async (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "same-origin");

  const cfSignals = extractCfSignals(c.req.raw);
  const isBotBlockedPublic = matchesAnyPrefix(c.req.path, BOT_BLOCKED_PUBLIC_PREFIXES);
  if (!isShieldProtectedPath(c.req.path)) {
    if (isBotBlockedPublic) {
      const ua = c.req.header("user-agent");
      if (ua && isScraperUserAgent(ua, { blockSearchBots: true })) {
        c.header("Cache-Control", "no-store");
        return c.json({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取接口" }, 403);
      }
      const ipHash = await hashClientIp(c, c.env);
      const rl = checkApiRateLimit(ipHash, cfSignals.isDatacenter ? "data_dc" : "data_anon");
      if (!rl.allowed) {
        await recordStrikeAndMaybeBan(c.env, `ip:${ipHash}`);
        c.header("Cache-Control", "no-store");
        c.header("Retry-After", String(rl.retryAfterSec));
        return c.json(
          { ok: false, error: "rate_limited", message: "请求过于频繁，请稍后再试" },
          429,
        );
      }
    }
    await next();
    return;
  }

  const ua = c.req.header("user-agent");
  if (isScraperUserAgent(ua, { blockSearchBots: true })) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取接口" }, 403);
  }

  if (isSuspiciousDatacenterSpoof(c.req.raw, cfSignals)) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "suspicious_client", message: "请求头特征异常，已拦截" }, 403);
  }

  const secFetchSite = (c.req.header("sec-fetch-site") || "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "cross_site_blocked" }, 403);
  }

  const origin = c.req.header("origin");
  if (origin && !isAllowedOrigin(origin, c.env)) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "cross_site_blocked" }, 403);
  }

  const sessionCheck = await verifySessionCookie(c);
  if (!sessionCheck.ok) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: sessionCheck.reason }, 403);
  }

  // Deep-pagination abuse guard (blocks page=99999 offset scanning)
  const rawPageParam = c.req.query("page");
  if (rawPageParam !== undefined) {
    const pageNum = Number(rawPageParam);
    if (Number.isFinite(pageNum) && pageNum > 200) {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "pagination_out_of_range", message: "页码超出允许范围，请使用关键词或价格筛选" }, 400);
    }
  }

  // Multi-layer edge rate limit: IP + Datacenter ASN + Per-Account + Unique-Site Enumeration + Cross-PoP KV Ban
  const authedUser = await getAuthenticatedUsername(c);
  const isAdmin = Boolean(authedUser && isAdminUsername(authedUser, c.env));
  if (!isAdmin) {
    const ipHash = await hashClientIp(c, c.env);
    const ipKey = `ip:${ipHash}`;
    const userKey = authedUser ? `u:${authedUser}` : "";

    // Check cross-PoP KV ban only for datacenter traffic or authenticated users (keeps KV reads near-zero on normal traffic)
    if (cfSignals.isDatacenter && (await isKvBanned(c.env, ipKey))) {
      c.header("Cache-Control", "no-store");
      c.header("Retry-After", "600");
      return c.json({ ok: false, error: "rate_limited", message: "触发高频防爬取冷却，请 10 分钟后再试" }, 429);
    }
    if (userKey && (await isKvBanned(c.env, userKey))) {
      c.header("Cache-Control", "no-store");
      c.header("Retry-After", "600");
      return c.json({ ok: false, error: "rate_limited", message: "账号请求频率异常，已进入 10 分钟保护冷却" }, 429);
    }

    const ipBucket = authedUser ? "data_authed" : cfSignals.isDatacenter ? "data_dc" : "data_anon";
    const ipRl = checkApiRateLimit(ipHash, ipBucket);
    if (!ipRl.allowed) {
      await recordStrikeAndMaybeBan(c.env, ipKey);
      c.header("Cache-Control", "no-store");
      c.header("Retry-After", String(ipRl.retryAfterSec));
      return c.json(
        { ok: false, error: "rate_limited", message: "请求频率过高，已触发防爬取保护，请稍后再试" },
        429,
      );
    }

    // Also check KV ban if residential IP is already sending elevated volume (>= 15 req/min)
    if (!cfSignals.isDatacenter && ipRl.cntMin >= 15 && (await isKvBanned(c.env, ipKey))) {
      c.header("Cache-Control", "no-store");
      c.header("Retry-After", "600");
      return c.json({ ok: false, error: "rate_limited", message: "触发高频防爬取冷却，请 10 分钟后再试" }, 429);
    }

    // Per-account rate limit (defeats single-account distributed residential proxy farms)
    if (userKey) {
      const userRl = checkApiRateLimit(userKey, "data_user");
      if (!userRl.allowed) {
        await recordStrikeAndMaybeBan(c.env, userKey);
        c.header("Cache-Control", "no-store");
        c.header("Retry-After", String(userRl.retryAfterSec));
        return c.json(
          { ok: false, error: "rate_limited", message: "账号访问频率过高，已触发防爬取保护，请稍后再试" },
          429,
        );
      }
    }

    // Unique-site enumeration cap on /api/v1/sites/:domain* and /api/v1/market/row-detail
    const normPath = normalizeSecurityPath(c.req.path).toLowerCase();
    let siteEnumTarget = "";
    if (normPath.startsWith("/api/v1/sites/")) {
      siteEnumTarget = normPath.slice("/api/v1/sites/".length).split("/")[0] || "";
    } else if (normPath === "/api/v1/market/row-detail") {
      siteEnumTarget = (c.req.query("domain") || c.req.query("token") || "").trim().toLowerCase();
    }
    if (siteEnumTarget) {
      const enumIdentity = userKey || ipKey;
      const enumCap = authedUser ? 80 : cfSignals.isDatacenter ? 12 : 25;
      const enumRes = checkSiteEnumerationLimit(enumIdentity, siteEnumTarget, enumCap);
      if (!enumRes.allowed) {
        await recordStrikeAndMaybeBan(c.env, enumIdentity);
        c.header("Cache-Control", "no-store");
        c.header("Retry-After", String(enumRes.retryAfterSec));
        return c.json(
          { ok: false, error: "enumeration_limited", message: "短时间浏览站点数过多，已触发防批量枚举保护，请稍后再试" },
          429,
        );
      }
    }
  }

  await next();
  c.header("Vary", "Origin, Cookie", { append: true });
  if (c.res.status === 200 && c.res.headers.get("Cache-Control")?.includes("public")) {
    c.header("Cache-Control", "private, max-age=30");
  }
});

// Health check (0 D1 reads, no internal metadata exposure)
app.get("/api/health", async (c) => {
  c.header("Cache-Control", "no-store");
  const core = await loadCoreSnapshot(c.env);
  return c.json({ ok: true, service: "relay-price-v2", snapshotReady: Boolean(core) });
});

// Exact `/api` is the self-operated API landing page (SPA + SEO). Registered before the `/api/*`
// route mounts and the JSON 404 catch-all, because Hono's `/api/*` also matches bare `/api`.
app.get("/api", (c) => serveSpaWithSeo(c.req.raw, c.env));
app.get("/api/", (c) => {
  const q = new URL(c.req.url).search;
  return c.redirect(`/api${q}`, 301);
});
app.get("/api/console", (c) => {
  const q = new URL(c.req.url).search;
  return c.redirect(`/api${q}`, 302);
});
app.get("/api/console/*", (c) => {
  const q = new URL(c.req.url).search;
  return c.redirect(`/api${q}`, 302);
});

// Mount v1 REST APIs
app.post("/api/v1/traffic/view", async c => {
  const req = c.req.raw;
  if (isScraperUserAgent(req.headers.get("user-agent") || "", { blockSearchBots: true })) return c.body(null, 403);
  const ip = await hashClientIp(c, c.env);
  if (!checkApiRateLimit("views:" + ip, "data_anon").allowed) return c.body(null, 429);
  return c.body(null, await saveTraffic(c.env, req, "view") ? 204 : 400);
});

app.use("/api/v1/auth/register", async (c, next) => {
  await next();
  if (c.req.method !== "POST" || !c.res.ok) return;
  try {
    c.executionCtx.waitUntil(saveTraffic(c.env, c.req.raw, "signup").catch(() => console.warn("signup_metrics_failed")));
  } catch { /* Never block registration on analytics. */ }
});

app.route("/api/v1", sessionAndRevealRoutes);
app.route("/api/v1", publicAdRoutes);
app.route("/api/v1", shotsRoutes);
app.route("/api/v1", adminRoutes);
app.route("/api/v1", inboxRoutes);
app.route("/api/v1", authRoutes);
app.route("/api/v1", vaultAlertRoutes);
app.route("/api/v1", marketRoutes);
app.route("/api/v1", merchantRoutes);
app.route("/api/v1", leaderboardRoutes);
app.route("/api/v1", siteRoutes);
app.route("/api/v1", telemetryRoutes);
app.route("/api/v1", intelRoutes);
app.route("/api/v1", communityRoutes);
app.route("/api/v1", modelRoutes);
app.route("/api/v1/playground", playgroundRoutes);
app.route("/api/v1/gateway", gatewayAccountRoutes);
app.route("/api/v1/self-api", selfApiRoutes);
app.route("/v1", gatewayProxyRoutes);
app.route("/api/v1", signalRoutes);
app.route("/api/v1", verifyRoutes);
app.route("/api/v1", badgeRoutes);
app.route("/api", ingestRoutes);
app.route("/api", merchantRoutes);

// Signed 5-minute outbound redirect gateway
app.route("/", goRedirectRoutes);

// Hardened read-only Remote MCP endpoint (Streamable HTTP, isolated showcase pool)
app.route("/", mcpRoutes);

// Search engine discovery & verification endpoints
app.get("/robots.txt", (c) => handleRobotsTxt(c.req.raw, c.env));
app.get("/sitemap.xml", (c) => handleSitemapXml(c.req.raw, c.env));
app.get(`/${INDEXNOW_KEY}.txt`, () => handleIndexNowKey());
app.get("/llms.txt", (c) => handleLlmsTxt(c.req.raw, c.env));

// Legacy path 301 redirects (declarative). Each entry registers `from` and `from/`, preserving the query string.
const LEGACY_REDIRECTS: ReadonlyArray<readonly [string, string]> = [
  ["/leaderboard", "/stations"],
  ["/calc", "/compare"],
  ["/trial", "/trust"],
  ["/start", "/"],
  ["/scenes", "/stations"],
  ["/en", "/"],
  ["/family", "/models"],
  ["/one-key", "/api"],
  ["/sla", "/business"],
  // Paid membership was retired: the old pitch page now lands on the free Verification Plaza.
  ["/membership", "/community"],
];
for (const [from, to] of LEGACY_REDIRECTS) {
  for (const path of [from, `${from}/`]) {
    app.get(path, (c) => {
      const q = new URL(c.req.url).search;
      return c.redirect(`${to}${q}`, 301);
    });
  }
}
app.get("/family/*", (c) => c.redirect("/models", 301));
app.get("/changes.xml", (c) => c.redirect("/changes", 301));

// Legacy badge & verify path aliases so existing embeds and integrations keep working
app.get("/api/badge/:slug", (c) => c.redirect(`/api/v1/badge/${encodeURIComponent(c.req.param("slug"))}`, 301));
app.post("/api/verify", handleVerifyPost);

// 404 for unknown API paths
app.all("/api/*", (c) => c.json({ ok: false, error: "not_found", path: c.req.path }, 404));

// Dynamic SPA + Edge SEO for HTML document routes; static files served directly by ASSETS
// Security: NEVER allow raw `.json` or `.map` or `_internal_snap` through the static fallback!
const STATIC_ASSET_RE = /\.(?:js|mjs|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|txt|xml|webmanifest|zip|crx)$/i;
app.get("*", async (c) => {
  const url = new URL(c.req.url);
  if (isForbiddenInternalPath(url.pathname)) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "forbidden" }, 403);
  }
  const norm = normalizeSecurityPath(url.pathname);
  if (
    !isForbiddenInternalPath(norm) &&
    (norm.startsWith("/assets/") || norm.startsWith("/downloads/") || STATIC_ASSET_RE.test(norm))
  ) {
    const assetRes = await c.env.ASSETS.fetch(c.req.raw);
    if (norm.startsWith("/assets/")) {
      const ct = (assetRes.headers.get("Content-Type") || "").toLowerCase();
      // Never serve Cloudflare Pages' SPA index.html fallback (or cached 404) for a missing hashed chunk.
      if (assetRes.status === 404 || ct.includes("text/html")) {
        return new Response("Not Found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
    }
    return assetRes;
  }
  return serveSpaWithSeo(c.req.raw, c.env);
});

app.onError((err, c) => {
  console.error(JSON.stringify({ event: "unhandled_error", path: c.req.path, message: err.message }));
  c.header("Cache-Control", "no-store");
  return c.json({ ok: false, error: "internal_error", message: "服务内部繁忙，请稍后重试" }, 500);
});

export default app;
