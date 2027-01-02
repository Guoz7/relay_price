import { Hono, type Context } from "hono";
import { IntelSubmissionCreateSchema } from "@relay/shared";
import { cachedJson } from "../cache.js";
import { type Env, timingSafeEqual } from "../env.js";
import { authRequiredJson, getAuthenticatedUsername, isAuthenticatedUser, maskDomain, resolveDomainParam } from "../lib/shield.js";
import {
  isAdminUsername,
  listRateAuditRecords,
  normalizePaymentCodes,
  parseMinTopupToCny,
  parseTopupActualToCny,
  recordCrowdRateVote,
  toPublicRateAuditRecord,
  upsertLiveRateOverride,
} from "../lib/rate-overrides.js";
import {
  getSnapshotStationByDomain,
  isD1QuotaError,
  fetchInternalJson,
  loadCoreSnapshot,
  loadStationsSnapshot,
} from "../lib/snapshot.js";
import { loadEvidenceStations } from "../lib/curation.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";
import {
  ackDemandEnrichQueue,
  computeCompletenessScore,
  computeRequesterHash,
  enqueueDemandEnrich,
  listDemandEnrichQueue,
  sanitizeEnrichFields,
} from "../lib/scheduler.js";

export const intelRoutes = new Hono<{ Bindings: Env }>();

