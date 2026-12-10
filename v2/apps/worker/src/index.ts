import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env.js";
import { isAllowedOrigin, isScraperUserAgent, verifySessionCookie } from "./lib/shield.js";
import { loadCoreSnapshot } from "./lib/snapshot.js";
import { adminRoutes, publicAdRoutes } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { goRedirectRoutes, sessionAndRevealRoutes } from "./routes/go.js";
import { ingestRoutes } from "./routes/ingest.js";
import { communityRoutes } from "./routes/community.js";
import { intelRoutes } from "./routes/intel.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { marketRoutes } from "./routes/market.js";
import { merchantRoutes } from "./routes/merchant.js";
import { modelRoutes } from "./routes/models.js";
import { playgroundRoutes } from "./routes/playground.js";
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

// Strictly deny external HTTP access to internal read-replica snapshots.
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

function isShieldProtectedPath(path: string): boolean {
  return SHIELD_PROTECTED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

// Structured JSON observability & security headers
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  c.header("X-Response-Time", `${ms}ms`);
  if (c.req.path.startsWith("/api/")) {
    console.log(
      JSON.stringify({
        event: "api_request",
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
  if (!isShieldProtectedPath(c.req.path)) {
    await next();
    return;
  }

  const ua = c.req.header("user-agent");
  if (isScraperUserAgent(ua, { blockSearchBots: true })) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取接口" }, 403);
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

// Mount v1 REST APIs
app.route("/api/v1", sessionAndRevealRoutes);
app.route("/api/v1", publicAdRoutes);
app.route("/api/v1", shotsRoutes);
app.route("/api/v1", adminRoutes);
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
app.route("/api/v1", signalRoutes);
app.route("/api/v1", verifyRoutes);
app.route("/api", ingestRoutes);
app.route("/api", merchantRoutes);

// Signed 5-minute outbound redirect gateway
app.route("/", goRedirectRoutes);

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
const STATIC_ASSET_RE = /\.(?:js|mjs|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|json|map|txt|xml|webmanifest|zip|crx)$/i;
app.get("*", async (c) => {
  const url = new URL(c.req.url);
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/downloads/") || STATIC_ASSET_RE.test(url.pathname)) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return serveSpaWithSeo(c.req.raw, c.env);
});

app.onError((err, c) => {
  console.error(JSON.stringify({ event: "unhandled_error", path: c.req.path, message: err.message }));
  return c.json({ ok: false, error: "internal_error", message: err.message }, 500);
});

export default app;
