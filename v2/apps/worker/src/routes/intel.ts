import { Hono } from "hono";
import { IntelSubmissionCreateSchema } from "@relay/shared";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";
import { authRequiredJson, isAuthenticatedUser, maskDomain, resolveDomainParam } from "../lib/shield.js";
import { getSnapshotStationByDomain, isD1QuotaError } from "../lib/snapshot.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";

export const intelRoutes = new Hono<{ Bindings: Env }>();

function safeJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

/**
 * Fast, SSRF-safe preflight checking whether an allowlisted station domain supports iframe embedding
 * (prevents hanging/blank/laggy iframes on sites with X-Frame-Options or Cloudflare challenges).
 */
intelRoutes.get("/probe-embed", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "站内开窗探测需先登录账号");
  }
  const rawDom = (c.req.query("domain") || "").trim();
  const isToken = rawDom.startsWith("rp_");
  const dom = (await resolveDomainParam(rawDom, c.env)) || "";
  if (!dom || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(dom)) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }
  const snapSt = await getSnapshotStationByDomain(c.env, dom);
  if (!snapSt) {
    try {
      const exists = await c.env.DB.prepare("SELECT domain FROM stations WHERE domain = ?")
        .bind(dom)
        .first<{ domain: string }>();
      if (!exists) {
        return c.json({ ok: false, error: "station_not_found" }, 404);
      }
    } catch (err) {
      if (!(isD1QuotaError(err) && isToken)) {
        throw err;
      }
    }
  }

  return cachedJson(c, 1800, 7200, async () => {
    const target = `https://${dom}/`;
    const started = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2400);
    try {
      let resp = await fetch(target, {
        method: "HEAD",
        redirect: "follow",
        signal: ac.signal,
        headers: { "User-Agent": "RelayPrice-EmbedCheck/2.0" },
      });
      if (resp.status === 405 || resp.status === 501) {
        resp = await fetch(target, {
          method: "GET",
          redirect: "follow",
          signal: ac.signal,
          headers: { "User-Agent": "RelayPrice-EmbedCheck/2.0" },
        });
      }
      const probeMs = Math.max(10, Date.now() - started);
      const xfo = (resp.headers.get("x-frame-options") || "").toLowerCase();
      const csp = (resp.headers.get("content-security-policy") || "").toLowerCase();
      const cfMit = (resp.headers.get("cf-mitigated") || "").toLowerCase();

      let embeddable = true;
      let reason = "ok";
      if (cfMit.includes("challenge") || resp.status === 403 || resp.status === 503) {
        embeddable = false;
        reason = "cf_challenge";
      } else if (xfo.includes("deny") || xfo.includes("sameorigin")) {
        embeddable = false;
        reason = "x_frame_options";
      } else if (/frame-ancestors\s+[^;]*('none'|'self')/i.test(csp)) {
        embeddable = false;
        reason = "csp_frame_ancestors";
      }
      return {
        ok: true as const,
        domain: isToken ? maskDomain(dom) : dom,
        embeddable,
        reason,
        status: resp.status,
        probeMs,
        finalUrl: isToken ? "" : resp.url || target,
      };
    } catch {
      return {
        ok: true as const,
        domain: isToken ? maskDomain(dom) : dom,
        embeddable: true,
        reason: "timeout_fallback",
        status: 0,
        probeMs: Date.now() - started,
        finalUrl: isToken ? "" : target,
      };
    } finally {
      clearTimeout(timer);
    }
  });
});

const ENSURE_INTEL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS station_intel_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station_domain TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'pricing',
  topup_actual TEXT,
  min_topup TEXT,
  payments_json TEXT NOT NULL DEFAULT '[]',
  register_gate TEXT,
  trial_bonus TEXT,
  line_tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  screenshot_webp TEXT,
  wallet_redacted INTEGER NOT NULL DEFAULT 1,
  author_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;

const KV_INTEL_PREFIX = "intel:kv:v1:";
const MAX_KV_INTEL_PER_SITE = 20;

