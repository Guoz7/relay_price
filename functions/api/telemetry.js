/**
 * Read-only L3 Crowd Telemetry Aggregation API (Cloudflare Pages Function: GET /api/telemetry?domain=<dom>).
 *
 * Security & privacy:
 * - Strictly read-only: crowd telemetry records are written ONLY server-side by `/api/verify` from real upstream
 *   responses when a user explicitly opts in (`share_telemetry: true`), never from arbitrary client POSTs.
 * - Contains ZERO API keys, ZERO prompts, ZERO raw upstream payloads, and ZERO user identifiers/IPs.
 * - Gracefully returns `{ ok: true, enabled: false, samples: 0, ... }` when `TELEMETRY_KV` is not bound yet.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const WINDOW_MS = 14 * 24 * 3600 * 1000;

function jsonRes(obj, status = 200, cacheControl = "public, max-age=30, stale-while-revalidate=120") {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cacheControl, ...CORS_HEADERS },
  });
}

export function normalizeDomainParam(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  if (!s || s.length > 253 || !s.includes(".")) return null;
  if (!/^[a-z0-9.-]+$/.test(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return s;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)));
  return sorted[idx];
}

export function aggregateTelemetry(domain, rawRecords, nowMs = Date.now()) {
  const cutoff = nowMs - WINDOW_MS;
  const recs = (Array.isArray(rawRecords) ? rawRecords : [])
    .filter((r) => r && typeof r === "object" && r.m && (!r.ts || Date.parse(r.ts) >= cutoff))
    .sort((a, b) => String(b.ts || "").localeCompare(String(a.ts || "")));

  if (!recs.length) {
    return {
      ok: true,
      enabled: true,
      domain,
      window_days: 14,
      samples: 0,
      ok_rate: null,
      p50_ttfb_ms: null,
      p95_ttfb_ms: null,
      p50_tps: null,
      cache_rate: null,
      tool_rate: null,
      bars_12: [],
      models: [],
      recent: [],
    };
  }

  const nOk = recs.filter((r) => Boolean(r.ok)).length;
  const ttfbs = recs.map((r) => Number(r.ttfb)).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const tpss = recs.map((r) => Number(r.tps)).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const cacheObs = recs.filter((r) => typeof r.cache === "boolean");
  const toolObs = recs.filter((r) => typeof r.tool === "boolean");

  // Last 12 chronological outcomes (oldest -> newest) for 12-capsule heartbeat strip
  const bars12 = recs.slice(0, 12).reverse().map((r) => [
    r.st === "pass" ? "ok" : (r.st === "warn" ? "warn" : "fail"),
    String(r.ts || "").slice(5, 16).replace("T", " "),
    Number.isFinite(Number(r.ttfb)) && Number(r.ttfb) > 0 ? Math.round(Number(r.ttfb)) : null,
    Number.isFinite(Number(r.tps)) && Number(r.tps) > 0 ? Math.round(Number(r.tps) * 10) / 10 : null,
    String(r.m || "").slice(0, 60),
  ]);

  // Per-model heatmap rows (up to 12 models, sorted by sample count desc)
  const byModel = new Map();
  for (const r of recs) {
    const m = String(r.m || "").slice(0, 80);
    if (!byModel.has(m)) byModel.set(m, []);
    byModel.get(m).push(r);
  }
  const models = Array.from(byModel.entries())
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([model, list]) => {
      const pass = list.filter((x) => x.st === "pass").length;
      const warn = list.filter((x) => x.st === "warn").length;
      const fail = list.length - pass - warn;
      const mTtfb = list.map((x) => Number(x.ttfb)).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
      const mTps = list.map((x) => Number(x.tps)).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
      const cells = list.slice(0, 14).reverse().map((x) => ({
        st: x.st === "pass" ? "ok" : (x.st === "warn" ? "warn" : "fail"),
        ts: String(x.ts || "").slice(0, 16),
        ttfb: Number.isFinite(Number(x.ttfb)) ? Math.round(Number(x.ttfb)) : null,
        tps: Number.isFinite(Number(x.tps)) ? Math.round(Number(x.tps) * 10) / 10 : null,
        auth: typeof x.auth === "number" ? x.auth : null,
        iq: typeof x.iq === "number" ? x.iq : null,
        diag: String(x.diag || "").slice(0, 80),
      }));
      return {
        model,
        total: list.length,
        pass,
        warn,
        fail,
        p50_ttfb_ms: quantile(mTtfb, 0.5),
        p50_tps: quantile(mTps, 0.5),
        cells,
      };
    });

  const recent = recs.slice(0, 8).map((r) => ({
    model: String(r.m || "").slice(0, 80),
    protocol: String(r.p || ""),
    action: String(r.a || ""),
    ok: Boolean(r.ok),
    status: r.st === "pass" ? "ok" : (r.st === "warn" ? "warn" : "fail"),
    ttfb_ms: Number.isFinite(Number(r.ttfb)) && Number(r.ttfb) > 0 ? Math.round(Number(r.ttfb)) : null,
    total_ms: Number.isFinite(Number(r.ms)) && Number(r.ms) > 0 ? Math.round(Number(r.ms)) : null,
    tps: Number.isFinite(Number(r.tps)) && Number(r.tps) > 0 ? Math.round(Number(r.tps) * 10) / 10 : null,
    auth_score: typeof r.auth === "number" ? r.auth : null,
    iq_score: typeof r.iq === "number" ? r.iq : null,
    cache_hit: typeof r.cache === "boolean" ? r.cache : null,
    tool_ok: typeof r.tool === "boolean" ? r.tool : null,
    drift_pct: typeof r.drift === "number" ? r.drift : null,
    diag: String(r.diag || "").slice(0, 120),
    ts: String(r.ts || ""),
  }));

  return {
    ok: true,
    enabled: true,
    domain,
    window_days: 14,
    samples: recs.length,
    ok_rate: Math.round((nOk / recs.length) * 1000) / 10,
    p50_ttfb_ms: ttfbs.length ? Math.round(quantile(ttfbs, 0.5)) : null,
    p95_ttfb_ms: ttfbs.length ? Math.round(quantile(ttfbs, 0.95)) : null,
    p50_tps: tpss.length ? Math.round(quantile(tpss, 0.5) * 10) / 10 : null,
    cache_rate: cacheObs.length ? Math.round((cacheObs.filter((x) => x.cache).length / cacheObs.length) * 100) : null,
    tool_rate: toolObs.length ? Math.round((toolObs.filter((x) => x.tool).length / toolObs.length) * 100) : null,
    bars_12: bars12,
    models,
    recent,
  };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const dom = normalizeDomainParam(url.searchParams.get("domain") || url.searchParams.get("host"));
  if (!dom) {
    return jsonRes({ ok: false, error: "请提供合法的 domain 查询参数（如 ?domain=example.com）" }, 400, "no-store");
  }
  const kv = context.env && context.env.TELEMETRY_KV;
  if (!kv || typeof kv.get !== "function") {
    return jsonRes({
      ok: true,
      enabled: false,
      domain: dom,
      window_days: 14,
      samples: 0,
      ok_rate: null,
      p50_ttfb_ms: null,
      p95_ttfb_ms: null,
      p50_tps: null,
      cache_rate: null,
      tool_rate: null,
      bars_12: [],
      models: [],
      recent: [],
    }, 200, "no-store");
  }
  try {
    const raw = await kv.get(`st:${dom}`);
    const parsed = raw ? JSON.parse(raw) : null;
    const records = parsed && Array.isArray(parsed.records) ? parsed.records : [];
    return jsonRes(aggregateTelemetry(dom, records), 200);
  } catch {
    return jsonRes({
      ok: true,
      enabled: true,
      domain: dom,
      window_days: 14,
      samples: 0,
      ok_rate: null,
      p50_ttfb_ms: null,
      p95_ttfb_ms: null,
      p50_tps: null,
      cache_rate: null,
      tool_rate: null,
      bars_12: [],
      models: [],
      recent: [],
    }, 200, "no-store");
  }
}