/** Public, read-only, redacted audit trail of every live exchange-rate mutation. */
intelRoutes.get("/governance/rate-audit-log", async (c) => {
  const rawLimit = Number(c.req.query("limit"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;
  const records = await listRateAuditRecords(c.env, limit);
  c.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  return c.json({ ok: true as const, count: records.length, records: records.map(toPublicRateAuditRecord) });
});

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
      } else {
        const faMatch = /frame-ancestors\s+([^;]+)/i.exec(csp);
        if (faMatch && faMatch[1]) {
          const tokens = faMatch[1].trim().split(/\s+/).map((t) => t.toLowerCase().replace(/\/+$/, ""));
          const allowsSelfOrigin = tokens.some(
            (t) =>
              t === "*" ||
              t === "https:" ||
              t === "https://agentied.work" ||
              t === "https://*.agentied.work",
          );
          if (tokens.includes("'none'") || (!allowsSelfOrigin && tokens.length > 0)) {
            embeddable = false;
            reason = "csp_frame_ancestors";
          }
        }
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

/**
 * Public projection of a stored intel item (UGC hardening).
 * - `notes` (unreviewed free text) is blanked for EVERYONE until a moderated field ships; the key is kept
 *   so existing clients do not break. TODO: re-open once the reviewed-notes field is live.
 * - Screenshots (base64 dataUrl) are only returned to signed-in users; anonymous callers get null plus
 *   `hasScreenshot` so the UI can show a "login to view" affordance.
 */
function toPublicIntelItem(item: StoredIntelItem, authed: boolean) {
  const shot = item.screenshotWebp || null;
  const visibleShot = authed ? shot : null;
  return {
    ...item,
    notes: "",
    screenshotWebp: visibleShot,
    screenshotDataUrl: visibleShot,
    hasScreenshot: Boolean(shot),
  };
}

intelRoutes.get("/sites/:domain/intel", async (c) => {
  const authed = Boolean(await getAuthenticatedUsername(c));
  // Response varies by auth state (screenshots) -> never share through edge/browser caches.
  c.header("Cache-Control", "private, no-store");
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
      items: merged.slice(0, 15).map((it) => toPublicIntelItem(it, authed)),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("no such table") || isD1QuotaError(e)) {
      return c.json({
        ok: true,
        domain: maskDomain(dom),
        items: kvItems.slice(0, 15).map((it) => toPublicIntelItem(it, authed)),
        tablePending: msg.includes("no such table"),
      });
    }
    if (kvItems.length > 0) {
      return c.json({
        ok: true,
        domain: maskDomain(dom),
        items: kvItems.slice(0, 15).map((it) => toPublicIntelItem(it, authed)),
      });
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

  const username = await getAuthenticatedUsername(c);
  const parsedRateCny = parseTopupActualToCny(d.topupActual);
  const parsedMinTopupCny = parseMinTopupToCny(d.minTopup);
  const normPayments = normalizePaymentCodes(d.payments);

  let liveOverrideApplied = false;
  let liveOverrideGrade: "L-A" | "L-B" | null = null;
  let effectiveRateCny: number | null = null;
  let crowdEligible: boolean | null = null;
  let crowdAgreeingUsers: number | null = null;
  let crowdNeededUsers: number | null = null;

  const applyRateVerification = async () => {
    if (parsedRateCny == null) return;
    if (isAdminUsername(username, c.env)) {
      // Screenshots are supporting material ONLY (L-B / intel_screenshot) — NEVER L-A / VERIFIED.
      // Text-only submissions still record the intel item without creating a live override.
      if (!shot || !d.walletRedacted) return;
      const up = await upsertLiveRateOverride(c.env, dom, {
        rateCny: parsedRateCny,
        minTopupCny: parsedMinTopupCny,
        payments: normPayments,
        trialBonus: d.trialBonus || null,
        grade: "L-B",
        source: "intel_screenshot",
        verifiedBy: "admin",
        note: d.notes || `截图辅助汇率 ${d.topupActual}`,
        evidenceRef: `intel-shot:${dom}@${nowIso}`,
        actor: "admin@agentied.work",
      });
      if (up.ok) {
        liveOverrideApplied = true;
        liveOverrideGrade = "L-B";
        effectiveRateCny = up.override?.rateCny ?? parsedRateCny;
      }
    } else if (username) {
      const vote = await recordCrowdRateVote(c.env, dom, {
        username,
        rateCny: parsedRateCny,
        minTopupCny: parsedMinTopupCny,
        payments: normPayments,
        trialBonus: d.trialBonus || null,
        note: d.notes || `实测汇率 ${d.topupActual}`,
      });
      crowdEligible = vote.eligible;
      crowdAgreeingUsers = vote.agreeingUsers;
      crowdNeededUsers = vote.neededUsers;
      if (vote.promoted) {
        liveOverrideApplied = true;
        liveOverrideGrade = "L-B";
        effectiveRateCny = vote.effectiveRateCny ?? parsedRateCny;
      }
    }
  };

  const buildOkPayload = (extra?: Record<string, unknown>) => ({
    ok: true as const,
    createdAt: nowIso,
    ...(extra ?? {}),
    liveOverrideApplied,
    liveOverrideGrade,
    effectiveRateCny,
    ...(crowdEligible !== null ? { crowdEligible, crowdAgreeingUsers, crowdNeededUsers } : {}),
  });

  try {
    await doInsert();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("no such table")) {
      try {
        await c.env.DB.prepare(ENSURE_INTEL_TABLE_SQL).run();
        await doInsert();
        await applyRateVerification();
        return c.json(buildOkPayload(), 201);
      } catch {
        // Fall through to KV fallback below
      }
    }
    // Always attempt AUTH_KV fallback on D1 quota or transient write failure so user submission never fails
    const savedKv = await writeKvIntel(c.env, dom, kvFallbackItem);
    if (savedKv) {
      await applyRateVerification();
      return c.json(buildOkPayload({ storage: "kv_fallback" }), 201);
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

  await applyRateVerification();
  return c.json(buildOkPayload(), 201);
});

async function requireCronSecret(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const secret = (c.env.CRON_SECRET || "").trim();
  if (!secret) {
    return c.json({ ok: false, error: "cron_secret_not_configured" }, 503);
  }
  const authHeader = (c.req.header("authorization") || "").trim();
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  const provided = bearerMatch?.[1]?.trim() ?? "";
  if (!provided || !(await timingSafeEqual(provided, secret))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  return null;
}

/**
 * POST /api/v1/sites/:domain/request-enrich
 * Demand-driven priority enrichment request (no login wall; works for both logged-in and
 * anonymous valid-session browsers, rate-limited per hashed IP/cookie every 2h in AUTH_KV).
 */
intelRoutes.post("/sites/:domain/request-enrich", async (c) => {
  c.header("Cache-Control", "no-store");
  let rawDom = c.req.param("domain") || "";
  try {
    rawDom = decodeURIComponent(rawDom);
  } catch {
    // keep raw param
  }
  rawDom = rawDom.trim();
  const dom = (await resolveDomainParam(rawDom, c.env)) || "";
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  // Verify station exists in snapshot first (0 D1 reads) before touching D1
  const snapStations = await loadStationsSnapshot(c.env);
  const snapExists = snapStations ? snapStations.byDomain.get(dom) ?? null : null;
  if (!snapExists) {
    try {
      const exists = await c.env.DB.prepare("SELECT 1 FROM stations WHERE domain = ?").bind(dom).first();
      if (!exists) {
        return c.json({ ok: false, error: "station_not_found", message: "未找到对应站点" }, 404);
      }
    } catch (e: unknown) {
      if (!isD1QuotaError(e)) throw e;
      if (snapStations) {
        return c.json({ ok: false, error: "station_not_found", message: "未找到对应站点" }, 404);
      }
    }
  }

  const body = (await c.req.json().catch(() => null)) as { fieldsNeeded?: unknown } | null;
  if (body !== null && typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  if (body && body.fieldsNeeded !== undefined && !Array.isArray(body.fieldsNeeded)) {
    return c.json({ ok: false, error: "invalid_fields_needed" }, 400);
  }

  let fieldsNeeded: string[] = sanitizeEnrichFields(body?.fieldsNeeded);
  if (fieldsNeeded.length === 0) {
    const evStations = await loadEvidenceStations(c.env);
    const evSt = evStations.byDomain.get(dom) ?? null;
    fieldsNeeded = computeCompletenessScore(evSt).missingFields;
  }

  const requesterHash = await computeRequesterHash(c.req.raw, c.env);
  const result = await enqueueDemandEnrich(c.env, {
    domain: dom,
    explicit: true,
    fieldsNeeded,
    requesterHash,
  });

  return c.json({
    ok: true as const,
    domain: maskDomain(dom),
    queued: result.queued,
    alreadyQueued: result.alreadyQueued,
    tier: result.tier,
    requestCount24h: result.requestCount24h,
    fieldsNeeded: result.fieldsNeeded,
    etaHint: "已加入下一轮优先核验队列",
    ...(result.reason ? { reason: result.reason } : {}),
  });
});

/**
 * GET /api/v1/internal/enrich-queue
 * Internal CRON_SECRET-protected endpoint returning the prioritized demand enrichment queue
 * in a single KV read.
 */
intelRoutes.get("/internal/enrich-queue", async (c) => {
  c.header("Cache-Control", "no-store");
  const authErr = await requireCronSecret(c);
  if (authErr) return authErr;

  const rawLimit = Number(c.req.query("limit") || 200);
  const limit = Math.max(1, Math.min(400, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 200));
  const all = await listDemandEnrichQueue(c.env, 400);
  return c.json({
    ok: true as const,
    total: all.length,
    items: all.slice(0, limit),
  });
});

/**
 * POST /api/v1/internal/enrich-queue/ack
 * Internal CRON_SECRET-protected endpoint clearing enriched domains from the KV demand queue.
 */
intelRoutes.post("/internal/enrich-queue/ack", async (c) => {
  c.header("Cache-Control", "no-store");
  const authErr = await requireCronSecret(c);
  if (authErr) return authErr;

  const body = (await c.req.json().catch(() => null)) as { domains?: unknown; collector?: unknown } | null;
  if (!body || !Array.isArray(body.domains)) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  const domains = body.domains.filter((d): d is string => typeof d === "string" && d.trim().length > 0);
  if (body.collector!==undefined && body.collector!=="iframe") return c.json({ok:false,error:"unsupported_collector"},400);
  // The daily job sends planned domains before Git publication. Reconcile with the
  // already deployed receipt and never acknowledge unrelated requests.
  const evidence = body.collector==="iframe"
    ? (await fetchInternalJson<{iframeObserved?:Record<string,number>}>(c.env,"collection-tiers.json"))?.iframeObserved ?? {}
    : undefined;
  const { cleared } = await ackDemandEnrichQueue(c.env, domains, evidence);
  return c.json({ ok: true as const, cleared });
});

/**
 * GET /api/v1/quality/slo
 * Public, read-only, 0-D1-read data quality & completeness SLO endpoint.
 * Serves `/_internal_snap/slo-report.json` when available, otherwise synthesizes a live
 * fallback summary from `core.json` + `evidence-stations.json`.
 */
intelRoutes.get("/quality/slo", async (c) => {
  return cachedJson(c, 300, 1800, async () => {
    if (c.env.ASSETS && typeof c.env.ASSETS.fetch === "function") {
      try {
        const resp = await c.env.ASSETS.fetch(
          new Request("https://internal.local/_internal_snap/slo-report.json", { method: "GET" }),
        );
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (resp.ok && !ct.includes("text/html")) {
          const parsed: unknown = await resp.json().catch(() => null);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return {
              ok: true as const,
              source: "snapshot" as const,
              ...(parsed as Record<string, unknown>),
            };
          }
        }
      } catch {
        // Fall through to live snapshot synthesis
      }
    }

    const [core, evStations] = await Promise.all([
      loadCoreSnapshot(c.env),
      loadEvidenceStations(c.env),
    ]);

    const totalEv = evStations.byDomain.size;
    let gate1Known = 0;
    let rateVerified = 0;
    let minTopupKnown = 0;
    let payMethodsKnown = 0;
    let supportKnown = 0;
    let noticeKnown = 0;
    let scoreSum = 0;
    let highCompletenessCount = 0;
    let lowCompletenessCount = 0;

    for (const ev of evStations.byDomain.values()) {
      if (ev.gate1Policy && ev.gate1Policy !== "UNKNOWN") gate1Known++;
      if (ev.rateFlag === "VERIFIED" || ev.rateFlag === "MULTI_SOURCE") rateVerified++;
      if (ev.minTopupCny != null) minTopupKnown++;
      if (Array.isArray(ev.payMethods) && ev.payMethods.length > 0) payMethodsKnown++;
      if (ev.supportGrade != null && ev.supportGrade !== "NONE") supportKnown++;
      if (typeof ev.noticeExcerpt === "string" && ev.noticeExcerpt.trim().length > 0) noticeKnown++;

      const { score } = computeCompletenessScore(ev);
      scoreSum += score;
      if (score >= 0.8) highCompletenessCount++;
      if (score < 0.5) lowCompletenessCount++;
    }

    const pct = (n: number, denom: number) => (denom > 0 ? Math.round((n / denom) * 1000) / 10 : 0);
    const avgScore = totalEv > 0 ? Math.round((scoreSum / totalEv) * 1000) / 1000 : 0;

    return {
      ok: true as const,
      source: "live_fallback" as const,
      generatedAt: core?.updatedAt ?? new Date().toISOString(),
      dataVersion: core?.dataVersion ?? null,
      corpus: {
        totalIndexed: core?.corpus.totalIndexed ?? 0,
        activeGateways: core?.corpus.activeGateways ?? 0,
        pricedStations: core?.corpus.pricedStations ?? 0,
        verifiedStations: core?.corpus.verifiedStations ?? 0,
        evidenceStations: totalEv,
      },
      completeness: {
        avgScore,
        highCompletenessCount,
        lowCompletenessCount,
      },
      coverage: {
        gate1Pct: pct(gate1Known, totalEv),
        rateVerifiedPct: pct(rateVerified, totalEv),
        minTopupPct: pct(minTopupKnown, totalEv),
        payMethodsPct: pct(payMethodsKnown, totalEv),
        supportPct: pct(supportKnown, totalEv),
        noticePct: pct(noticeKnown, totalEv),
      },
    };
  });
});
