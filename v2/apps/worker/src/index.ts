import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env.js";
import { adminRoutes, publicAdRoutes } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { ingestRoutes } from "./routes/ingest.js";
import { intelRoutes } from "./routes/intel.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { marketRoutes } from "./routes/market.js";
import { modelRoutes } from "./routes/models.js";
import { signalRoutes } from "./routes/signals.js";
import { siteRoutes } from "./routes/sites.js";
import { verifyRoutes } from "./routes/verify.js";
import { serveSpaWithSeo } from "./seo.js";

const app = new Hono<{ Bindings: Env }>();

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
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

// Health & metadata check
app.get("/api/health", async (c) => {
  const meta = await c.env.DB.prepare("SELECT key, value FROM meta").all<{ key: string; value: string }>();
  const map: Record<string, string> = {};
  for (const r of meta.results ?? []) map[r.key] = r.value;
  return c.json({ ok: true, service: "relay-price-v2", meta: map });
});

// Mount v1 REST APIs
app.route("/api/v1", publicAdRoutes);
app.route("/api/v1", adminRoutes);
app.route("/api/v1", authRoutes);
app.route("/api/v1", marketRoutes);
app.route("/api/v1", leaderboardRoutes);
app.route("/api/v1", siteRoutes);
app.route("/api/v1", intelRoutes);
app.route("/api/v1", modelRoutes);
app.route("/api/v1", signalRoutes);
app.route("/api/v1", verifyRoutes);
app.route("/api", ingestRoutes);

// Legacy badge & verify path aliases so existing embeds keep working
app.get("/api/badge/:slug", (c) => c.redirect(`/api/v1/badge/${encodeURIComponent(c.req.param("slug"))}`, 301));

// 404 for unknown API paths
app.all("/api/*", (c) => c.json({ ok: false, error: "not_found", path: c.req.path }, 404));

// Dynamic SPA + Edge SEO for HTML document routes; static files served directly by ASSETS
const STATIC_ASSET_RE = /\.(?:js|mjs|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|json|map|txt|xml|webmanifest)$/i;
app.get("*", async (c) => {
  const url = new URL(c.req.url);
  if (url.pathname.startsWith("/assets/") || STATIC_ASSET_RE.test(url.pathname)) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return serveSpaWithSeo(c.req.raw, c.env);
});

app.onError((err, c) => {
  console.error(JSON.stringify({ event: "unhandled_error", path: c.req.path, message: err.message }));
  return c.json({ ok: false, error: "internal_error", message: err.message }, 500);
});

export default app;
