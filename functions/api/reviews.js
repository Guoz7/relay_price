/**
 * Live Community Reviews, Ratings & Helpful Upvotes API (Cloudflare Pages Function: /api/reviews).
 *
 * Uses the existing bound `TELEMETRY_KV` namespace with `rev:` key prefix (zero collision with `st:` telemetry).
 * Security & privacy:
 * - Zero login required; anonymous daily voter hash (`SHA-256(ip|ua|day|salt)`) limits 1 review per domain/24h
 *   and 1 helpful upvote per review/24h.
 * - Automatic secret-leak redaction strips `sk-...` / `Bearer ...` patterns before storage.
 * - Strict domain validation, fixed tag whitelist, bounded text (<= 280 chars), and graceful degradation when
 *   `TELEMETRY_KV` is unbound in local static preview.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const ALLOWED_TAGS = [
  "稳",
  "便宜",
  "速度快",
  "真缓存",
  "客服好",
  "偶发报错",
  "疑似降智",
  "限流/慢",
];

const MAX_REVIEWS_PER_DOMAIN = 60;
const MAX_BODY_BYTES = 4096;
const SECRET_RE = /\b(?:sk-[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/gi;

function jsonRes(obj, status = 200, cacheControl = "no-store") {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    },
  });
}

export function normalizeDomain(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  if (!s || s.length > 253 || !s.includes(".")) return null;
  if (!/^[a-z0-9.-]+$/.test(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return s;
}

export function redactSecrets(raw) {
  return String(raw || "").replace(SECRET_RE, "[已自动脱敏密钥]");
}

export function sanitizeReviewInput(body) {
  const dom = normalizeDomain(body && body.domain);
  if (!dom) return { error: "请提供合法的中转站域名" };
  const vote = String((body && body.vote) || "").trim().toLowerCase();
  if (vote !== "up" && vote !== "down") {
    return { error: "请选择「推荐 (up)」或「避雷 (down)」" };
  }
  const rawTags = Array.isArray(body && body.tags) ? body.tags : [];
  const tags = [];
  for (const t of rawTags) {
    const s = String(t || "").trim();
    if (ALLOWED_TAGS.includes(s) && !tags.includes(s) && tags.length < 3) tags.push(s);
  }
  const text = redactSecrets(String((body && body.text) || "").replace(/\s+/g, " ").trim()).slice(0, 280);
  const nick = redactSecrets(String((body && body.nick) || "").replace(/\s+/g, " ").trim()).slice(0, 24) || "匿名用户";
  const model = String((body && body.model) || "")
    .trim()
    .replace(/[^A-Za-z0-9._:@\/-]/g, "")
    .slice(0, 64);
  if (!text && !tags.length) {
    return { error: "请至少选择一个体验标签或填写一句真实体验" };
  }
  return { domain: dom, vote, tags, text, nick, model };
}

export function summarizeDomainDoc(domain, doc) {
  const reviews = Array.isArray(doc && doc.reviews) ? doc.reviews : [];
  let up = 0;
  let down = 0;
  const tagCounts = {};
  for (const r of reviews) {
    if (!r || typeof r !== "object") continue;
    if (r.vote === "up") up++;
    else if (r.vote === "down") down++;
    if (Array.isArray(r.tags)) {
      for (const t of r.tags) {
        if (ALLOWED_TAGS.includes(t)) tagCounts[t] = (tagCounts[t] || 0) + 1;
      }
    }
  }
  const total = up + down;
  const pct = total > 0 ? Math.round((up / total) * 100) : null;
  let topTag = "";
  let topN = 0;
  for (const [k, v] of Object.entries(tagCounts)) {
    if (v > topN) {
      topTag = k;
      topN = v;
    }
  }
  return {
    domain,
    up,
    down,
    cnt: total,
    pct,
    top_tag: topTag,
    tags: tagCounts,
    reviews: reviews.slice(0, MAX_REVIEWS_PER_DOMAIN),
  };
}

async function voterHash(request, env, scope) {
  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For") ||
    "anon";
  const ua = (request.headers.get("User-Agent") || "").slice(0, 120);
  const day = new Date().toISOString().slice(0, 10);
  const salt = (env && env.TELEMETRY_SALT) || "rc-rev-v1";
  const raw = `${salt}|${scope}|${day}|${ip}|${ua}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 12; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const kv = context.env && context.env.TELEMETRY_KV;

  if (url.searchParams.get("summary") === "1") {
    if (!kv) {
      return jsonRes({ ok: true, enabled: false, kv_enabled: false, map: {} }, 200, "public, max-age=15");
    }
    try {
      const idx = await kv.get("rev:idx", "json");
      const map = idx && idx.map && typeof idx.map === "object" ? idx.map : {};
      return jsonRes(
        { ok: true, enabled: true, kv_enabled: true, updated_at: (idx && idx.updated_at) || null, map },
        200,
        "public, max-age=20, stale-while-revalidate=60"
      );
    } catch {
      return jsonRes({ ok: true, enabled: true, kv_enabled: true, map: {} }, 200, "no-store");
    }
  }

  const dom = normalizeDomain(url.searchParams.get("domain") || url.searchParams.get("host"));
  if (!dom) {
    return jsonRes({ ok: false, error: "缺少合法的 domain 参数（或传 summary=1 获取全站摘要）" }, 400);
  }
  if (!kv) {
    return jsonRes({
      ok: true,
      enabled: false,
      kv_enabled: false,
      ...summarizeDomainDoc(dom, null),
      allowed_tags: ALLOWED_TAGS,
    });
  }
  try {
    const doc = await kv.get(`rev:st:${dom}`, "json");
    return jsonRes(
      { ok: true, enabled: true, kv_enabled: true, ...summarizeDomainDoc(dom, doc), allowed_tags: ALLOWED_TAGS },
      200,
      "public, max-age=10, stale-while-revalidate=30"
    );
  } catch {
    return jsonRes({ ok: true, kv_enabled: true, ...summarizeDomainDoc(dom, null), allowed_tags: ALLOWED_TAGS });
  }
}

export async function onRequestPost(context) {
  const kv = context.env && context.env.TELEMETRY_KV;
  if (!kv) {
    return jsonRes({ ok: false, kv_enabled: false, error: "当前环境未绑定存储，请在生产站 agentied.work 提交评价" }, 503);
  }

  let body;
  try {
    const raw = await context.request.text();
    if (raw.length > MAX_BODY_BYTES) return jsonRes({ ok: false, error: "提交内容过大" }, 413);
    body = JSON.parse(raw);
  } catch {
    return jsonRes({ ok: false, error: "请求体必须是合法 JSON" }, 400);
  }

  const action = String((body && body.action) || "post").trim().toLowerCase();

  // Action 1: Helpful upvote on an existing review
  if (action === "helpful") {
    const dom = normalizeDomain(body && body.domain);
    const rid = String((body && body.review_id) || "").trim();
    if (!dom || !rid || rid.length > 48) {
      return jsonRes({ ok: false, error: "参数无效" }, 400);
    }
    const vh = await voterHash(context.request, context.env, `help:${dom}:${rid}`);
    const rlKey = `rev:rl:${vh}`;
    if (await kv.get(rlKey)) {
      return jsonRes({ ok: false, error: "24 小时内已点过有用" }, 429);
    }
    const stKey = `rev:st:${dom}`;
    const doc = (await kv.get(stKey, "json")) || { reviews: [] };
    const list = Array.isArray(doc.reviews) ? doc.reviews : [];
    const hit = list.find((r) => r && r.id === rid);
    if (!hit) return jsonRes({ ok: false, error: "未找到该条评价" }, 404);
    hit.helpful = Number(hit.helpful || 0) + 1;
    doc.updated_at = new Date().toISOString();
    await Promise.all([
      kv.put(stKey, JSON.stringify({ updated_at: doc.updated_at, reviews: list.slice(0, MAX_REVIEWS_PER_DOMAIN) })),
      kv.put(rlKey, "1", { expirationTtl: 86400 }),
    ]);
    return jsonRes({ ok: true, kv_enabled: true, review_id: rid, helpful: hit.helpful });
  }

  // Action 2: Submit a new review/vote
  if (action !== "post") {
    return jsonRes({ ok: false, error: "不支持的 action" }, 400);
  }
  const clean = sanitizeReviewInput(body);
  if (clean.error) return jsonRes({ ok: false, error: clean.error }, 400);

  const vh = await voterHash(context.request, context.env, `post:${clean.domain}`);
  const rlKey = `rev:rl:${vh}`;
  if (await kv.get(rlKey)) {
    return jsonRes({ ok: false, error: "24 小时内你已评价过该站点，明天可再次补充" }, 429);
  }

  const stKey = `rev:st:${clean.domain}`;
  const doc = (await kv.get(stKey, "json")) || { reviews: [] };
  const list = Array.isArray(doc.reviews) ? doc.reviews : [];
  const nowIso = new Date().toISOString();
  const rec = {
    id: `${Date.now().toString(36)}-${vh.slice(0, 6)}`,
    ts: nowIso,
    vote: clean.vote,
    nick: clean.nick,
    model: clean.model,
    tags: clean.tags,
    text: clean.text,
    helpful: 0,
  };
  list.unshift(rec);
  const trimmed = list.slice(0, MAX_REVIEWS_PER_DOMAIN);
  const nextDoc = { updated_at: nowIso, reviews: trimmed };
  const summary = summarizeDomainDoc(clean.domain, nextDoc);

  // Update global summary index (`rev:idx`) so `/` and `/stations/` hydrate all review counts in 1 call
  let idxDoc = (await kv.get("rev:idx", "json")) || { map: {} };
  if (!idxDoc || typeof idxDoc !== "object" || !idxDoc.map || typeof idxDoc.map !== "object") {
    idxDoc = { map: {} };
  }
  idxDoc.updated_at = nowIso;
  idxDoc.map[clean.domain] = [summary.up, summary.down, summary.cnt, summary.top_tag];

  await Promise.all([
    kv.put(stKey, JSON.stringify(nextDoc)),
    kv.put("rev:idx", JSON.stringify(idxDoc)),
    kv.put(rlKey, "1", { expirationTtl: 86400 }),
  ]);

  return jsonRes({ ok: true, kv_enabled: true, review: rec, ...summary }, 200);
}