interface StoredIntelItem {
  id: number;
  category: string;
  topupActual: string;
  minTopup: string;
  payments: string[];
  registerGate: string;
  trialBonus: string;
  lineTags: string[];
  notes: string;
  screenshotWebp: string | null;
  walletRedacted: boolean;
  createdAt: string;
}

async function readKvIntel(env: Env, domain: string): Promise<StoredIntelItem[]> {
  if (!env.AUTH_KV) return [];
  try {
    const raw = await env.AUTH_KV.get<unknown>(`${KV_INTEL_PREFIX}${domain}`, "json");
    return Array.isArray(raw) ? (raw as StoredIntelItem[]) : [];
  } catch {
    return [];
  }
}

async function writeKvIntel(env: Env, domain: string, item: StoredIntelItem): Promise<boolean> {
  if (!env.AUTH_KV) return false;
  try {
    const current = await readKvIntel(env, domain);
    const next = [item, ...current].slice(0, MAX_KV_INTEL_PER_SITE);
    await env.AUTH_KV.put(`${KV_INTEL_PREFIX}${domain}`, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

intelRoutes.get("/sites/:domain/intel", async (c) => {
  const rawDom = decodeURIComponent(c.req.param("domain")).trim();
  const dom = (await resolveDomainParam(rawDom, c.env)) || "";
  if (!dom) return c.json({ ok: true, domain: maskDomain(rawDom), items: [] });
  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }
  const kvItems = await readKvIntel(c.env, dom);
  try {
    const rows = await c.env.DB.prepare(
      `SELECT id, category, topup_actual, min_topup, payments_json, register_gate,
              trial_bonus, line_tags_json, notes, screenshot_webp, wallet_redacted, created_at
       FROM station_intel_submissions
       WHERE station_domain = ?
       ORDER BY created_at DESC
       LIMIT 12`,
    )
      .bind(dom)
      .all<{
        id: number;
        category: string;
        topup_actual: string | null;
        min_topup: string | null;
        payments_json: string;
        register_gate: string | null;
        trial_bonus: string | null;
        line_tags_json: string;
        notes: string;
        screenshot_webp: string | null;
        wallet_redacted: number;
        created_at: string;
      }>();

    const dbItems: StoredIntelItem[] = (rows.results ?? []).map((r) => ({
      id: r.id,
      category: r.category,
      topupActual: r.topup_actual || "",
      minTopup: r.min_topup || "",
      payments: safeJsonArray(r.payments_json),
      registerGate: r.register_gate || "",
      trialBonus: r.trial_bonus || "",
      lineTags: safeJsonArray(r.line_tags_json),
      notes: r.notes || "",
      screenshotWebp: r.screenshot_webp || null,
      walletRedacted: r.wallet_redacted === 1,
      createdAt: r.created_at,
    }));

    const seenTs = new Set(dbItems.map((i) => `${i.createdAt}:${i.topupActual}:${i.notes}`));
    const merged = [...dbItems];
    for (const k of kvItems) {
      const sig = `${k.createdAt}:${k.topupActual}:${k.notes}`;
      if (!seenTs.has(sig)) merged.push(k);
    }
    merged.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    return c.json({
      ok: true,
      domain: maskDomain(dom),
      items: merged.slice(0, 15),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("no such table") || isD1QuotaError(e)) {
      return c.json({
        ok: true,
        domain: maskDomain(dom),
        items: kvItems.slice(0, 15),
        tablePending: msg.includes("no such table"),
      });
    }
    if (kvItems.length > 0) {
      return c.json({ ok: true, domain: maskDomain(dom), items: kvItems.slice(0, 15) });
    }
    throw e;
  }
});

intelRoutes.post("/sites/:domain/intel", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "提交站点实测情报需先登录账号");
  }
  const rawDom = decodeURIComponent(c.req.param("domain")).trim();
  const dom = (await resolveDomainParam(rawDom, c.env)) || "";
  if (!dom) return c.json({ ok: false, error: "station_not_found", message: "未找到对应站点" }, 404);

  // Check snapshot first (0 D1 reads) before touching D1
  const snapExists = await getSnapshotStationByDomain(c.env, dom);
  if (!snapExists) {
    try {
      const exists = await c.env.DB.prepare("SELECT 1 FROM stations WHERE domain = ?").bind(dom).first();
      if (!exists) return c.json({ ok: false, error: "station_not_found", message: "未找到对应站点" }, 404);
    } catch (e: unknown) {
      if (!isD1QuotaError(e)) throw e;
    }
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = IntelSubmissionCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_payload", issues: parsed.error.issues }, 400);
  }
  const d = parsed.data;
  const shot = d.screenshotWebp ? d.screenshotWebp.trim() : null;
  if (shot) {
    if (!d.walletRedacted) {
      return c.json({ ok: false, error: "wallet_redaction_required" }, 400);
    }
    if (shot.length > 500_000) {
      return c.json({ ok: false, error: "screenshot_too_large" }, 400);
    }
    if (!/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(shot)) {
      return c.json({ ok: false, error: "invalid_screenshot_format" }, 400);
    }
  }
  const hasAnySignal =
    Boolean(shot) ||
    Boolean(d.topupActual) ||
    Boolean(d.minTopup) ||
    d.payments.length > 0 ||
    Boolean(d.registerGate) ||
    Boolean(d.trialBonus) ||
    d.lineTags.length > 0 ||
    d.notes.length >= 2;
  if (!hasAnySignal) {
    return c.json({ ok: false, error: "empty_intel_submission" }, 400);
  }

  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "local";
  const salt = c.env.REVIEW_SALT || "relay-v2-intel-salt";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ip}:${salt}:${dom}`));
  const authorHash = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const nowIso = new Date().toISOString();
  const doInsert = () =>
    c.env.DB.prepare(
      `INSERT INTO station_intel_submissions (
        station_domain, category, topup_actual, min_topup, payments_json,
        register_gate, trial_bonus, line_tags_json, notes, screenshot_webp,
        wallet_redacted, author_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        dom,
        d.category,
        d.topupActual || null,
        d.minTopup || null,
        JSON.stringify(d.payments),
        d.registerGate || null,
        d.trialBonus || null,
        JSON.stringify(d.lineTags),
        d.notes || "",
        shot,
        d.walletRedacted ? 1 : 0,
        authorHash,
        nowIso,
      )
      .run();

  const kvFallbackItem: StoredIntelItem = {
    id: Date.now(),
    category: d.category,
    topupActual: d.topupActual || "",
    minTopup: d.minTopup || "",
    payments: d.payments,
    registerGate: d.registerGate || "",
    trialBonus: d.trialBonus || "",
    lineTags: d.lineTags,
    notes: d.notes || "",
    screenshotWebp: shot,
    walletRedacted: Boolean(d.walletRedacted),
    createdAt: nowIso,
  };

  try {
    await doInsert();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("no such table")) {
      try {
        await c.env.DB.prepare(ENSURE_INTEL_TABLE_SQL).run();
        await doInsert();
        return c.json({ ok: true, createdAt: nowIso }, 201);
      } catch {
        // Fall through to KV fallback below
      }
    }
    // Always attempt AUTH_KV fallback on D1 quota or transient write failure so user submission never fails
    const savedKv = await writeKvIntel(c.env, dom, kvFallbackItem);
    if (savedKv) {
      return c.json({ ok: true, createdAt: nowIso, storage: "kv_fallback" }, 201);
    }
    if (isD1QuotaError(e) || msg.includes("7500") || msg.toLowerCase().includes("write limit")) {
      return c.json(
        {
          ok: false,
          error: "免费版云端 D1 今日写入额度已达上限（明日 UTC 00:00 自动恢复），资料已自动保存在本机浏览器中。",
        },
        503,
      );
    }
    throw e;
  }

  return c.json({ ok: true, createdAt: nowIso }, 201);
});
