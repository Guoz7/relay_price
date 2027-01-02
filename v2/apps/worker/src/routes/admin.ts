import { inspectCollection } from "../lib/collection.js";
import { collectionQueue } from "./collectionQueue.js";
import { Hono, type Context } from "hono";
import {
  AnalyticsAtlasSnapshotSchema,
  PipelineManifestSchema,
  PRICE_ZONE_META,
  SELF_OPERATED_PROFILES,
} from "@relay/shared";
import { cachedJson } from "../cache.js";
import { type Env, timingSafeEqual } from "../env.js";
import {
  normalizePartnerCode,
  parseUtcSqliteTimestamp,
  resolveBeijingMonthBounds,
} from "../lib/partner-token.js";
import {
  appendGovernanceLog,
  deletePartnerEntry,
  loadGovernanceLogs,
  loadPartnerRegistry,
  upsertPartnerEntry,
  type GovernanceLogAction,
} from "../lib/partners.js";
import { fetchInternalJson, getAdsFromSnapshot, isD1QuotaError, loadCoreSnapshot, loadStationsSnapshot, type SnapAdSlot } from "../lib/snapshot.js";
import { loadEvidenceModel, loadEvidenceStations } from "../lib/curation.js";
import {
  LA_PAID_EVIDENCE_ERROR_CODE,
  LA_PAID_EVIDENCE_ERROR_MESSAGE,
  deleteLiveRateOverride,
  isAdminUsername,
  normalizeEvidenceRef,
  loadLiveRateOverrides,
  normalizePaymentCodes,
  parseMinTopupToCny,
  parseTopupActualToCny,
  upsertLiveRateOverride,
  validateLaPaidEvidence,
} from "../lib/rate-overrides.js";
import {
  VALID_PROCUREMENT_CATEGORIES,
  VALID_PROCUREMENT_STAGES,
  batchUpdateProcurementStage,
  deleteProcurementDecision,
  deleteProcurementProject,
  loadProcurementWorkspace,
  upsertProcurementDecision,
  upsertProcurementProject,
  validateStrictProjectId,
  type ProcurementCategory,
  type ProcurementStage,
} from "../lib/procurement-store.js";
import {
  computeShieldImpactSummary,
  createActivationCodes,
  listActivationCodes,
  isValidInquiryKind,
  loadPriceShieldPolicy,
  normalizeDomainToken,
  resolveShieldContext,
  savePriceShieldPolicy,
  type BusinessInquiryRecord,
  type InquiryKind,
} from "../lib/price-shield.js";
import {
  createInquiryIntakeItem,
  deliverOutboxItem,
  getInboxItemDetail,
  listInboxItems,
  mapIntakeItemToBusinessInquiry,
  transitionInboxItem,
} from "../lib/intake.js";
import {
  batchUpsertVaultSiteItems,
  getVaultSiteItem,
  getVaultSummary,
  upsertVaultSiteItem,
} from "../lib/e2ee-vault.js";
import { getAuthenticatedUsername, hashClientIp } from "../lib/shield.js";
import {
  DEFAULT_DIRECT_PROVIDER_SLUG,
  ProviderRegistryUnavailableError,
  deleteDirectProvider,
  listDirectProviders,
  updateDirectProviderStatus,
  upsertDirectProvider,
} from "../lib/direct-providers.js";
import {
  ORDER_NO_RE,
  getAdminPaymentSummary,
  getPaymentOrderByNo,
  listAdminPaymentOrders,
  settlePaymentOrderAtomically,
} from "../lib/gateway-payments.js";
import {
  creditWalletByAdmin,
  deleteUpstreamChannel,
  getAdminGatewayEconomics,
  listModels,
  listRedemptionCodesForAdmin,
  listUpstreamChannelsForAdmin,
  mintRedemptionCodes,
  patchUpstreamChannel,
  revokeRedemptionCodesForAdmin,
  upsertModel,
  upsertUpstreamChannel,
} from "../lib/gateway-store.js";
import { buildBrandKeySql } from "./market.js";
import { invalidateSelfApiLiveStatusCache } from "./self-api.js";

export const adminRoutes = new Hono<{ Bindings: Env }>();
export const publicAdRoutes = new Hono<{ Bindings: Env }>();

const VALID_STATUSES = new Set(["active", "gateway", "hidden", "closed", "unreachable"]);
const VALID_VERIF_LEVELS = new Set(["L0", "L2+", "L2!", "L4+"]);
const VALID_AD_PLACEMENTS = new Set(["hero_spotlight", "inline_feed", "marquee_featured"]);
const VALID_AD_ACCENTS = new Set(["blue", "emerald", "indigo", "amber", "slate"]);
const VALID_GOVERNANCE_ACTIONS = new Set<GovernanceLogAction>([
  "flag",
  "unflag",
  "blacklist",
  "unblacklist",
  "policy_change",
  "partner_certified",
  "affiliate_updated",
  "appeal_resolved",
]);

interface AdSlotDbRow {
  id: number;
  placement: string;
  badge: string;
  title: string;
  subtitle: string;
  target_url: string;
  station_domain: string | null;
  promo_code: string | null;
  cta_label: string;
  accent: string;
  priority: number;
  is_active: number;
  starts_at: string | null;
  ends_at: string | null;
  updated_at: string;
}

/**
 * Validates commercial ad redirect URLs, allowing only `https://`, `http://`,
 * or site-relative `/...` paths (blocking `javascript:`, `data:`, `vbscript:`, `//evil.com`, and `/\evil.com`).
 */
export function sanitizeAdTargetUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 500 || /[\u0000-\u001f\u007f]/.test(s)) return null;
  if (s.startsWith("/")) {
    if (s.startsWith("//") || s.startsWith("/\\")) return null;
    try {
      const parsed = new URL(s, "https://relay.invalid");
      if (parsed.origin !== "https://relay.invalid") return null;
      return s;
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const parsed = new URL(s);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

function parseOptionalAdTimestamp(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const s = raw.trim();
  if (!s) return { ok: true, value: null };

  let normalized = s;
  // Treat naive date/datetime inputs uniformly as UTC across Node and Cloudflare Workers.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    normalized = `${s}T00:00:00.000Z`;
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(s)) {
    normalized = `${s.replace(" ", "T")}:00.000Z`;
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
    normalized = `${s.replace(" ", "T")}Z`;
  }

  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return { ok: false };
  return { ok: true, value: new Date(ms).toISOString() };
}

function mapAdSlotRow(r: AdSlotDbRow) {
  return {
    id: r.id,
    placement: r.placement,
    badge: r.badge,
    title: r.title,
    subtitle: r.subtitle,
    targetUrl: r.target_url,
    stationDomain: r.station_domain ?? null,
    promoCode: r.promo_code ?? null,
    ctaLabel: r.cta_label,
    accent: r.accent,
    priority: r.priority,
    isActive: Boolean(r.is_active),
    startsAt: r.starts_at ?? null,
    endsAt: r.ends_at ?? null,
    updatedAt: r.updated_at,
  };
}

interface AdMutationData {
  placement: string;
  badge: string;
  title: string;
  subtitle: string;
  target_url: string;
  station_domain: string | null;
  promo_code: string | null;
  cta_label: string;
  accent: string;
  priority: number;
  is_active: number;
  starts_at: string | null;
  ends_at: string | null;
}

function parseAdMutationPayload(
  body: Record<string, unknown>,
  mode: "create" | "patch",
  existing?: AdSlotDbRow,
): { ok: true; data: AdMutationData } | { ok: false; error: string } {
  const data: AdMutationData = existing
    ? {
        placement: existing.placement,
        badge: existing.badge,
        title: existing.title,
        subtitle: existing.subtitle,
        target_url: existing.target_url,
        station_domain: existing.station_domain,
        promo_code: existing.promo_code,
        cta_label: existing.cta_label,
        accent: existing.accent,
        priority: existing.priority,
        is_active: existing.is_active,
        starts_at: existing.starts_at,
        ends_at: existing.ends_at,
      }
    : {
        placement: "hero_spotlight",
        badge: "精选推荐",
        title: "",
        subtitle: "",
        target_url: "",
        station_domain: null,
        promo_code: null,
        cta_label: "立即查看",
        accent: "blue",
        priority: 100,
        is_active: 1,
        starts_at: null,
        ends_at: null,
      };

  if (mode === "create" || ("title" in body && body.title !== undefined)) {
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
    if (!title) return { ok: false, error: "invalid_title" };
    data.title = title;
  }

  if (mode === "create" || ("targetUrl" in body && body.targetUrl !== undefined)) {
    const safeUrl = sanitizeAdTargetUrl(body.targetUrl);
    if (!safeUrl) return { ok: false, error: "invalid_target_url" };
    data.target_url = safeUrl;
  }

  if ("placement" in body && body.placement !== undefined) {
    const p = typeof body.placement === "string" ? body.placement.trim() : "";
    if (mode === "create" && (body.placement === null || p === "")) {
      data.placement = "hero_spotlight";
    } else if (!VALID_AD_PLACEMENTS.has(p)) {
      return { ok: false, error: "invalid_placement" };
    } else {
      data.placement = p;
    }
  }

  if ("badge" in body && body.badge !== undefined) {
    data.badge = body.badge === null ? (mode === "create" ? "精选推荐" : "") : String(body.badge).trim().slice(0, 40);
  }

  if ("subtitle" in body && body.subtitle !== undefined) {
    data.subtitle = body.subtitle === null ? "" : String(body.subtitle).trim().slice(0, 280);
  }

  if ("stationDomain" in body && body.stationDomain !== undefined) {
    const dom = body.stationDomain === null ? "" : String(body.stationDomain).trim().toLowerCase().slice(0, 120);
    data.station_domain = dom || null;
  }

  if ("promoCode" in body && body.promoCode !== undefined) {
    const code = body.promoCode === null ? "" : String(body.promoCode).trim().slice(0, 48);
    data.promo_code = code || null;
  }

  if ("ctaLabel" in body && body.ctaLabel !== undefined) {
    const label = body.ctaLabel === null ? "" : String(body.ctaLabel).trim().slice(0, 40);
    data.cta_label = label || "立即查看";
  }

  if ("accent" in body && body.accent !== undefined) {
    const acc = typeof body.accent === "string" ? body.accent.trim() : "";
    if (mode === "create" && (body.accent === null || acc === "")) {
      data.accent = "blue";
    } else if (!VALID_AD_ACCENTS.has(acc)) {
      return { ok: false, error: "invalid_accent" };
    } else {
      data.accent = acc;
    }
  }

  if ("priority" in body && body.priority !== undefined) {
    if (mode === "create" && (body.priority === null || body.priority === "")) {
      data.priority = 100;
    } else if (body.priority === null || body.priority === "") {
      return { ok: false, error: "invalid_priority" };
    } else {
      const n = Number(body.priority);
      if (!Number.isFinite(n) || n < -9999 || n > 99999) {
        return { ok: false, error: "invalid_priority" };
      }
      data.priority = Math.trunc(n);
    }
  }

  if ("isActive" in body && body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") {
      return { ok: false, error: "invalid_is_active" };
    }
    data.is_active = body.isActive ? 1 : 0;
  }

  if ("startsAt" in body && body.startsAt !== undefined) {
    const ts = parseOptionalAdTimestamp(body.startsAt);
    if (!ts.ok) return { ok: false, error: "invalid_starts_at" };
    data.starts_at = ts.value;
  }

  if ("endsAt" in body && body.endsAt !== undefined) {
    const ts = parseOptionalAdTimestamp(body.endsAt);
    if (!ts.ok) return { ok: false, error: "invalid_ends_at" };
    data.ends_at = ts.value;
  }

  return { ok: true, data };
}

const ADS_KV_KEY = "ads:public:v1";

function filterAdsBySchedule(slots: SnapAdSlot[], rawPlacement: string): SnapAdSlot[] {
  const nowMs = Date.now();
  return slots.filter((s) => {
    if (!s.isActive) return false;
    if (rawPlacement && s.placement !== rawPlacement) return false;
    if (s.startsAt && Date.parse(s.startsAt) > nowMs) return false;
    if (s.endsAt && Date.parse(s.endsAt) < nowMs) return false;
    return true;
  });
}

publicAdRoutes.get("/ads", async (c) => {
  return cachedJson(c, 60, 300, async () => {
    const rawPlacement = (c.req.query("placement") || "").trim();
    if (rawPlacement && !VALID_AD_PLACEMENTS.has(rawPlacement)) {
      return { ok: true as const, slots: [] };
    }

    // 1. Try KV cache first (0 D1 reads, globally consistent across PoPs, invalidated immediately on admin edits)
    if (c.env.AUTH_KV) {
      try {
        const kvSlots = await c.env.AUTH_KV.get<SnapAdSlot[]>(ADS_KV_KEY, "json");
        if (Array.isArray(kvSlots) && kvSlots.length > 0) {
          return { ok: true as const, slots: filterAdsBySchedule(kvSlots, rawPlacement) };
        }
      } catch {
        // ignore KV transient errors
      }
    }

    // 2. Try D1 and populate KV cache
    const db = c.env.DB;
    try {
      const res = await db
        .prepare(
          `SELECT id, placement, badge, title, subtitle, target_url, station_domain,
                  promo_code, cta_label, accent, priority, is_active, starts_at, ends_at, updated_at
           FROM ad_slots
           WHERE is_active = 1
           ORDER BY priority ASC, id ASC`,
        )
        .all<AdSlotDbRow>();

      const mapped = (res.results ?? []).map(mapAdSlotRow);
      if (c.env.AUTH_KV && mapped.length > 0) {
        const kvPut = c.env.AUTH_KV.put(ADS_KV_KEY, JSON.stringify(mapped), { expirationTtl: 600 }).catch(() => undefined);
        try {
          c.executionCtx.waitUntil(kvPut);
        } catch {
          void kvPut;
        }
      }
      return {
        ok: true as const,
        slots: filterAdsBySchedule(mapped, rawPlacement),
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("no such table")) {
        return { ok: true as const, slots: [] };
      }
      if (isD1QuotaError(e)) {
        const snapSlots = await getAdsFromSnapshot(c.env, rawPlacement);
        if (snapSlots) {
          return { ok: true as const, slots: snapSlots };
        }
      }
      throw e;
    }
  });
});

async function invalidateAdsKv(env: Env): Promise<void> {
  if (!env.AUTH_KV) return;
  try {
    await env.AUTH_KV.delete(ADS_KV_KEY);
  } catch {
    // ignore
  }
}

async function bumpDataVersion(db: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  const ver = nowIso.replace(/[-:.]/g, "").slice(0, 17) + "Z";
  await db
    .prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('data_version', ?, ?)")
    .bind(ver, nowIso)
    .run();
}

adminRoutes.use("/admin/*", async (c, next) => {
  const secret = (c.env.ADMIN_SECRET || c.env.INGEST_SECRET || "").trim();
  const authHeader = c.req.header("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (secret && m?.[1] && (await timingSafeEqual(m[1].trim(), secret))) {
    c.header("Cache-Control", "no-store");
    await next();
    return;
  }

  const username = await getAuthenticatedUsername(c);
  if (username && isAdminUsername(username, c.env)) {
    c.header("Cache-Control", "no-store");
    await next();
    return;
  }

  if (!secret) {
    return c.json({ ok: false, error: "admin_secret_not_configured" }, 503);
  }
  return c.json({ ok: false, error: "unauthorized" }, 401);
});

adminRoutes.get("/admin/overview", async (c) => {
  const db = c.env.DB;
  const since24hIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [core, stRow, mdlRow, anomRow, govRow, clicksRow, metaRes] = await Promise.all([
    loadCoreSnapshot(c.env).catch(() => null),
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_indexed,
           SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND (model_count > 0 OR claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL) THEN 1 ELSE 0 END) AS priced_active,
           SUM(CASE WHEN is_flagged = 0 AND (status = 'gateway' OR (status = 'active' AND COALESCE(model_count, 0) <= 0 AND claude_mon IS NULL AND gpt_mon IS NULL AND ds_mon IS NULL)) THEN 1 ELSE 0 END) AS gateway_only,
           SUM(CASE WHEN status NOT IN ('active', 'gateway') THEN 1 ELSE 0 END) AS closed_or_hidden,
           SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_count,
           SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_count
         FROM stations`,
      )
      .first<{
        total_indexed: number;
        priced_active: number;
        gateway_only: number;
        closed_or_hidden: number;
        flagged_count: number;
        verified_count: number;
      }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM models WHERE station_count > 0").first<{ cnt: number }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM quotes WHERE is_anomaly = 1").first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS governance_overrides,
           SUM(CASE WHEN brand_cluster = '__UNBOUND__' THEN 1 ELSE 0 END) AS unbound_mirrors
         FROM station_governance`,
      )
      .first<{ governance_overrides: number; unbound_mirrors: number }>()
      .catch(() => ({ governance_overrides: 0, unbound_mirrors: 0 })),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM outbound_clicks WHERE created_at >= ?")
      .bind(since24hIso)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 })),
    db
      .prepare("SELECT key, value FROM meta WHERE key IN ('last_ingest_at', 'data_version')")
      .all<{ key: string; value: string }>(),
  ]);

  const metaMap = new Map((metaRes.results ?? []).map((r) => [r.key, r.value]));
  const d1IngestAt = metaMap.get("last_ingest_at") ?? null;
  const d1Version = metaMap.get("data_version") ?? null;
  const d1TotalIndexed = stRow?.total_indexed ?? 0;
  const d1TotalModels = mdlRow?.cnt ?? 0;
  const d1Counts = {
    totalIndexed: d1TotalIndexed,
    pricedActive: stRow?.priced_active ?? 0,
    gatewayOnly: stRow?.gateway_only ?? 0,
    closedOrHidden: stRow?.closed_or_hidden ?? 0,
    flaggedCount: stRow?.flagged_count ?? 0,
    verifiedCount: stRow?.verified_count ?? 0,
    totalModels: d1TotalModels,
    anomalyQuotes: anomRow?.cnt ?? 0,
  };

  // Keep Admin overview strictly aligned with the same live snapshot corpus shown on homepage (`/`)
  // whenever snapshot is newer than D1 or D1 has stale/missing stations/models.
  const snapNewer = Boolean(core?.updatedAt && (!d1IngestAt || core.updatedAt > d1IngestAt));
  const d1Drifted = Boolean(
    core &&
      core.corpus.totalIndexed > 0 &&
      (core.corpus.totalIndexed !== d1TotalIndexed ||
        core.corpus.pricedStations !== (stRow?.priced_active ?? 0) ||
        core.corpus.totalModels !== d1TotalModels),
  );
  const useSnapshotCorpus = Boolean(core && core.corpus && (snapNewer || d1Drifted || d1TotalIndexed === 0));

  const snapGatewayOnly = core
    ? core.corpus.gatewayOnly ?? Math.max(0, core.corpus.activeGateways - core.corpus.pricedStations)
    : 0;
  const snapClosed = core
    ? core.corpus.closedStations ??
      Math.max(0, core.corpus.totalIndexed - core.corpus.activeGateways - core.corpus.flaggedStations)
    : 0;

  return c.json({
    ok: true as const,
    source: useSnapshotCorpus ? ("snapshot" as const) : ("d1" as const),
    d1Counts,
    d1LastIngestAt: d1IngestAt,
    counts: {
      totalIndexed: useSnapshotCorpus && core ? core.corpus.totalIndexed : d1Counts.totalIndexed,
      pricedActive: useSnapshotCorpus && core ? core.corpus.pricedStations : d1Counts.pricedActive,
      gatewayOnly: useSnapshotCorpus && core ? snapGatewayOnly : d1Counts.gatewayOnly,
      closedOrHidden: useSnapshotCorpus && core ? snapClosed : d1Counts.closedOrHidden,
      flaggedCount: useSnapshotCorpus && core ? core.corpus.flaggedStations : d1Counts.flaggedCount,
      verifiedCount: useSnapshotCorpus && core ? core.corpus.verifiedStations : d1Counts.verifiedCount,
      totalModels: useSnapshotCorpus && core ? core.corpus.totalModels : d1Counts.totalModels,
      anomalyQuotes:
        useSnapshotCorpus && core && core.corpus.anomalyQuotes != null
          ? core.corpus.anomalyQuotes
          : d1Counts.anomalyQuotes,
      governanceOverrides: govRow?.governance_overrides ?? 0,
      unboundMirrors: govRow?.unbound_mirrors ?? 0,
      clicks24h: clicksRow?.cnt ?? 0,
    },
    lastIngestAt:
      useSnapshotCorpus && core?.updatedAt
        ? core.updatedAt
        : d1IngestAt ?? core?.updatedAt ?? null,
    dataVersion:
      useSnapshotCorpus && core?.dataVersion
        ? core.dataVersion
        : d1Version ?? core?.dataVersion ?? null,
  });
});

adminRoutes.get("/admin/analytics", async (c) => {
  c.header("Cache-Control", "no-store");
  const [rawAtlas, rawPipeline] = await Promise.all([
    fetchInternalJson<unknown>(c.env, "analytics-atlas.json"),
    fetchInternalJson<unknown>(c.env, "pipeline-manifest.json"),
  ]);
  const parsedAtlas = AnalyticsAtlasSnapshotSchema.safeParse(rawAtlas);
  if (!parsedAtlas.success) {
    return c.json(
      {
        ok: false,
        error: "analytics_snapshot_unavailable",
        message: "态势快照尚未生成或结构校验失败，请运行 v2/scripts/build_analytics_snapshot.py",
      },
      503,
    );
  }
  const parsedPipeline = PipelineManifestSchema.safeParse(rawPipeline);
  return c.json({
    ok: true as const,
    atlas: parsedAtlas.data,
    pipeline: parsedPipeline.success ? parsedPipeline.data : null,
  });
});

adminRoutes.get("/admin/stations", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const tier = (c.req.query("tier") || "all").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(c.req.query("pageSize") || 30) || 30));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const params: unknown[] = [];

  if (tier === "priced") {
    where.push(
      "s.status = 'active'",
      "s.is_flagged = 0",
      "(s.claude_mon IS NOT NULL OR s.gpt_mon IS NOT NULL OR s.ds_mon IS NOT NULL)",
    );
  } else if (tier === "gateway") {
    where.push(
      "s.status IN ('active', 'gateway')",
      "s.is_flagged = 0",
      "s.claude_mon IS NULL",
      "s.gpt_mon IS NULL",
      "s.ds_mon IS NULL",
    );
  } else if (tier === "closed") {
    where.push("s.status NOT IN ('active', 'gateway')");
  } else if (tier === "flagged") {
    where.push("s.is_flagged = 1");
  } else if (tier === "overridden") {
    where.push("g.domain IS NOT NULL");
  } else if (tier === "unbound") {
    where.push("g.brand_cluster = '__UNBOUND__'");
  }

  if (q) {
    const like = `%${q}%`;
    where.push(
      "(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ? OR LOWER(COALESCE(g.brand_cluster, '')) LIKE ? OR LOWER(COALESCE(g.admin_note, '')) LIKE ?)",
    );
    params.push(like, like, like, like);
  }

  const wSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const orderSql =
    tier === "overridden" || tier === "unbound"
      ? "g.updated_at DESC, s.domain ASC"
      : "s.score DESC, s.model_count DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC";

  const [cntRow, rowsRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM stations s LEFT JOIN station_governance g ON g.domain = s.domain ${wSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           s.domain, s.name, s.status, s.grade, s.score, s.is_flagged, s.flag_reason,
           s.verif_level, s.topup_price, s.model_count, s.group_count, s.uptime_30d,
           s.median_ms, s.claude_mon, s.gpt_mon, s.ds_mon,
           g.override_status, g.override_flagged, g.override_flag_reason,
           g.override_topup_price, g.override_verif_level, g.brand_cluster,
           g.admin_note, g.updated_at AS gov_updated_at
         FROM stations s
         LEFT JOIN station_governance g ON g.domain = s.domain
         ${wSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all(),
  ]);

  const total = cntRow?.cnt ?? 0;
  return c.json({
    ok: true as const,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: rowsRes.results ?? [],
  });
});

interface GovRow {
  domain: string;
  override_status: string | null;
  override_flagged: number | null;
  override_flag_reason: string | null;
  override_topup_price: number | null;
  override_verif_level: string | null;
  brand_cluster: string | null;
  admin_note: string | null;
}

adminRoutes.patch("/admin/stations/:domain", async (c) => {
  const domain = decodeURIComponent(c.req.param("domain")).trim().toLowerCase();
  if (!domain) return c.json({ ok: false, error: "invalid_domain" }, 400);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const st = await db
    .prepare("SELECT domain, status, is_flagged, flag_reason, topup_price, verif_level FROM stations WHERE domain = ? LIMIT 1")
    .bind(domain)
    .first<{
      domain: string;
      status: string;
      is_flagged: number;
      flag_reason: string | null;
      topup_price: number | null;
      verif_level: string;
    }>();
  if (!st) {
    return c.json({ ok: false, error: "station_not_found", domain }, 404);
  }

  const prevGov = await db
    .prepare(
      `SELECT domain, override_status, override_flagged, override_flag_reason,
              override_topup_price, override_verif_level, brand_cluster, admin_note
       FROM station_governance WHERE domain = ? LIMIT 1`,
    )
    .bind(domain)
    .first<GovRow>();

  let nextOvStatus = prevGov?.override_status ?? null;
  let nextOvFlagged = prevGov?.override_flagged ?? null;
  let nextOvReason = prevGov?.override_flag_reason ?? null;
  let nextOvTopup = prevGov?.override_topup_price ?? null;
  let nextOvVerif = prevGov?.override_verif_level ?? null;
  let nextCluster = prevGov?.brand_cluster ?? null;
  let nextNote = prevGov?.admin_note ?? null;

  let stStatus = st.status;
  let stFlagged = st.is_flagged;
  let stReason = st.flag_reason;
  let stTopup = st.topup_price;
  let stVerif = st.verif_level;

  if ("status" in body && body.status !== undefined) {
    if (body.status === null || body.status === "") {
      nextOvStatus = null;
    } else {
      const s = String(body.status).trim().toLowerCase();
      if (!VALID_STATUSES.has(s)) {
        return c.json({ ok: false, error: "invalid_status" }, 400);
      }
      nextOvStatus = s;
      stStatus = s;
    }
  }

  if ("isFlagged" in body && body.isFlagged !== undefined) {
    if (body.isFlagged === null) {
      nextOvFlagged = null;
    } else if (typeof body.isFlagged === "boolean") {
      nextOvFlagged = body.isFlagged ? 1 : 0;
      stFlagged = nextOvFlagged;
    } else {
      return c.json({ ok: false, error: "invalid_isFlagged" }, 400);
    }
  }

  if ("flagReason" in body && body.flagReason !== undefined) {
    if (body.flagReason === null || String(body.flagReason).trim() === "") {
      nextOvReason = null;
      stReason = null;
    } else {
      const r = String(body.flagReason).trim().slice(0, 200);
      nextOvReason = r;
      stReason = r;
    }
  }

  if ("topupPrice" in body && body.topupPrice !== undefined) {
    if (body.topupPrice === null || body.topupPrice === "") {
      nextOvTopup = null;
    } else {
      const n = Number(body.topupPrice);
      if (!Number.isFinite(n) || n <= 0 || n > 100) {
        return c.json({ ok: false, error: "invalid_topupPrice" }, 400);
      }
      const rounded = Math.round(n * 1000) / 1000;
      nextOvTopup = rounded;
      stTopup = rounded;
    }
  }

  if ("verifLevel" in body && body.verifLevel !== undefined) {
    if (body.verifLevel === null || String(body.verifLevel).trim() === "") {
      nextOvVerif = null;
    } else {
      const v = String(body.verifLevel).trim();
      if (!VALID_VERIF_LEVELS.has(v)) {
        return c.json({ ok: false, error: "invalid_verifLevel" }, 400);
      }
      nextOvVerif = v;
      stVerif = v;
    }
  }

  if ("brandCluster" in body && body.brandCluster !== undefined) {
    if (body.brandCluster === null || String(body.brandCluster).trim() === "") {
      nextCluster = null;
    } else {
      const bc = String(body.brandCluster).trim().slice(0, 64);
      nextCluster = bc === "__UNBOUND__" ? "__UNBOUND__" : bc;
    }
  }

  if ("adminNote" in body && body.adminNote !== undefined) {
    if (body.adminNote === null || String(body.adminNote).trim() === "") {
      nextNote = null;
    } else {
      nextNote = String(body.adminNote).trim().slice(0, 400);
    }
  }

  const nowIso = new Date().toISOString();
  const hasAnyOverride =
    nextOvStatus !== null ||
    nextOvFlagged !== null ||
    nextOvReason !== null ||
    nextOvTopup !== null ||
    nextOvVerif !== null ||
    nextCluster !== null ||
    nextNote !== null;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE stations
         SET status = ?, is_flagged = ?, flag_reason = ?, topup_price = ?, verif_level = ?, updated_at = ?
         WHERE domain = ?`,
      )
      .bind(stStatus, stFlagged, stReason, stTopup, stVerif, nowIso, domain),
  ];

  if (hasAnyOverride) {
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO station_governance (
             domain, override_status, override_flagged, override_flag_reason,
             override_topup_price, override_verif_level, brand_cluster, admin_note, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(domain, nextOvStatus, nextOvFlagged, nextOvReason, nextOvTopup, nextOvVerif, nextCluster, nextNote, nowIso),
    );
  } else {
    stmts.push(db.prepare("DELETE FROM station_governance WHERE domain = ?").bind(domain));
  }

  await db.batch(stmts);
  await bumpDataVersion(db);
  if (stFlagged !== st.is_flagged) {
    try {
      const action: GovernanceLogAction = stFlagged === 1 ? "flag" : "unflag";
      const reason =
        stFlagged === 1
          ? stReason || nextNote || "管理员标记风险预警"
          : nextNote || "管理员解除风险预警";
      await appendGovernanceLog(c.env, {
        action,
        targetDomain: domain,
        reason,
        notifiedTarget: Boolean(body.notifiedTarget),
        actor: "admin",
      });
    } catch {
      // non-fatal: never break station governance write if KV is unavailable
    }
  }
  return c.json({ ok: true as const, domain });
});

adminRoutes.delete("/admin/stations/:domain/override", async (c) => {
  const domain = decodeURIComponent(c.req.param("domain")).trim().toLowerCase();
  if (!domain) return c.json({ ok: false, error: "invalid_domain" }, 400);
  await c.env.DB.prepare("DELETE FROM station_governance WHERE domain = ?").bind(domain).run();
  await bumpDataVersion(c.env.DB);
  return c.json({ ok: true as const, domain });
});

interface ClusterRowDb {
  domain: string;
  name: string;
  score: number;
  status: string;
  is_flagged: number;
  model_count: number;
  brand_cluster: string | null;
  cluster_key: string;
  cluster_size: number;
}

adminRoutes.get("/admin/clusters", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const brandKeySql = buildBrandKeySql("s", "g");

  const res = await db
    .prepare(
      `WITH clustered AS (
         SELECT
           s.domain, s.name, s.score, s.status, s.is_flagged, s.model_count,
           g.brand_cluster,
           ${brandKeySql} AS cluster_key
         FROM stations s
         LEFT JOIN station_governance g ON g.domain = s.domain
         WHERE s.status IN ('active', 'gateway') OR g.domain IS NOT NULL
       ),
       cluster_sizes AS (
         SELECT cluster_key, COUNT(*) AS cnt
         FROM clustered
         GROUP BY cluster_key
       )
       SELECT
         c.domain, c.name, c.score, c.status, c.is_flagged, c.model_count,
         c.brand_cluster, c.cluster_key, cs.cnt AS cluster_size
       FROM clustered c
       JOIN cluster_sizes cs ON cs.cluster_key = c.cluster_key
       WHERE cs.cnt >= 2 OR c.brand_cluster = '__UNBOUND__'
       ORDER BY
         CASE WHEN c.brand_cluster = '__UNBOUND__' THEN 1 ELSE 0 END ASC,
         cs.cnt DESC, c.cluster_key ASC, c.score DESC, c.domain ASC`,
    )
    .all<ClusterRowDb>();

  interface ClusterDomainItem {
    domain: string;
    name: string;
    score: number;
    status: string;
    isFlagged: boolean;
    modelCount: number;
    brandCluster: string | null;
  }

  const groupMap = new Map<
    string,
    {
      clusterKey: string;
      displayBrand: string;
      domains: ClusterDomainItem[];
    }
  >();
  const unboundDomains: ClusterDomainItem[] = [];

  for (const r of res.results ?? []) {
    const item: ClusterDomainItem = {
      domain: r.domain,
      name: r.name,
      score: r.score,
      status: r.status,
      isFlagged: r.is_flagged === 1,
      modelCount: r.model_count,
      brandCluster: r.brand_cluster,
    };
    if (r.brand_cluster === "__UNBOUND__") {
      unboundDomains.push(item);
      continue;
    }
    let grp = groupMap.get(r.cluster_key);
    if (!grp) {
      const displayBrand =
        r.brand_cluster && r.brand_cluster.trim()
          ? r.brand_cluster.trim()
          : r.name.trim() || r.cluster_key.replace(/^b:/, "");
      grp = { clusterKey: r.cluster_key, displayBrand, domains: [] };
      groupMap.set(r.cluster_key, grp);
    }
    grp.domains.push(item);
  }

  const clusters: Array<{
    clusterKey: string;
    displayBrand: string;
    count: number;
    domains: ClusterDomainItem[];
  }> = [];

  for (const grp of groupMap.values()) {
    if (grp.domains.length < 2) continue;
    if (q) {
      const matchesGroup =
        grp.displayBrand.toLowerCase().includes(q) ||
        grp.clusterKey.toLowerCase().includes(q) ||
        grp.domains.some((d) => d.domain.toLowerCase().includes(q) || d.name.toLowerCase().includes(q));
      if (!matchesGroup) continue;
    }
    clusters.push({
      clusterKey: grp.clusterKey,
      displayBrand: grp.displayBrand,
      count: grp.domains.length,
      domains: grp.domains,
    });
  }

  clusters.sort((a, b) => b.count - a.count || a.displayBrand.localeCompare(b.displayBrand));

  const filteredUnbound = q
    ? unboundDomains.filter(
        (d) => d.domain.toLowerCase().includes(q) || d.name.toLowerCase().includes(q) || "__unbound__".includes(q),
      )
    : unboundDomains;

  if (filteredUnbound.length > 0) {
    clusters.unshift({
      clusterKey: "__UNBOUND__",
      displayBrand: "已手动解绑（独立站点）",
      count: filteredUnbound.length,
      domains: filteredUnbound,
    });
  }

  return c.json({ ok: true as const, clusters: clusters.slice(0, 200) });
});

adminRoutes.get("/admin/anomalies", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(c.req.query("pageSize") || 30) || 30));
  const offset = (page - 1) * pageSize;

  const where: string[] = ["q.is_anomaly = 1"];
  const params: unknown[] = [];
  if (q) {
    const like = `%${q}%`;
    where.push("(LOWER(q.station_domain) LIKE ? OR LOWER(COALESCE(s.name, '')) LIKE ? OR LOWER(q.model_slug) LIKE ?)");
    params.push(like, like, like);
  }
  const wSql = where.join(" AND ");

  const [cntRow, rowsRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM quotes q LEFT JOIN stations s ON s.domain = q.station_domain WHERE ${wSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT q.station_domain, COALESCE(s.name, q.station_domain) AS station_name,
                q.model_slug, q.group_name, q.lane, q.kind,
                q.input_cny, q.output_cny, q.monthly_cny, q.is_anomaly
         FROM quotes q
         LEFT JOIN stations s ON s.domain = q.station_domain
         WHERE ${wSql}
         ORDER BY q.station_domain ASC, q.model_slug ASC, q.lane ASC, q.group_name ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all(),
  ]);

  const total = cntRow?.cnt ?? 0;
  return c.json({
    ok: true as const,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: rowsRes.results ?? [],
  });
});

adminRoutes.patch("/admin/quotes/anomaly", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    stationDomain?: string;
    modelSlug?: string;
    groupName?: string;
    lane?: string;
    isAnomaly?: boolean;
  } | null;

  if (
    !body ||
    !body.stationDomain ||
    !body.modelSlug ||
    !body.groupName ||
    !body.lane ||
    typeof body.isAnomaly !== "boolean"
  ) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const res = await db
    .prepare(
      `UPDATE quotes
       SET is_anomaly = ?
       WHERE station_domain = ? AND model_slug = ? AND lane = ? AND group_name = ?`,
    )
    .bind(
      body.isAnomaly ? 1 : 0,
      String(body.stationDomain).trim().toLowerCase(),
      String(body.modelSlug).trim(),
      String(body.lane).trim(),
      String(body.groupName),
    )
    .run();

  if (!res.meta.changes) {
    return c.json({ ok: false, error: "quote_not_found" }, 404);
  }

  await bumpDataVersion(db);
  return c.json({ ok: true as const });
});

adminRoutes.get("/admin/ads", async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT id, placement, badge, title, subtitle, target_url, station_domain,
            promo_code, cta_label, accent, priority, is_active, starts_at, ends_at, updated_at
     FROM ad_slots
     ORDER BY placement ASC, priority ASC, id ASC`,
  ).all<AdSlotDbRow>();

  return c.json({
    ok: true as const,
    slots: (res.results ?? []).map(mapAdSlotRow),
  });
});

adminRoutes.post("/admin/ads", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const parsed = parseAdMutationPayload(body, "create");
  if (!parsed.ok) {
    return c.json({ ok: false, error: parsed.error }, 400);
  }

  const d = parsed.data;
  const nowIso = new Date().toISOString();
  const db = c.env.DB;
  const res = await db
    .prepare(
      `INSERT INTO ad_slots (
         placement, badge, title, subtitle, target_url, station_domain,
         promo_code, cta_label, accent, priority, is_active,
         starts_at, ends_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      d.placement,
      d.badge,
      d.title,
      d.subtitle,
      d.target_url,
      d.station_domain,
      d.promo_code,
      d.cta_label,
      d.accent,
      d.priority,
      d.is_active,
      d.starts_at,
      d.ends_at,
      nowIso,
      nowIso,
    )
    .run();

  const id = Number(res.meta.last_row_id || 0);
  await Promise.all([bumpDataVersion(db), invalidateAdsKv(c.env)]);
  return c.json({ ok: true as const, id }, 201);
});

adminRoutes.patch("/admin/ads/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ ok: false, error: "invalid_ad_id" }, 400);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const existing = await db
    .prepare(
      `SELECT id, placement, badge, title, subtitle, target_url, station_domain,
              promo_code, cta_label, accent, priority, is_active, starts_at, ends_at, updated_at
       FROM ad_slots WHERE id = ? LIMIT 1`,
    )
    .bind(id)
    .first<AdSlotDbRow>();
  if (!existing) {
    return c.json({ ok: false, error: "ad_not_found", id }, 404);
  }

  const parsed = parseAdMutationPayload(body, "patch", existing);
  if (!parsed.ok) {
    return c.json({ ok: false, error: parsed.error }, 400);
  }

  const d = parsed.data;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE ad_slots
       SET placement = ?, badge = ?, title = ?, subtitle = ?, target_url = ?,
           station_domain = ?, promo_code = ?, cta_label = ?, accent = ?,
           priority = ?, is_active = ?, starts_at = ?, ends_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      d.placement,
      d.badge,
      d.title,
      d.subtitle,
      d.target_url,
      d.station_domain,
      d.promo_code,
      d.cta_label,
      d.accent,
      d.priority,
      d.is_active,
      d.starts_at,
      d.ends_at,
      nowIso,
      id,
    )
    .run();

  await Promise.all([bumpDataVersion(db), invalidateAdsKv(c.env)]);
  return c.json({ ok: true as const, id });
});

adminRoutes.delete("/admin/ads/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ ok: false, error: "invalid_ad_id" }, 400);
  }

  const db = c.env.DB;
  const res = await db.prepare("DELETE FROM ad_slots WHERE id = ?").bind(id).run();
  if (!res.meta.changes) {
    return c.json({ ok: false, error: "ad_not_found", id }, 404);
  }

  await Promise.all([bumpDataVersion(db), invalidateAdsKv(c.env)]);
  return c.json({ ok: true as const, id });
});

// --- Public Price Shield Metadata & Commercial/Subscription Inquiry Submission ---

publicAdRoutes.get("/shield/policy/public", async (c) => {
  const ctx = await resolveShieldContext(c);
  c.header("Cache-Control", "private, max-age=30");
  return c.json({
    ok: true as const,
    enabled: ctx.policy.enabled,
    mode: ctx.policy.mode,
    showShieldedCount: ctx.policy.showShieldedCount,
    isMember: ctx.isMember,
    // Deprecated alias for older clients: every logged-in user now has the former member capabilities.
    isSubscriber: ctx.isMember,
    businessContact: ctx.policy.businessContact,
    updatedAt: ctx.policy.updatedAt,
  });
});

publicAdRoutes.post("/inquiries", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "请求体格式无效" }, 400);
  }
  const rawKind = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "business";
  if (rawKind === "subscription") {
    // Paid membership was retired: all member capabilities are free after login.
    return c.json(
      { ok: false, code: "kind_retired", error: "会员订阅已取消，登录后即可免费使用全部功能；企业采购、认证入驻与申诉复核请选择对应类型" },
      400,
    );
  }
  const kind: InquiryKind = isValidInquiryKind(rawKind) ? rawKind : "business";

  const contact = (typeof body.contact === "string" ? body.contact : "").trim().slice(0, 120);
  const organization = (typeof body.organization === "string" ? body.organization : "").trim().slice(0, 80);
  const domain = (typeof body.domain === "string" ? body.domain : "").trim().slice(0, 120);
  const budget = (typeof body.budget === "string" ? body.budget : "").trim().slice(0, 60);
  const invoiceType = (typeof body.invoiceType === "string" ? body.invoiceType : "").trim().slice(0, 60);
  const message = (typeof body.message === "string" ? body.message : "").trim().slice(0, 600);
  const sourcePage = (typeof body.sourcePage === "string" ? body.sourcePage : "").trim().slice(0, 120);
  const idempotencyKey =
    c.req.header("Idempotency-Key") ||
    c.req.header("X-Idempotency-Key") ||
    (typeof body.idempotencyKey === "string" ? body.idempotencyKey : null);

  if (contact.length < 4) {
    return c.json(
      { ok: false, accepted: false, receiptState: "rejected", code: "invalid_contact", error: "请填写有效的联系方式（邮箱 / 微信 / QQ / Telegram）" },
      400,
    );
  }
  if (message.length < 4) {
    return c.json(
      { ok: false, accepted: false, receiptState: "rejected", code: "invalid_message", error: "请简述您的采购或商务合作需求" },
      400,
    );
  }

  const [ipHash, username] = await Promise.all([hashClientIp(c, c.env), getAuthenticatedUsername(c)]);

  // Hourly IP rate-limit stays in AUTH_KV (non-authoritative throttle only; never writes inquiry payloads to KV).
  const hourBucket = new Date().toISOString().slice(0, 13);
  const rlKey = `inq_ip:${ipHash}:${hourBucket}`;
  let used = 0;
  if (c.env.AUTH_KV) {
    try {
      used = Number((await c.env.AUTH_KV.get(rlKey)) || "0") || 0;
      if (used >= 5) {
        return c.json(
          { ok: false, accepted: false, receiptState: "rejected", code: "rate_limited", error: "提交过于频繁，请稍后再试或直接发送邮件联系商务" },
          429,
        );
      }
    } catch {
      // non-fatal rate-limit read failure
    }
  }

  const nowIso = new Date().toISOString();
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const record: BusinessInquiryRecord = {
    id: `inq_${Date.now().toString(36)}_${rand}`,
    kind,
    contact,
    organization,
    domain,
    ...(budget ? { budget } : {}),
    ...(invoiceType ? { invoiceType } : {}),
    ...(sourcePage ? { sourcePage } : {}),
    message,
    username: username ?? null,
    status: "new",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const res = await createInquiryIntakeItem(c.env, record, ipHash, idempotencyKey);
  if (!res.ok) {
    return c.json(
      { ok: false, accepted: false, receiptState: res.receiptState, code: res.code, error: res.error },
      res.status,
    );
  }

  if (c.env.AUTH_KV && !res.deduped) {
    try {
      await c.env.AUTH_KV.put(rlKey, String(used + 1), { expirationTtl: 7200 });
    } catch {
      // non-fatal
    }
  }

  // Safe metadata-only webhook delivery via unified outbox (no plaintext contact/note leakage).
  if (res.outboxId) {
    const pushed = deliverOutboxItem(c.env, res.outboxId).catch(() => null);
    try {
      c.executionCtx.waitUntil(pushed);
    } catch {
      // No ExecutionContext in unit tests
    }
  }

  return c.json(
    {
      ok: true as const,
      accepted: true as const,
      receiptState: "queued_d1" as const,
      deduped: res.deduped,
      id: res.item.externalId,
      itemId: res.item.id,
      createdAt: res.item.createdAt,
    },
    201,
  );
});

// --- Admin Price Shield & Business Inquiries Governance ---

adminRoutes.get("/admin/price-shield", async (c) => {
  const policy = await loadPriceShieldPolicy(c.env);
  const impact = await computeShieldImpactSummary(c.env, policy);
  return c.json({ ok: true as const, policy, impact });
});

adminRoutes.put("/admin/price-shield", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  const policy = await savePriceShieldPolicy(c.env, body);
  try {
    const customReason = typeof body.reason === "string" ? body.reason.trim() : "";
    const summaryParts = [
      `enabled=${policy.enabled}`,
      `mode=${policy.mode}`,
      `marketFloor=${policy.marketFloorEnabled}`,
      `blacklist=${policy.blacklistDomains.length}`,
    ];
    await appendGovernanceLog(c.env, {
      action: "policy_change",
      targetDomain: "*",
      reason: customReason || `更新价格保护策略（${summaryParts.join(", ")}）`,
      notifiedTarget: Boolean(body.notifiedTarget),
      actor: "admin",
    });
  } catch {
    // non-fatal: never break policy update if KV write fails
  }
  const impact = await computeShieldImpactSummary(c.env, policy);
  return c.json({ ok: true as const, policy, impact });
});

adminRoutes.get("/admin/inquiries", async (c) => {
  try {
    const res = await listInboxItems(c.env, { source: "inquiry", limit: 100 });
    return c.json({ ok: true as const, items: res.items.map(mapIntakeItemToBusinessInquiry) });
  } catch {
    return c.json({ ok: false, error: "storage_unavailable" }, 503);
  }
});

adminRoutes.patch("/admin/inquiries/:id", async (c) => {
  const id = decodeURIComponent(c.req.param("id")).trim();
  const body = (await c.req.json().catch(() => null)) as { status?: unknown; reason?: unknown } | null;
  const rawStatus = typeof body?.status === "string" ? body.status.trim() : "";
  if (rawStatus !== "new" && rawStatus !== "contacted" && rawStatus !== "closed") {
    return c.json({ ok: false, error: "invalid_status" }, 400);
  }
  let detail;
  try {
    detail = await getInboxItemDetail(c.env, id);
  } catch {
    return c.json({ ok: false, error: "storage_unavailable" }, 503);
  }
  if (!detail) {
    return c.json({ ok: false, error: "inquiry_not_found" }, 404);
  }
  const actor = (await getAuthenticatedUsername(c)) || "admin-token";
  const reason =
    typeof body?.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : detail.item.status === "closed" && rawStatus !== "closed"
        ? "compat_reopen"
        : "";
  const updated = await transitionInboxItem(c.env, detail.item.id, {
    status: rawStatus,
    expectedRevision: detail.item.revision,
    actor,
    reason,
  });
  if (!updated.ok) {
    return c.json({ ok: false, error: updated.error }, updated.status);
  }
  return c.json({ ok: true as const, record: mapIntakeItemToBusinessInquiry(updated.item) });
});

// --- Admin One-Time Pro Activation Codes (Phase-1 Self-Hosted Redemption) ---

adminRoutes.get("/admin/activation-codes", async (c) => {
  const items = await listActivationCodes(c.env, 100);
  return c.json({ ok: true as const, items });
});

adminRoutes.post("/admin/activation-codes", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const durationDays = Number(body?.durationDays) || 30;
  const count = Number(body?.count) || 1;
  const note = typeof body?.note === "string" ? body.note : "";
  const created = await createActivationCodes(c.env, {
    durationDays,
    count,
    note,
    createdBy: "admin",
  });
  return c.json({ ok: true as const, created }, 201);
});

// --- Public Read-Only Governance Transparency Endpoint ---

publicAdRoutes.get("/governance/public", async (c) => {
  const [policy, partnerMap, rawLogs] = await Promise.all([
    loadPriceShieldPolicy(c.env),
    loadPartnerRegistry(c.env),
    loadGovernanceLogs(c.env, 50),
  ]);

  let certifiedCount = 0;
  let affiliateCount = 0;
  const timestamps: string[] = [];

  if (policy.updatedAt && /^\d{4}-\d{2}-\d{2}T/.test(policy.updatedAt)) {
    timestamps.push(policy.updatedAt);
  }
  if (rawLogs[0]?.createdAt) {
    timestamps.push(rawLogs[0].createdAt);
  }
  for (const entry of partnerMap.values()) {
    if (entry.tier === "certified") certifiedCount++;
    if (entry.affiliateEnabled || entry.tier === "affiliate") affiliateCount++;
    if (entry.updatedAt) timestamps.push(entry.updatedAt);
  }
  timestamps.sort((a, b) => b.localeCompare(a));
  const updatedAt = timestamps[0] ?? new Date().toISOString();

  const logs = rawLogs.map((entry) => ({
    id: entry.id,
    action: entry.action,
    targetDomain: entry.targetDomain,
    reason: entry.reason,
    notifiedTarget: Boolean(entry.notifiedTarget),
    actor: "RelayPrice 治理团队",
    createdAt: entry.createdAt,
  }));

  c.header("Cache-Control", "public, max-age=60");
  return c.json({
    ok: true as const,
    updatedAt,
    redlinesCount: 5,
    algorithm: {
      weights: {
        stability: 0.35,
        latency: 0.20,
        price: 0.20,
        trust: 0.15,
        feature: 0.10,
      },
      extremeLowCapRatio: 0.15,
      extremeLowRiskMultiplier: 0.90,
      selfOperatedBoost: 0,
    },
    priceZones: PRICE_ZONE_META,
    policySummary: {
      enabled: policy.enabled,
      mode: policy.mode,
      marketFloorEnabled: policy.marketFloorEnabled,
      blacklistCount: policy.blacklistDomains.length,
    },
    partnerStats: {
      certifiedCount,
      affiliateCount,
      selfOperatedDomains: SELF_OPERATED_PROFILES.map((p) => p.canonicalDomain),
    },
    logs,
  });
});

// The shared schema strips unlisted fields at every level. Also redact paths or
// private identifiers embedded in otherwise allowed CI messages and labels.
function publicPipelineText(text: string): string {
  return /[\\/@\r\n]|\b(?:bearer\s+|sk-[\w-]{8,}|(?:password|token|secret|api[_-]?key)\s*[:=])|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(text)
    ? "[redacted]"
    : text.slice(0, 400);
}

publicAdRoutes.get("/governance/pipeline-status", async (c) => {
  c.header("Cache-Control", "public, max-age=60");
  const raw = await fetchInternalJson<{ datasets?: unknown[] }>(c.env, "pipeline-manifest.json");
  // Earlier CI snapshots called below-floor dataset counts "degraded".
  if (Array.isArray(raw?.datasets)) {
    for (const row of raw.datasets) {
      if (row && typeof row === "object" && "status" in row && row.status === "degraded") row.status = "warn";
    }
  }
  const parsed = PipelineManifestSchema.safeParse(raw);
  if (!parsed.success) return c.json({ ok: true, manifest: null });
  const manifest = parsed.data;
  manifest.schema = publicPipelineText(manifest.schema);
  manifest.generatedAt = publicPipelineText(manifest.generatedAt);
  for (const stage of manifest.stages) {
    stage.name = publicPipelineText(stage.name);
    if (stage.note) stage.note = publicPipelineText(stage.note);
  }
  for (const dataset of manifest.datasets) {
    dataset.key = publicPipelineText(dataset.key);
    dataset.label = publicPipelineText(dataset.label);
    if (dataset.updatedAt) dataset.updatedAt = publicPipelineText(dataset.updatedAt);
  }
  for (const guard of manifest.guards) {
    guard.name = publicPipelineText(guard.name);
    if (guard.detail) guard.detail = publicPipelineText(guard.detail);
  }
  return c.json({ ok: true, manifest });
});

// --- Admin Partner Registry & Governance Audit Log ---

adminRoutes.get("/admin/partners", async (c) => {
  const map = await loadPartnerRegistry(c.env);
  const items = Array.from(map.values()).sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.domain.localeCompare(b.domain),
  );
  return c.json({ ok: true as const, items });
});

adminRoutes.put("/admin/partners/:domain", async (c) => {
  let rawDomain = "";
  try {
    rawDomain = decodeURIComponent(c.req.param("domain"));
  } catch {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const domain = normalizeDomainToken(rawDomain);
  if (!domain) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const entry = await upsertPartnerEntry(c.env, domain, body);
  if (!entry) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  try {
    await appendGovernanceLog(c.env, {
      action: entry.tier === "certified" ? "partner_certified" : "affiliate_updated",
      targetDomain: entry.domain,
      reason: entry.note || "更新合作/返佣配置",
      notifiedTarget: Boolean(body.notifiedTarget),
      actor: "admin",
    });
  } catch {
    // non-fatal: keep partner upsert result intact if log append fails
  }

  return c.json({ ok: true as const, item: entry });
});

adminRoutes.delete("/admin/partners/:domain", async (c) => {
  let rawDomain = "";
  try {
    rawDomain = decodeURIComponent(c.req.param("domain"));
  } catch {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const domain = normalizeDomainToken(rawDomain);
  if (!domain) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  const deleted = await deletePartnerEntry(c.env, domain);
  if (deleted) {
    try {
      await appendGovernanceLog(c.env, {
        action: "affiliate_updated",
        targetDomain: domain,
        reason: "移除合作/返佣配置",
        notifiedTarget: false,
        actor: "admin",
      });
    } catch {
      // non-fatal
    }
  }

  return c.json({ ok: true as const, deleted });
});

adminRoutes.get("/admin/governance-log", async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 100;
  const items = await loadGovernanceLogs(c.env, limit);
  return c.json({ ok: true as const, items });
});

adminRoutes.post("/admin/governance-log", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const rawAction = typeof body.action === "string" ? body.action.trim() : "";
  if (!VALID_GOVERNANCE_ACTIONS.has(rawAction as GovernanceLogAction)) {
    return c.json({ ok: false, error: "invalid_action" }, 400);
  }
  const action = rawAction as GovernanceLogAction;

  const rawTarget = typeof body.targetDomain === "string" ? body.targetDomain.trim() : "";
  const targetDomain = rawTarget === "*" ? "*" : normalizeDomainToken(rawTarget);
  if (!targetDomain) {
    return c.json({ ok: false, error: "invalid_target_domain" }, 400);
  }

  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 400) : "";
  if (!reason) {
    return c.json({ ok: false, error: "invalid_reason" }, 400);
  }

  if ("notifiedTarget" in body && body.notifiedTarget !== undefined && typeof body.notifiedTarget !== "boolean") {
    return c.json({ ok: false, error: "invalid_notified_target" }, 400);
  }
  const notifiedTarget = Boolean(body.notifiedTarget);

  const item = await appendGovernanceLog(c.env, {
    action,
    targetDomain,
    reason,
    notifiedTarget,
    actor: "admin",
  });
  return c.json({ ok: true as const, item }, 201);
});

// --- Admin Live Rate Verification Queue & Real-Time KV Rate Overrides ---

const RATE_QUEUE_FLAGSHIP_SLUGS = [
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "gpt-6-astra",
  "deepseek-v4.1-flash",
  "deepseek-v3.2",
  "gemini-4-carbon",
] as const;

const UNVERIFIED_RATE_FLAGS = new Set([
  "USD_FX_CONFLICT",
  "AMBIGUOUS_73",
  "SUSPECTED_DEFAULT_73",
  "NULL_RATE",
]);

adminRoutes.get("/admin/rate-queue", async (c) => {
  const rawLimit = Number(c.req.query("limit") || 80);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(10, Math.min(200, Math.trunc(rawLimit))) : 80;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const flagFilter = (c.req.query("flag") || "").trim().toUpperCase();

  const [stationsSnap, evStations, overridesStore, ...flagshipMaps] = await Promise.all([
    loadStationsSnapshot(c.env),
    loadEvidenceStations(c.env),
    loadLiveRateOverrides(c.env),
    ...RATE_QUEUE_FLAGSHIP_SLUGS.map((slug) => loadEvidenceModel(c.env, slug)),
  ]);

  const activeSorted = (stationsSnap?.list ?? [])
    .filter((s) => s.status === "active" && !s.isFlagged)
    .sort((a, b) => b.score - a.score || a.domainLower.localeCompare(b.domainLower));

  const rankMap = new Map<string, number>();
  const stationByDom = new Map<string, (typeof activeSorted)[number]>();
  for (let i = 0; i < activeSorted.length; i++) {
    const s = activeSorted[i]!;
    rankMap.set(s.domainLower, i + 1);
    stationByDom.set(s.domainLower, s);
  }

  // Track which domains appear in the Top 30 of each flagship model
  const flagshipTop30Models = new Map<string, string[]>();
  const flagshipAllModels = new Map<string, string[]>();
  RATE_QUEUE_FLAGSHIP_SLUGS.forEach((slug, idx) => {
    const mMap = flagshipMaps[idx];
    if (!mMap || mMap.size === 0) return;
    const rankedInModel: Array<{ dom: string; score: number }> = [];
    for (const dom of mMap.keys()) {
      const s = stationByDom.get(dom);
      if (!s) continue;
      rankedInModel.push({ dom, score: s.score });
      const curAll = flagshipAllModels.get(dom) ?? [];
      curAll.push(slug);
      flagshipAllModels.set(dom, curAll);
    }
    rankedInModel.sort((a, b) => b.score - a.score || a.dom.localeCompare(b.dom));
    for (const item of rankedInModel.slice(0, 30)) {
      const cur = flagshipTop30Models.get(item.dom) ?? [];
      cur.push(slug);
      flagshipTop30Models.set(item.dom, cur);
    }
  });

  let flagshipTop30Pending = 0;
  let top1000Pending = 0;

  interface QueueRow {
    domain: string;
    name: string;
    score: number;
    rank: number;
    storedTopupPrice: number | null;
    rateFlag: string;
    rateExtracted: number | null;
    inFlagshipTop30: boolean;
    flagshipTop30Models: string[];
    flagshipModelsCount: number;
    minTopupCny: number | null;
    payMethods: string[];
    noticeExcerpt: string | null;
    systemLabel: string | null;
  }

  const allPending: QueueRow[] = [];
  for (let i = 0; i < Math.min(activeSorted.length, 2500); i++) {
    const s = activeSorted[i]!;
    const ev = evStations.byDomain.get(s.domainLower);
    const rf =
      ev?.rateFlag ??
      (s.topupPrice == null ? "NULL_RATE" : Math.abs(s.topupPrice - 7.3) < 0.05 ? "AMBIGUOUS_73" : "CLAIMED");
    if (!UNVERIFIED_RATE_FLAGS.has(rf)) continue;

    const top30List = flagshipTop30Models.get(s.domainLower) ?? [];
    const inTop30 = top30List.length > 0;
    if (inTop30) flagshipTop30Pending += 1;
    if (i < 1000) top1000Pending += 1;

    if (flagFilter && rf !== flagFilter) continue;
    if (q && !s.domainLower.includes(q) && !s.name.toLowerCase().includes(q)) continue;

    allPending.push({
      domain: s.domain,
      name: s.name,
      score: Math.round(s.score * 10) / 10,
      rank: i + 1,
      storedTopupPrice: s.topupPrice ?? null,
      rateFlag: rf,
      rateExtracted: ev?.rateExtracted ?? null,
      inFlagshipTop30: inTop30,
      flagshipTop30Models: top30List,
      flagshipModelsCount: (flagshipAllModels.get(s.domainLower) ?? []).length,
      minTopupCny: ev?.minTopupCny ?? null,
      payMethods: ev?.payMethods ?? [],
      noticeExcerpt: ev?.noticeExcerpt ?? null,
      systemLabel: ev?.systemLabel ?? null,
    });
  }

  allPending.sort((a, b) => {
    if (a.inFlagshipTop30 !== b.inFlagshipTop30) return a.inFlagshipTop30 ? -1 : 1;
    if (a.flagshipTop30Models.length !== b.flagshipTop30Models.length) {
      return b.flagshipTop30Models.length - a.flagshipTop30Models.length;
    }
    if (a.score !== b.score) return b.score - a.score;
    return a.rank - b.rank;
  });

  const overridesList = Object.entries(overridesStore.entries)
    .map(([domain, ov]) => {
      const s = stationByDom.get(domain);
      return {
        domain,
        name: s?.name || domain,
        rank: rankMap.get(domain) ?? null,
        storedTopupPrice: s?.topupPrice ?? null,
        ...ov,
      };
    })
    .sort((a, b) => (a.verifiedAt < b.verifiedAt ? 1 : -1));

  return c.json({
    ok: true as const,
    summary: {
      flagshipTop30Pending,
      top1000Pending,
      liveOverridesCount: overridesList.length,
      overridesVersion: overridesStore.version,
      kvEnabled: Boolean(c.env.AUTH_KV),
    },
    queue: allPending.slice(0, limit),
    totalMatching: allPending.length,
    overrides: overridesList,
  });
});

adminRoutes.put("/admin/rate-overrides/:domain", async (c) => {
  const rawDom = decodeURIComponent(c.req.param("domain")).trim();
  const dom = normalizeDomainToken(rawDom);
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const rateCny =
    typeof body.rateCny === "number"
      ? parseTopupActualToCny(body.rateCny)
      : typeof body.rateCny === "string" && /^\s*[0-9]+(?:\.[0-9]+)?\s*$/.test(body.rateCny)
        ? parseTopupActualToCny(Number(body.rateCny))
        : parseTopupActualToCny(body.topupActual ?? body.rateCny);

  if (rateCny == null) {
    return c.json({ ok: false, error: "invalid_rate_cny", message: "实付汇率须在 0.05 ~ 20 元/$1 之间" }, 400);
  }

  const minTopupCny =
    body.minTopupCny !== undefined && body.minTopupCny !== null && body.minTopupCny !== ""
      ? parseMinTopupToCny(body.minTopupCny)
      : null;
  const payments = normalizePaymentCodes(body.payments);
  const trialBonus = typeof body.trialBonus === "string" ? body.trialBonus.trim().slice(0, 80) : null;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : "";

  // Default confidence is L-B; L-A requires explicit opt-in AND verifiable paid-recharge evidence.
  const requestedLa =
    body.grade === "L-A" || body.confidence === "L-A" || body.rateFlag === "VERIFIED";
  const grade: "L-A" | "L-B" = requestedLa ? "L-A" : "L-B";
  const evidenceRef = normalizeEvidenceRef(body.evidenceRef);

  let res: Awaited<ReturnType<typeof upsertLiveRateOverride>>;
  if (grade === "L-A") {
    const paidCheck = validateLaPaidEvidence({
      source: "admin_panel",
      rateCny,
      paidEvidence: body.paidEvidence,
      domain: dom,
    });
    if (!paidCheck.ok) {
      return c.json(
        {
          ok: false,
          error: LA_PAID_EVIDENCE_ERROR_CODE,
          message: LA_PAID_EVIDENCE_ERROR_MESSAGE,
        },
        400,
      );
    }
    res = await upsertLiveRateOverride(c.env, dom, {
      rateCny,
      minTopupCny,
      payments,
      trialBonus,
      grade: "L-A",
      source: "admin_panel",
      verifiedBy: "admin",
      note: note || `实充核验汇率 ¥${rateCny}=$1`,
      evidenceRef: evidenceRef ?? paidCheck.evidence.rechargeOrderRef,
      paidEvidence: paidCheck.evidence,
      actor: "admin@agentied.work",
    });
  } else {
    res = await upsertLiveRateOverride(c.env, dom, {
      rateCny,
      minTopupCny,
      payments,
      trialBonus,
      grade: "L-B",
      source: "admin_panel",
      verifiedBy: "admin",
      note: note || `管理员核定汇率 ¥${rateCny}=$1`,
      evidenceRef,
      actor: "admin@agentied.work",
    });
  }

  if (!res.ok && res.error === LA_PAID_EVIDENCE_ERROR_CODE) {
    return c.json(
      {
        ok: false,
        error: LA_PAID_EVIDENCE_ERROR_CODE,
        message: LA_PAID_EVIDENCE_ERROR_MESSAGE,
      },
      400,
    );
  }
  if (!res.ok && res.override) {
    return c.json({ ok: false, error: "would_downgrade_verified", message: "该站已有 L-A 覆盖，不能降级为 L-B，请先删除" }, 409);
  }
  if (!res.ok) {
    return c.json({ ok: false, error: "kv_unavailable", message: "AUTH_KV 未绑定，无法写入实时汇率覆盖" }, 503);
  }

  try {
    await appendGovernanceLog(c.env, {
      action: "policy_change",
      targetDomain: dom,
      reason: `实时核定充值汇率 ¥${rateCny}=$1${minTopupCny ? ` · 起充¥${minTopupCny}` : ""}${note ? `（${note}）` : ""}`,
      notifiedTarget: false,
      actor: "admin",
    });
  } catch {
    // non-fatal
  }

  return c.json({ ok: true as const, domain: dom, override: res.override, version: res.version });
});

adminRoutes.delete("/admin/rate-overrides/:domain", async (c) => {
  const rawDom = decodeURIComponent(c.req.param("domain")).trim();
  const dom = normalizeDomainToken(rawDom);
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const res = await deleteLiveRateOverride(c.env, dom, { actor: "admin@agentied.work" });
  if (!res.ok) {
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  if (res.removed) {
    try {
      await appendGovernanceLog(c.env, {
        action: "policy_change",
        targetDomain: dom,
        reason: "撤销实时汇率覆盖，恢复默认快照推断",
        notifiedTarget: false,
        actor: "admin",
      });
    } catch {
      // non-fatal
    }
  }
  return c.json({ ok: true as const, domain: dom, removed: res.removed, version: res.version });
});

// ================= ADMIN ENTERPRISE PROCUREMENT WORKBENCH =================

function optFiniteNumber(raw: unknown, min = 0, max = 1_000_000): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 10000) / 10000;
}

function safeDecodeRouteParam(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

adminRoutes.get("/admin/collection", async (c) => {
  const [manifest, quality, heartbeat, enterprise, queue] = await Promise.all([
    fetchInternalJson(c.env, "pipeline-manifest.json"),
    fetchInternalJson(c.env, "slo-report.json"),
    fetchInternalJson(c.env, "ops-heartbeat.json"),
    fetchInternalJson<{iframeObserved?:Record<string,number>}>(c.env, "collection-tiers.json"),
    collectionQueue(c.env).catch(() => null),
  ]);
  const items = queue?.items.map(item=>{
    const stamp = enterprise?.iframeObserved?.[item.domain];
    return {...item, confirmedAt: typeof stamp==="number" && stamp>Date.parse(item.requestedAt) && stamp<=Date.now()
      ? new Date(stamp).toISOString() : null};
  });
  return c.json({ ...inspectCollection({manifest, quality, heartbeat, enterprise}), queue:queue?{...queue,items}:null });
});

adminRoutes.post("/admin/collection/queue", async (c) => {
  if (!c.req.header("Content-Type")?.startsWith("application/json") ||
      c.req.header("X-RP-Client") !== "web-v2") return c.json({error:"invalid_request"},400);
  const body = await c.req.json().catch(() => null);
  if (typeof body?.domain !== "string" || !body.domain.trim()) return c.json({error:"invalid_domain"},400);
  try {
    return c.json(await collectionQueue(c.env, body.domain));
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    if (code === "invalid_domain") return c.json({error:code},400);
    if (code === "queue_full") return c.json({error:code},409);
    return c.json({error:"queue_unconfirmed"},503);
  }
});

adminRoutes.get("/admin/procurement", async (c) => {
  const rawProject = c.req.query("project");
  let projectId: string | undefined;
  if (rawProject !== undefined) {
    const check = validateStrictProjectId(rawProject);
    if (!check.ok) {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    projectId = check.projectId;
  }
  const data = await loadProcurementWorkspace(c.env, projectId);
  if (data.error === "invalid_project_id") {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  if (data.error === "project_not_found") {
    return c.json({ ok: false, error: "project_not_found", projectId }, 404);
  }
  return c.json({ ok: true as const, ...data });
});

adminRoutes.put("/admin/procurement/projects/:projectId", async (c) => {
  const decodedPid = safeDecodeRouteParam(c.req.param("projectId"));
  const pidCheck = validateStrictProjectId(decodedPid);
  if (!pidCheck.ok) {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  const pid = pidCheck.projectId;
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const rawCat = typeof body.category === "string" ? body.category.trim() : undefined;
  const category =
    rawCat && VALID_PROCUREMENT_CATEGORIES.has(rawCat as ProcurementCategory)
      ? (rawCat as ProcurementCategory)
      : undefined;

  const patch = {
    ...(typeof body.modelSlug === "string" && body.modelSlug.trim()
      ? { modelSlug: body.modelSlug.trim().toLowerCase().slice(0, 64) }
      : {}),
    ...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim().slice(0, 120) } : {}),
    ...(category ? { category } : {}),
    ...(typeof body.unitLabel === "string" ? { unitLabel: body.unitLabel.trim().slice(0, 24) } : {}),
    ...(optFiniteNumber(body.officialCallCny) !== undefined ? { officialCallCny: optFiniteNumber(body.officialCallCny) } : {}),
    ...(optFiniteNumber(body.officialInputCny) !== undefined ? { officialInputCny: optFiniteNumber(body.officialInputCny) } : {}),
    ...(optFiniteNumber(body.officialOutputCny) !== undefined ? { officialOutputCny: optFiniteNumber(body.officialOutputCny) } : {}),
    ...(optFiniteNumber(body.maxCallCny) !== undefined ? { maxCallCny: optFiniteNumber(body.maxCallCny) } : {}),
    ...(optFiniteNumber(body.maxInputCny) !== undefined ? { maxInputCny: optFiniteNumber(body.maxInputCny) } : {}),
    ...(optFiniteNumber(body.maxOutputCny) !== undefined ? { maxOutputCny: optFiniteNumber(body.maxOutputCny) } : {}),
    ...(optFiniteNumber(body.monthlyVolume, 0, 100_000_000) !== undefined &&
    optFiniteNumber(body.monthlyVolume, 0, 100_000_000) !== null
      ? { monthlyVolume: Math.round(Number(body.monthlyVolume)) }
      : {}),
    ...(typeof body.agentiedStatus === "string" ? { agentiedStatus: body.agentiedStatus.trim().slice(0, 200) } : {}),
    ...(typeof body.retailPriceNote === "string" ? { retailPriceNote: body.retailPriceNote.trim().slice(0, 160) } : {}),
    ...(typeof body.notes === "string" ? { notes: body.notes.trim().slice(0, 500) } : {}),
    ...(typeof body.runId === "string" && body.runId.trim() ? { runId: body.runId.trim().slice(0, 64) } : {}),
    ...(optFiniteNumber(body.activeStationsCount, 0, 100_000) != null
      ? { activeStationsCount: Math.round(Number(body.activeStationsCount)) }
      : {}),
    ...(Array.isArray(body.seedRows) ? { seedRows: body.seedRows.slice(0, 60) } : {}),
  };

  const res = await upsertProcurementProject(c.env, pid, patch);
  if (!res.ok) {
    if (res.error === "invalid_project_id") {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  const workspace = await loadProcurementWorkspace(c.env, pid);
  return c.json({ ok: true as const, projectId: pid, ...workspace });
});

adminRoutes.delete("/admin/procurement/projects/:projectId", async (c) => {
  const decodedPid = safeDecodeRouteParam(c.req.param("projectId"));
  const pidCheck = validateStrictProjectId(decodedPid);
  if (!pidCheck.ok) {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  const pid = pidCheck.projectId;
  const res = await deleteProcurementProject(c.env, pid);
  if (!res.ok) {
    if (res.error === "invalid_project_id") {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    if (res.error === "project_not_found") {
      return c.json({ ok: false, error: "project_not_found", projectId: pid }, 404);
    }
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  const workspace = await loadProcurementWorkspace(c.env);
  return c.json({ ok: true as const, removed: res.removed, ...workspace });
});

const handleUpsertProcurementDecision = async (c: Context<{ Bindings: Env }>) => {
  const decodedPid = safeDecodeRouteParam(c.req.param("projectId"));
  const pidCheck = validateStrictProjectId(decodedPid);
  if (!pidCheck.ok) {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  const pid = pidCheck.projectId;
  const decodedDom = safeDecodeRouteParam(c.req.param("domain"));
  const dom = decodedDom ? normalizeDomainToken(decodedDom) : "";
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const rawStage = typeof body.stage === "string" ? body.stage.trim() : "";
  const stage: ProcurementStage | undefined = VALID_PROCUREMENT_STAGES.has(rawStage as ProcurementStage)
    ? (rawStage as ProcurementStage)
    : undefined;

  const verifiedRateCny = optFiniteNumber(body.verifiedRateCny, 0.05, 20);
  const minTopupCny = optFiniteNumber(body.minTopupCny, 0, 50000);

  const res = await upsertProcurementDecision(c.env, pid, dom, {
    ...(stage ? { stage } : {}),
    ...(typeof body.groupOverride === "string" ? { groupOverride: body.groupOverride.trim().slice(0, 80) || null } : {}),
    ...(typeof body.rawModelOverride === "string"
      ? { rawModelOverride: body.rawModelOverride.trim().slice(0, 80) || null }
      : {}),
    ...(body.kindOverride === "call" || body.kindOverride === "token" ? { kindOverride: body.kindOverride } : {}),
    ...(optFiniteNumber(body.verifiedUnitCny) !== undefined
      ? { verifiedUnitCny: optFiniteNumber(body.verifiedUnitCny) }
      : {}),
    ...(optFiniteNumber(body.verifiedOutputCny) !== undefined
      ? { verifiedOutputCny: optFiniteNumber(body.verifiedOutputCny) }
      : {}),
    ...(verifiedRateCny !== undefined ? { verifiedRateCny } : {}),
    ...(minTopupCny !== undefined ? { minTopupCny } : {}),
    ...(typeof body.payMethods === "string" ? { payMethods: body.payMethods.trim().slice(0, 120) || null } : {}),
    ...(typeof body.testKeyReady === "boolean" ? { testKeyReady: body.testKeyReady } : {}),
    ...(typeof body.testKeyGroup === "string" ? { testKeyGroup: body.testKeyGroup.trim().slice(0, 80) || null } : {}),
    ...(optFiniteNumber(body.pilotBudgetCny, 0, 50000) !== undefined
      ? { pilotBudgetCny: optFiniteNumber(body.pilotBudgetCny, 0, 50000) }
      : {}),
    ...(optFiniteNumber(body.billDriftPct, -100, 1000) !== undefined
      ? { billDriftPct: optFiniteNumber(body.billDriftPct, -100, 1000) }
      : {}),
    ...(typeof body.productionChannelId === "string"
      ? { productionChannelId: body.productionChannelId.trim().slice(0, 48) || null }
      : {}),
    ...(typeof body.contactOverride === "string"
      ? { contactOverride: body.contactOverride.trim().slice(0, 180) || null }
      : {}),
    ...(typeof body.adminNote === "string" ? { adminNote: body.adminNote.trim().slice(0, 400) || null } : {}),
  });

  if (!res.ok) {
    if (res.error === "invalid_project_id") {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    if (res.error === "invalid_domain") {
      return c.json({ ok: false, error: "invalid_domain" }, 400);
    }
    if (res.error === "project_not_found") {
      return c.json({ ok: false, error: "project_not_found", projectId: pid }, 404);
    }
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }

  // Optional sync to station-wide live rate override: project decision stays independent.
  // NEVER writes L-A from procurement project name/stage; writes L-B (procurement_manual) unless
  // full verifiable paidEvidence is explicitly provided, and reports explicit sync status.
  let liveRateSync: {
    attempted: boolean;
    ok: boolean;
    confidence: "L-A" | "L-B" | null;
    error?: string;
    message?: string;
  } = {
    attempted: false,
    ok: false,
    confidence: null,
  };

  if (body.syncLiveRateOverride === true) {
    liveRateSync.attempted = true;
    if (typeof verifiedRateCny !== "number" || verifiedRateCny <= 0) {
      liveRateSync = {
        attempted: true,
        ok: false,
        confidence: null,
        error: "invalid_verified_rate_cny",
        message: "未提供合法的实付汇率，未同步全站覆盖",
      };
    } else {
      const requestedLa =
        body.grade === "L-A" || body.confidence === "L-A" || body.rateFlag === "VERIFIED";
      const hasPaidPayload = body.paidEvidence !== undefined && body.paidEvidence !== null;
      const syncPayments =
        typeof body.payMethods === "string" ? normalizePaymentCodes(body.payMethods.split(/[,\s]+/)) : [];
      const syncNote = `采购台(${pid})记录汇率 ¥${verifiedRateCny}=$1`;

      try {
        if (requestedLa || hasPaidPayload) {
          const paidCheck = validateLaPaidEvidence({
            source: "procurement_manual",
            rateCny: verifiedRateCny,
            paidEvidence: body.paidEvidence,
            domain: dom,
          });
          if (!paidCheck.ok) {
            liveRateSync = {
              attempted: true,
              ok: false,
              confidence: null,
              error: paidCheck.error,
              message: paidCheck.message,
            };
          } else {
            const syncRes = await upsertLiveRateOverride(c.env, dom, {
              rateCny: verifiedRateCny,
              minTopupCny: minTopupCny ?? null,
              payments: syncPayments,
              trialBonus: null,
              grade: "L-A",
              source: "procurement_manual",
              verifiedBy: "admin",
              note: syncNote,
              evidenceRef: paidCheck.evidence.rechargeOrderRef,
              paidEvidence: paidCheck.evidence,
              actor: "admin@agentied.work",
            });
            liveRateSync = {
              attempted: true,
              ok: syncRes.ok,
              confidence: syncRes.ok ? "L-A" : null,
              ...(syncRes.ok
                ? {}
                : { error: syncRes.error || "live_rate_sync_failed", ...(syncRes.message ? { message: syncRes.message } : {}) }),
            };
          }
        } else {
          const syncRes = await upsertLiveRateOverride(c.env, dom, {
            rateCny: verifiedRateCny,
            minTopupCny: minTopupCny ?? null,
            payments: syncPayments,
            trialBonus: null,
            grade: "L-B",
            source: "procurement_manual",
            verifiedBy: "admin",
            note: syncNote,
            actor: "admin@agentied.work",
          });
          liveRateSync = {
            attempted: true,
            ok: syncRes.ok,
            confidence: syncRes.ok ? "L-B" : null,
            ...(syncRes.ok
              ? {}
              : { error: syncRes.error || "live_rate_sync_failed", ...(syncRes.message ? { message: syncRes.message } : {}) }),
          };
        }
      } catch (e) {
        liveRateSync = {
          attempted: true,
          ok: false,
          confidence: null,
          error: "live_rate_sync_exception",
          message: e instanceof Error ? e.message : "sync_failed",
        };
      }
    }
  }

  try {
    await appendGovernanceLog(c.env, {
      action: "policy_change",
      targetDomain: dom,
      reason: `采购台维护 [${pid}] 状态=${res.decision?.stage}${res.decision?.verifiedUnitCny != null ? ` 实价=¥${res.decision.verifiedUnitCny}` : ""}`,
      notifiedTarget: false,
      actor: "admin",
    });
  } catch {
    // non-fatal
  }

  const workspace = await loadProcurementWorkspace(c.env, pid);
  return c.json({ ok: true as const, decision: res.decision, liveRateSync, ...workspace });
};

adminRoutes.put("/admin/procurement/decisions/:projectId/:domain", handleUpsertProcurementDecision);
adminRoutes.patch("/admin/procurement/decisions/:projectId/:domain", handleUpsertProcurementDecision);

adminRoutes.post("/admin/procurement/batch-stage", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  const pidCheck = validateStrictProjectId(body.projectId);
  if (!pidCheck.ok) {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  const pid = pidCheck.projectId;
  const rawStage = typeof body.stage === "string" ? body.stage.trim() : "";
  const domains = Array.isArray(body.domains)
    ? body.domains.map((d) => String(d || "").trim()).filter(Boolean)
    : [];

  if (!VALID_PROCUREMENT_STAGES.has(rawStage as ProcurementStage) || domains.length === 0) {
    return c.json({ ok: false, error: "invalid_batch_params" }, 400);
  }
  const pilotBudgetCny = optFiniteNumber(body.pilotBudgetCny, 0, 50000);
  const adminNote = typeof body.adminNote === "string" ? body.adminNote.trim().slice(0, 300) : undefined;

  const res = await batchUpdateProcurementStage(
    c.env,
    pid,
    domains,
    rawStage as ProcurementStage,
    pilotBudgetCny,
    adminNote,
  );
  if (!res.ok) {
    if (res.error === "invalid_project_id") {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    if (res.error === "project_not_found") {
      return c.json({ ok: false, error: "project_not_found", projectId: pid }, 404);
    }
    if (res.error === "invalid_stage") {
      return c.json({ ok: false, error: "invalid_batch_params" }, 400);
    }
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  const workspace = await loadProcurementWorkspace(c.env, pid);
  return c.json({ ok: true as const, updatedCount: res.updatedCount, ...workspace });
});

adminRoutes.delete("/admin/procurement/decisions/:projectId/:domain", async (c) => {
  const decodedPid = safeDecodeRouteParam(c.req.param("projectId"));
  const pidCheck = validateStrictProjectId(decodedPid);
  if (!pidCheck.ok) {
    return c.json({ ok: false, error: "invalid_project_id" }, 400);
  }
  const pid = pidCheck.projectId;
  const decodedDom = safeDecodeRouteParam(c.req.param("domain"));
  const dom = decodedDom ? normalizeDomainToken(decodedDom) : "";
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const res = await deleteProcurementDecision(c.env, pid, dom);
  if (!res.ok) {
    if (res.error === "invalid_project_id") {
      return c.json({ ok: false, error: "invalid_project_id" }, 400);
    }
    if (res.error === "invalid_domain") {
      return c.json({ ok: false, error: "invalid_domain" }, 400);
    }
    if (res.error === "project_not_found") {
      return c.json({ ok: false, error: "project_not_found", projectId: pid }, 404);
    }
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  const workspace = await loadProcurementWorkspace(c.env, pid);
  return c.json({ ok: true as const, removed: res.removed, ...workspace });
});

const KV_PROC_INSPECT_PREFIX = "proc:inspect:v1:";
const INSPECT_SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}|"(?:password|cookie|cookies|access_token|refresh_token|session|secret|raw_key|api_key)"\s*:)/i;

adminRoutes.put("/admin/procurement/inspect-cache/:domain", async (c) => {
  const dom = normalizeDomainToken(decodeURIComponent(c.req.param("domain")));
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  if (!c.env.AUTH_KV) {
    return c.json({ ok: false, error: "kv_unavailable" }, 503);
  }
  const rawBody = await c.req.text().catch(() => "");
  if (!rawBody || rawBody.length > 260_000) {
    return c.json({ ok: false, error: "invalid_payload_size" }, 400);
  }
  if (INSPECT_SECRET_RE.test(rawBody)) {
    return c.json({ ok: false, error: "secret_rejected" }, 400);
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }
  if (!parsed || typeof parsed !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }
  const cleanTokens = Array.isArray(parsed.tokens)
    ? parsed.tokens.slice(0, 50).map((t) => {
        const rec = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
        return {
          id: rec.id ?? null,
          name: String(rec.name ?? "").slice(0, 80),
          group: String(rec.group ?? "").slice(0, 80),
          status: Number(rec.status ?? 1),
          unlimitedQuota: Boolean(rec.unlimitedQuota),
          remainQuotaCny: Number(rec.remainQuotaCny ?? 0),
          keyMasked: String(rec.keyMasked ?? "").slice(0, 32),
        };
      })
    : [];
  const sanitized = {
    ok: true,
    domain: dom,
    effectiveOrigin: typeof parsed.effectiveOrigin === "string" ? parsed.effectiveOrigin.slice(0, 200) : `https://${dom}`,
    systemName: typeof parsed.systemName === "string" ? parsed.systemName.slice(0, 120) : dom,
    loginOk: Boolean(parsed.loginOk),
    hasVaultAccount: Boolean(parsed.hasVaultAccount ?? parsed.loginOk),
    usernameHint: typeof parsed.usernameHint === "string" ? parsed.usernameHint.slice(0, 80) : null,
    reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 240) : undefined,
    fetchedAt: typeof parsed.fetchedAt === "string" ? parsed.fetchedAt.slice(0, 40) : new Date().toISOString(),
    loginUrl: typeof parsed.loginUrl === "string" ? parsed.loginUrl.slice(0, 240) : `https://${dom}/login`,
    account: parsed.account && typeof parsed.account === "object" ? parsed.account : undefined,
    wallet: parsed.wallet && typeof parsed.wallet === "object" ? parsed.wallet : undefined,
    usableGroups: Array.isArray(parsed.usableGroups) ? parsed.usableGroups.slice(0, 80) : [],
    totalModelsCount: typeof parsed.totalModelsCount === "number" ? parsed.totalModelsCount : 0,
    matchedModels: Array.isArray(parsed.matchedModels) ? parsed.matchedModels.slice(0, 120) : [],
    catalogModels: Array.isArray(parsed.catalogModels) ? parsed.catalogModels.slice(0, 300) : [],
    tokens: cleanTokens,
    screenshots: [],
    cachedAt: new Date().toISOString(),
    source: "cloud_admin_cache",
  };
  const serialized = JSON.stringify(sanitized);
  if (INSPECT_SECRET_RE.test(serialized) || serialized.length > 260_000) {
    return c.json({ ok: false, error: "secret_or_size_rejected" }, 400);
  }
  await c.env.AUTH_KV.put(`${KV_PROC_INSPECT_PREFIX}${dom}`, serialized);
  return c.json({ ok: true as const, domain: dom, cachedAt: sanitized.cachedAt });
});

adminRoutes.get("/admin/procurement/inspect-cache/:domain", async (c) => {
  const dom = normalizeDomainToken(decodeURIComponent(c.req.param("domain")));
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const modelSlug = (c.req.query("modelSlug") || "").trim().toLowerCase();
  if (c.env.AUTH_KV) {
    try {
      const cached = await c.env.AUTH_KV.get<Record<string, unknown>>(`${KV_PROC_INSPECT_PREFIX}${dom}`, "json");
      if (cached && typeof cached === "object") {
        const allCatalog = Array.isArray(cached.catalogModels) ? (cached.catalogModels as Array<Record<string, unknown>>) : [];
        const cachedMatched = Array.isArray(cached.matchedModels) ? cached.matchedModels : [];
        const matched =
          modelSlug && allCatalog.length > 0
            ? allCatalog.filter((m) => String(m.modelName || "").toLowerCase().includes(modelSlug))
            : cachedMatched;
        return c.json({
          ...cached,
          ok: true,
          matchedModels: matched.length > 0 ? matched : cachedMatched,
          source: "cloud_admin_cache",
        });
      }
    } catch {
      // fall through to D1 L1/L3 synthesis
    }
  }

  // Fallback synthesis from D1 0009 observation tables so online admin always has visibility
  let l1Row: Record<string, unknown> | null = null;
  let channels: Array<Record<string, unknown>> = [];
  let ledgerRow: Record<string, unknown> | null = null;
  try {
    l1Row = await c.env.DB.prepare(
      `SELECT domain, observed_at, source_type, auth_state, balance_visible, concurrency, usd_to_cny_rate, groups_json
       FROM station_postlogin_l1 WHERE domain = ? LIMIT 1`,
    )
      .bind(dom)
      .first<Record<string, unknown>>();
    const chRes = await c.env.DB.prepare(
      `SELECT channel_name, primary_model, availability_7d, primary_latency_ms, status
       FROM channel_monitors WHERE domain = ? ORDER BY channel_name LIMIT 50`,
    )
      .bind(dom)
      .all<Record<string, unknown>>();
    channels = chRes.results ?? [];
    ledgerRow = await c.env.DB.prepare(
      `SELECT stage, status, group_name, effective_cny_rate, updated_at
       FROM procurement_ledger WHERE domain = ? ORDER BY updated_at DESC LIMIT 1`,
    )
      .bind(dom)
      .first<Record<string, unknown>>();
  } catch {
    // non-fatal
  }

  let parsedGroups: Array<{ group: string; description: string; ratio: number }> = [];
  if (l1Row && typeof l1Row.groups_json === "string") {
    try {
      const g = JSON.parse(l1Row.groups_json);
      if (Array.isArray(g)) {
        parsedGroups = g.slice(0, 50).map((item: unknown) => {
          if (typeof item === "string") return { group: item, description: "D1 L1 同步分组", ratio: 1 };
          const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          return {
            group: String(obj.group || obj.name || "default"),
            description: String(obj.description || obj.desc || "D1 L1 同步分组"),
            ratio: Number(obj.ratio ?? 1) || 1,
          };
        });
      }
    } catch {
      // ignore
    }
  }
  if (parsedGroups.length === 0 && channels.length > 0) {
    parsedGroups = channels.map((ch) => ({
      group: String(ch.channel_name || "channel"),
      description: `L1 监控通道 · 主模型 ${String(ch.primary_model || "-")} · 7d ${ch.availability_7d ?? "-"}%`,
      ratio: 1,
    }));
  }

  return c.json({
    ok: true,
    domain: dom,
    effectiveOrigin: `https://${dom}`,
    systemName: dom,
    loginOk: Boolean(l1Row || ledgerRow),
    hasVaultAccount: Boolean(l1Row || ledgerRow),
    reason: l1Row
      ? "当前展示已上传云端的 D1 L1/台账观测快照；如需实时建 Key 或弹窗登录，请保持本机 8791 桥接运行。"
      : "云端暂无该站登录后后台快照；请在本机启动 tools/procurement_live_bridge.py 后点「重新登录拉取」自动同步上云。",
    fetchedAt: String(l1Row?.observed_at || ledgerRow?.updated_at || new Date().toISOString()),
    loginUrl: `https://${dom}/login`,
    account: l1Row
      ? {
          username: "已同步云端脱敏快照",
          userId: null,
          assignedGroup: String(ledgerRow?.group_name || "default"),
          balanceCny: Number(l1Row.balance_visible ?? 0) || 0,
          usedCny: 0,
          requestCount: 0,
        }
      : undefined,
    wallet: l1Row
      ? {
          walletRateCnyPerUsd: Number(l1Row.usd_to_cny_rate ?? ledgerRow?.effective_cny_rate ?? 1) || 1,
          quotaPerUnit: 500000,
          topUpLink: `https://${dom}/topup`,
          turnstileCheck: false,
          emailVerification: false,
        }
      : undefined,
    usableGroups: parsedGroups,
    totalModelsCount: 0,
    matchedModels: [],
    catalogModels: [],
    tokens: [],
    screenshots: [],
    source: l1Row ? "d1_l1_cloud_fallback" : "cloud_empty",
  });
});

// ================= ADMIN E2EE PER-DOMAIN CLOUD VAULT (ZERO-KNOWLEDGE) =================
// Same vault_site_items table & AES-256-GCM format as regular users; server stores ciphertext only.

const ADMIN_E2EE_OWNER = "admin:procurement";

adminRoutes.get("/admin/e2ee-vault/summary", async (c) => {
  c.header("Cache-Control", "no-store");
  const summary = await getVaultSummary(c.env, ADMIN_E2EE_OWNER);
  return c.json({ ok: true as const, salt: "admin_procurement_v1", ...summary });
});

adminRoutes.get("/admin/e2ee-vault/site/:domain", async (c) => {
  c.header("Cache-Control", "no-store");
  const item = await getVaultSiteItem(c.env, ADMIN_E2EE_OWNER, c.req.param("domain"));
  return c.json({ ok: true as const, salt: "admin_procurement_v1", item });
});

adminRoutes.put("/admin/e2ee-vault/site/:domain", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ ok: false, error: "invalid_payload" }, 400);
  const res = await upsertVaultSiteItem(c.env, ADMIN_E2EE_OWNER, {
    domain: c.req.param("domain"),
    cipher: String(body.cipher || ""),
    iv: String(body.iv || ""),
    hasCookies: Boolean(body.hasCookies),
    hasKey: Boolean(body.hasKey),
  });
  if (!res.ok) return c.json(res, 400);
  return c.json(res);
});

adminRoutes.post("/admin/e2ee-vault/batch", async (c) => {
  c.header("Cache-Control", "no-store");
  const body = (await c.req.json().catch(() => null)) as { items?: unknown } | null;
  if (!body || !Array.isArray(body.items)) {
    return c.json({ ok: false, error: "invalid_items" }, 400);
  }
  const items = body.items
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((x) => ({
      domain: String(x.domain || ""),
      cipher: String(x.cipher || ""),
      iv: String(x.iv || ""),
      hasCookies: Boolean(x.hasCookies),
      hasKey: Boolean(x.hasKey),
    }));
  const res = await batchUpsertVaultSiteItems(c.env, ADMIN_E2EE_OWNER, items);
  return c.json(res);
});

// ================= ADMIN DIRECT PROVIDERS (MULTI-CHANNEL SELF-API) =================

adminRoutes.get("/admin/direct-providers", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    const providers = await listDirectProviders(c.env, { includePaused: true });
    const activeProviders = providers.filter((p) => p.status !== "paused");
    const defaultProvider =
      activeProviders.find((p) => p.slug === DEFAULT_DIRECT_PROVIDER_SLUG)?.slug ??
      activeProviders[0]?.slug ??
      null;
    return c.json({
      ok: true as const,
      defaultProvider,
      providers,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderRegistryUnavailableError) {
      return c.json({ ok: false, error: err.code, message: err.message }, 503);
    }
    throw err;
  }
});

adminRoutes.post("/admin/direct-providers", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }

  const res = await upsertDirectProvider(c.env, body);
  if (!res.ok) {
    return c.json(
      { ok: false, error: res.error, message: res.message },
      res.status ?? 400,
    );
  }

  invalidateSelfApiLiveStatusCache(res.provider.slug);
  try {
    const providers = await listDirectProviders(c.env, { includePaused: true });
    return c.json({
      ok: true as const,
      provider: res.provider,
      providers,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderRegistryUnavailableError) {
      return c.json({ ok: false, error: err.code, message: err.message }, 503);
    }
    throw err;
  }
});

adminRoutes.patch("/admin/direct-providers/:slug/status", async (c) => {
  c.header("Cache-Control", "no-store");
  let decodedSlug = "";
  try {
    decodedSlug = decodeURIComponent(c.req.param("slug"));
  } catch {
    return c.json({ ok: false, error: "invalid_slug", message: "无效的渠道标识" }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
  }

  const res = await updateDirectProviderStatus(c.env, decodedSlug, (body as Record<string, unknown>).status);
  if (!res.ok) {
    return c.json(
      { ok: false, error: res.error, message: res.message },
      res.status ?? 400,
    );
  }

  invalidateSelfApiLiveStatusCache(res.provider.slug);
  try {
    const providers = await listDirectProviders(c.env, { includePaused: true });
    return c.json({
      ok: true as const,
      provider: res.provider,
      providers,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderRegistryUnavailableError) {
      return c.json({ ok: false, error: err.code, message: err.message }, 503);
    }
    throw err;
  }
});

adminRoutes.delete("/admin/direct-providers/:slug", async (c) => {
  c.header("Cache-Control", "no-store");
  let decodedSlug = "";
  try {
    decodedSlug = decodeURIComponent(c.req.param("slug"));
  } catch {
    return c.json({ ok: false, error: "invalid_slug", message: "无效的渠道标识" }, 400);
  }

  const res = await deleteDirectProvider(c.env, decodedSlug);
  if (!res.ok) {
    return c.json(
      { ok: false, error: res.error, message: res.message },
      res.status ?? 400,
    );
  }

  invalidateSelfApiLiveStatusCache(res.slug);
  return c.json({
    ok: true as const,
    slug: res.slug,
    deleted: res.deleted,
  });
});

// ================= ADMIN UNIFIED API GATEWAY (MULTI-SUPPLIER HIDDEN ROUTING) =================

function parseAdminPositiveId(raw: string): number | null {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

adminRoutes.get("/admin/gateway/economics", async (c) => {
  c.header("Cache-Control", "no-store");
  const report = await getAdminGatewayEconomics(c.env.DB);
  return c.json({
    ok: true as const,
    ...report,
  });
});

adminRoutes.get("/admin/gateway/channels", async (c) => {
  c.header("Cache-Control", "no-store");
  const channels = await listUpstreamChannelsForAdmin(c.env.DB);
  return c.json({
    ok: true as const,
    channels,
  });
});

adminRoutes.post("/admin/gateway/channels", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const res = await upsertUpstreamChannel(c.env.DB, c.env, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json({ ok: true as const, channel: res.channel });
});

adminRoutes.patch("/admin/gateway/channels/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseAdminPositiveId(c.req.param("id"));
  if (id === null) {
    return c.json({ ok: false, error: "invalid_channel_id", message: "无效的渠道 ID" }, 400);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const res = await patchUpstreamChannel(c.env.DB, c.env, id, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json({ ok: true as const, channel: res.channel });
});

adminRoutes.delete("/admin/gateway/channels/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseAdminPositiveId(c.req.param("id"));
  if (id === null) {
    return c.json({ ok: false, error: "invalid_channel_id", message: "无效的渠道 ID" }, 400);
  }
  const deleted = await deleteUpstreamChannel(c.env.DB, id);
  if (!deleted) {
    return c.json({ ok: false, error: "channel_not_found", message: "未找到该上游渠道" }, 404);
  }
  return c.json({ ok: true as const, id, deleted: true });
});

adminRoutes.post("/admin/gateway/channels/:id/probe", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = parseAdminPositiveId(c.req.param("id"));
  if (id === null) {
    return c.json({ ok: false, error: "invalid_channel_id", message: "无效的渠道 ID" }, 400);
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed = await c.req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // empty body allowed (directory-only probe)
  }
  const probeModels = Array.isArray(body.probeModels)
    ? body.probeModels.filter((x): x is string => typeof x === "string")
    : undefined;
  const recordHealth = body.recordHealth !== false;
  const { probeUpstreamChannelForAdmin } = await import("../lib/gateway-store.js");
  const res = await probeUpstreamChannelForAdmin(c.env.DB, c.env, id, {
    probeModels,
    recordHealth,
  });
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json({ ok: true as const, ...res.report });
});

adminRoutes.get("/admin/gateway/models", async (c) => {
  c.header("Cache-Control", "no-store");
  const models = await listModels(c.env.DB, { includeDisabled: true });
  return c.json({
    ok: true as const,
    models,
  });
});

adminRoutes.post("/admin/gateway/models", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const res = await upsertModel(c.env.DB, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json({ ok: true as const, model: res.model });
});

adminRoutes.get("/admin/gateway/codes", async (c) => {
  c.header("Cache-Control", "no-store");
  const status = (c.req.query("status") || "").trim();
  const batchNote = (c.req.query("batchNote") || "").trim();
  const rawLimit = Number(c.req.query("limit") || 100);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 100;
  const codes = await listRedemptionCodesForAdmin(c.env.DB, {
    status: status || undefined,
    batchNote: batchNote || undefined,
    limit,
  });
  return c.json({
    ok: true as const,
    codes,
  });
});

adminRoutes.post("/admin/gateway/codes", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const adminUser = (await getAuthenticatedUsername(c)) || "admin-secret";
  const res = await mintRedemptionCodes(c.env.DB, adminUser, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json(res, 201);
});

adminRoutes.post("/admin/gateway/codes/revoke", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const res = await revokeRedemptionCodesForAdmin(c.env.DB, body);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json(res);
});

adminRoutes.post("/admin/gateway/wallets/:username/credit", async (c) => {
  c.header("Cache-Control", "no-store");
  let decodedUsername = "";
  try {
    decodedUsername = decodeURIComponent(c.req.param("username"));
  } catch {
    return c.json({ ok: false, error: "invalid_username", message: "无效的用户名" }, 400);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
  }
  const adminUser = (await getAuthenticatedUsername(c)) || "admin-secret";
  const res = await creditWalletByAdmin(
    c.env.DB,
    decodedUsername,
    body as Record<string, unknown>,
    adminUser,
  );
  if (!res.ok) {
    return c.json({ ok: false, error: res.error, message: res.message }, res.status);
  }
  return c.json(res);
});

adminRoutes.get("/admin/gateway/pay/status", async (c) => {
  c.header("Cache-Control", "no-store");
  const summary = await getAdminPaymentSummary(c.env.DB, c.env);
  return c.json({
    ok: true as const,
    ...summary,
  });
});

adminRoutes.get("/admin/gateway/pay/orders", async (c) => {
  c.header("Cache-Control", "no-store");
  const status = (c.req.query("status") || "").trim();
  const username = (c.req.query("username") || "").trim();
  const rawLimit = Number(c.req.query("limit") || 50);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 50;
  const orders = await listAdminPaymentOrders(c.env.DB, {
    status: status || undefined,
    username: username || undefined,
    limit,
  });
  return c.json({
    ok: true as const,
    orders,
  });
});

adminRoutes.post("/admin/gateway/pay/orders/:orderNo/confirm", async (c) => {
  c.header("Cache-Control", "no-store");
  const orderNo = c.req.param("orderNo").trim();
  if (!ORDER_NO_RE.test(orderNo)) {
    return c.json({ ok: false, error: "invalid_order_no", message: "无效的订单号" }, 400);
  }

  let note: string | undefined;
  let explicitExpectedFen: number | undefined;
  const rawText = await c.req.text();
  if (rawText.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
    }
    const body = parsed as Record<string, unknown>;
    if (typeof body.note === "string" && body.note.trim()) {
      note = body.note.trim();
    }
    if (body.expectedPayAmountFen !== undefined) {
      if (
        typeof body.expectedPayAmountFen !== "number" ||
        !Number.isSafeInteger(body.expectedPayAmountFen) ||
        body.expectedPayAmountFen <= 0
      ) {
        return c.json({ ok: false, error: "invalid_amount", message: "金额校验值无效" }, 400);
      }
      explicitExpectedFen = body.expectedPayAmountFen;
    }
  }

  const order = await getPaymentOrderByNo(c.env.DB, orderNo);
  if (!order) {
    return c.json({ ok: false, error: "order_not_found", message: "未找到该支付订单" }, 404);
  }

  const operator = (await getAuthenticatedUsername(c)) || "admin-secret";
  const tradeNo = `manual:${operator}:${Date.now()}`;

  try {
    const settled = await settlePaymentOrderAtomically(c.env.DB, {
      orderNo: order.orderNo,
      provider: "manual",
      tradeNo,
      expectedPayAmountFen: explicitExpectedFen ?? order.payAmountFen,
      note,
    });
    if (!settled.ok) {
      return c.json({ ok: false, error: settled.error, message: settled.message }, settled.status);
    }
    return c.json({
      ok: true as const,
      alreadyPaid: settled.alreadyPaid,
      order: settled.order,
      wallet: settled.wallet,
    });
  } catch {
    return c.json(
      { ok: false, error: "settlement_error", message: "确认入账暂时失败，订单状态已回滚，请稍后重试" },
      503,
    );
  }
});

// ================= SELF-API PARTNER MANAGEMENT & MONTHLY STATEMENT =================
// Strictly separated under /admin/gateway/partners/* (isolated from third-party KV registry /admin/partners/*).

adminRoutes.get("/admin/gateway/partners", async (c) => {
  c.header("Cache-Control", "no-store");
  const rowsRes = await c.env.DB.prepare(
    `SELECT p.code, p.display_name, p.channel_type, p.status, p.attribution_window_days,
            p.expires_at, p.notes, p.created_at, p.updated_at,
            COUNT(CASE WHEN a.revoked_at IS NULL THEN 1 END) AS active_bound_users
     FROM gw_partners p
     LEFT JOIN gw_partner_attributions a ON a.partner_code = p.code
     GROUP BY p.code
     ORDER BY p.created_at DESC
     LIMIT 200`,
  ).all<{
    code: string;
    display_name: string;
    channel_type: string;
    status: string;
    attribution_window_days: number;
    expires_at: string | null;
    notes: string | null;
    created_at: string;
    updated_at: string;
    active_bound_users: number;
  }>();

  return c.json({
    ok: true as const,
    partners: (rowsRes.results ?? []).map((r) => ({
      code: r.code,
      displayName: r.display_name,
      channelType: r.channel_type,
      status: r.status,
      attributionWindowDays: Math.trunc(Number(r.attribution_window_days) || 180),
      expiresAt: r.expires_at,
      notes: r.notes,
      activeBoundUsers: Math.trunc(Number(r.active_bound_users) || 0),
      landingUrl: `/api?partner=${encodeURIComponent(r.code)}`,
      inviteUrl: `/api?invite=${encodeURIComponent(r.code)}`,
      inviteCode: r.code,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

adminRoutes.post("/admin/gateway/partners", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const code = normalizePartnerCode(body.code);
  const displayName = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 64) : "";
  const channelType = typeof body.channelType === "string" && body.channelType.trim() ? body.channelType.trim().slice(0, 32) : "x_twitter";
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "active";
  const windowDaysRaw = Number(body.attributionWindowDays ?? 180);
  const windowDays = Number.isFinite(windowDaysRaw) ? Math.max(1, Math.min(365, Math.trunc(windowDaysRaw))) : 180;
  const parsedExpiry = parseUtcSqliteTimestamp(body.expiresAt);
  const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 300) : null;

  if (!code) {
    return c.json({ ok: false, error: "invalid_code", message: "合作标识仅支持 2-32 位小写字母、数字、下划线或短横线，且不可使用系统保留词" }, 400);
  }
  if (!displayName) {
    return c.json({ ok: false, error: "missing_name", message: "请填写合作方展示名称" }, 400);
  }
  if (status !== "active" && status !== "paused" && status !== "revoked") {
    return c.json({ ok: false, error: "invalid_status", message: "状态仅支持 active / paused / revoked" }, 400);
  }
  if (!parsedExpiry.ok) {
    return c.json({ ok: false, error: "invalid_expires_at", message: parsedExpiry.error }, 400);
  }

  await c.env.DB.prepare(
    `INSERT INTO gw_partners (code, display_name, channel_type, status, attribution_window_days, expires_at, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(code) DO UPDATE SET
       display_name = excluded.display_name,
       channel_type = excluded.channel_type,
       status = excluded.status,
       attribution_window_days = excluded.attribution_window_days,
       expires_at = excluded.expires_at,
       notes = excluded.notes,
       updated_at = datetime('now')`,
  )
    .bind(code, displayName, channelType, status, windowDays, parsedExpiry.value, notes)
    .run();

  return c.json({
    ok: true as const,
    partner: {
      code,
      displayName,
      channelType,
      status,
      attributionWindowDays: windowDays,
      expiresAt: parsedExpiry.value,
      landingUrl: `/api?partner=${encodeURIComponent(code)}`,
      inviteUrl: `/api?invite=${encodeURIComponent(code)}`,
      inviteCode: code,
    },
  });
});

adminRoutes.get("/admin/gateway/partners/:code/statement", async (c) => {
  c.header("Cache-Control", "no-store");
  const code = normalizePartnerCode(c.req.param("code"));
  if (!code) {
    return c.json({ ok: false, error: "invalid_code" }, 400);
  }
  const monthBounds = resolveBeijingMonthBounds(c.req.query("month"));
  if (!monthBounds.ok) {
    return c.json({ ok: false, error: "invalid_month", message: monthBounds.error }, 400);
  }
  const { month, startUtc, endUtc } = monthBounds;

  const partner = await c.env.DB.prepare(
    `SELECT code, display_name, channel_type, status, attribution_window_days, expires_at FROM gw_partners WHERE code = ?`,
  )
    .bind(code)
    .first<{
      code: string;
      display_name: string;
      channel_type: string;
      status: string;
      attribution_window_days: number;
      expires_at: string | null;
    }>();
  if (!partner) {
    return c.json({ ok: false, error: "partner_not_found" }, 404);
  }

  const [boundStats, rowsRes, ledgerAudit] = await Promise.all([
    c.env.DB.prepare(
      `SELECT
         COUNT(CASE WHEN revoked_at IS NULL THEN 1 END) AS active_bound,
         COUNT(CASE WHEN bound_at >= ? AND bound_at < ? THEN 1 END) AS new_in_month
       FROM gw_partner_attributions
       WHERE partner_code = ?`,
    )
      .bind(startUtc, endUtc, code)
      .first<{ active_bound: number; new_in_month: number }>(),
    c.env.DB.prepare(
      `SELECT
         o.model_id AS model_id,
         COALESCE(t.tier, 'unmapped') AS tier,
         COALESCE(t.commission_bps, 0) AS commission_bps,
         COUNT(*) AS settled_orders,
         COUNT(DISTINCT o.username) AS active_paying_users,
         COALESCE(SUM(COALESCE(o.charge_micro, 0)), 0) AS paid_revenue_micro,
         COALESCE(SUM(CASE WHEN o.purchase_micro IS NOT NULL THEN COALESCE(o.charge_micro, 0) ELSE 0 END), 0) AS priced_revenue_micro,
         COALESCE(SUM(CASE WHEN o.purchase_micro IS NOT NULL THEN o.purchase_micro ELSE 0 END), 0) AS known_purchase_micro,
         COALESCE(SUM(CASE WHEN o.purchase_micro IS NULL THEN COALESCE(o.charge_micro, 0) ELSE 0 END), 0) AS unpriced_revenue_micro
       FROM gw_orders o
       INNER JOIN gw_partner_attributions a ON a.username = o.username
       LEFT JOIN gw_model_commission_tiers t ON t.model_id = o.model_id
       WHERE a.partner_code = ?
         AND o.state = 'settled'
         AND o.is_free_trial = 0
         AND COALESCE(o.charge_micro, 0) > 0
         AND COALESCE(o.settled_at, o.created_at) >= ?
         AND COALESCE(o.settled_at, o.created_at) < ?
         AND COALESCE(o.settled_at, o.created_at) >= a.bound_at
         AND COALESCE(o.settled_at, o.created_at) <= CASE
           WHEN a.revoked_at IS NOT NULL AND a.revoked_at < a.expires_at THEN a.revoked_at
           ELSE a.expires_at
         END
       GROUP BY o.model_id, t.tier, t.commission_bps
       ORDER BY paid_revenue_micro DESC`,
    )
      .bind(code, startUtc, endUtc)
      .all<{
        model_id: string;
        tier: string;
        commission_bps: number;
        settled_orders: number;
        active_paying_users: number;
        paid_revenue_micro: number;
        priced_revenue_micro: number;
        known_purchase_micro: number;
        unpriced_revenue_micro: number;
      }>(),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN l.kind = 'admin_credit' AND l.delta_micro > 0 THEN l.delta_micro ELSE 0 END), 0) AS admin_credit_micro,
         COALESCE(SUM(CASE WHEN l.kind = 'admin_debit' AND l.delta_micro < 0 THEN -l.delta_micro ELSE 0 END), 0) AS admin_debit_micro,
         COALESCE(SUM(CASE WHEN l.kind = 'usage_refund' AND l.delta_micro > 0 THEN l.delta_micro ELSE 0 END), 0) AS usage_refund_micro
       FROM api_wallet_ledger l
       INNER JOIN gw_partner_attributions a ON a.username = l.username
       WHERE a.partner_code = ?
         AND l.created_at >= ?
         AND l.created_at < ?
         AND l.created_at >= a.bound_at
         AND l.created_at <= CASE
           WHEN a.revoked_at IS NOT NULL AND a.revoked_at < a.expires_at THEN a.revoked_at
           ELSE a.expires_at
         END`,
    )
      .bind(code, startUtc, endUtc)
      .first<{
        admin_credit_micro: number;
        admin_debit_micro: number;
        usage_refund_micro: number;
      }>()
      .catch(() => null),
  ]);

  let totalPaidMicro = 0n;
  let totalPricedMicro = 0n;
  let totalUnpricedMicro = 0n;
  let totalPayableCommMicro = 0n;
  let totalPendingAuditCommMicro = 0n;
  let totalTierEstimatedCommMicro = 0n;
  const unmappedModels: string[] = [];

  const breakdown = (rowsRes.results ?? []).map((r) => {
    const paidMicro = BigInt(Math.max(0, Math.trunc(Number(r.paid_revenue_micro) || 0)));
    const pricedMicro = BigInt(Math.max(0, Math.trunc(Number(r.priced_revenue_micro) || 0)));
    const unpricedMicro = BigInt(Math.max(0, Math.trunc(Number(r.unpriced_revenue_micro) || 0)));
    const bps = BigInt(Math.max(0, Math.min(3000, Math.trunc(Number(r.commission_bps) || 0))));
    const payableCommMicro = (pricedMicro * bps) / 10_000n;
    const pendingCommMicro = (unpricedMicro * bps) / 10_000n;
    const tierEstCommMicro = (paidMicro * bps) / 10_000n;
    if (r.tier === "unmapped") unmappedModels.push(r.model_id);

    totalPaidMicro += paidMicro;
    totalPricedMicro += pricedMicro;
    totalUnpricedMicro += unpricedMicro;
    totalPayableCommMicro += payableCommMicro;
    totalPendingAuditCommMicro += pendingCommMicro;
    totalTierEstimatedCommMicro += tierEstCommMicro;

    return {
      modelId: r.model_id,
      tier: r.tier,
      commissionBps: Number(bps),
      settledOrders: Math.trunc(Number(r.settled_orders) || 0),
      activePayingUsers: Math.trunc(Number(r.active_paying_users) || 0),
      paidRevenueMicro: Number(paidMicro),
      paidRevenueCny: Number((Number(paidMicro) / 1_000_000).toFixed(4)),
      payableCommissionMicro: Number(payableCommMicro),
      payableCommissionCny: Number((Number(payableCommMicro) / 1_000_000).toFixed(4)),
      pendingCostAuditCommissionMicro: Number(pendingCommMicro),
      pendingCostAuditCommissionCny: Number((Number(pendingCommMicro) / 1_000_000).toFixed(4)),
      tierEstimatedCommissionMicro: Number(tierEstCommMicro),
      tierEstimatedCommissionCny: Number((Number(tierEstCommMicro) / 1_000_000).toFixed(4)),
      unpricedRevenueMicro: Number(unpricedMicro),
      unpricedRevenueCny: Number((Number(unpricedMicro) / 1_000_000).toFixed(4)),
    };
  });

  const adminCreditMicro = Math.max(0, Math.trunc(Number(ledgerAudit?.admin_credit_micro) || 0));
  const adminDebitMicro = Math.max(0, Math.trunc(Number(ledgerAudit?.admin_debit_micro) || 0));
  const usageRefundMicro = Math.max(0, Math.trunc(Number(ledgerAudit?.usage_refund_micro) || 0));

  return c.json({
    ok: true as const,
    month,
    timezone: "Asia/Shanghai",
    windowUtc: { startUtc, endUtc },
    partner: {
      code: partner.code,
      displayName: partner.display_name,
      channelType: partner.channel_type,
      status: partner.status,
      totalBoundUsers: Math.trunc(Number(boundStats?.active_bound) || 0),
      newBoundUsersInMonth: Math.trunc(Number(boundStats?.new_in_month) || 0),
    },
    summary: {
      paidRevenueMicro: Number(totalPaidMicro),
      paidRevenueCny: Number((Number(totalPaidMicro) / 1_000_000).toFixed(4)),
      pricedRevenueMicro: Number(totalPricedMicro),
      pricedRevenueCny: Number((Number(totalPricedMicro) / 1_000_000).toFixed(4)),
      unpricedRevenueMicro: Number(totalUnpricedMicro),
      unpricedRevenueCny: Number((Number(totalUnpricedMicro) / 1_000_000).toFixed(4)),
      payableCommissionMicro: Number(totalPayableCommMicro),
      payableCommissionCny: Number((Number(totalPayableCommMicro) / 1_000_000).toFixed(4)),
      pendingCostAuditCommissionMicro: Number(totalPendingAuditCommMicro),
      pendingCostAuditCommissionCny: Number((Number(totalPendingAuditCommMicro) / 1_000_000).toFixed(4)),
      tierEstimatedCommissionMicro: Number(totalTierEstimatedCommMicro),
      tierEstimatedCommissionCny: Number((Number(totalTierEstimatedCommMicro) / 1_000_000).toFixed(4)),
    },
    deductionAudit: {
      adminCreditMicro,
      adminCreditCny: Number((adminCreditMicro / 1_000_000).toFixed(4)),
      adminDebitMicro,
      adminDebitCny: Number((adminDebitMicro / 1_000_000).toFixed(4)),
      usageRefundMicro,
      usageRefundCny: Number((usageRefundMicro / 1_000_000).toFixed(4)),
      note: "结算前须核对人工赠额(admin_credit)与外站退款；若逐笔进价(purchase_micro)暂未入账，请按静态分档核算并人工复核毛利后结清。",
    },
    unmappedModels,
    breakdown,
  });
});

adminRoutes.get("/admin/gateway/partner-tiers", async (c) => {
  c.header("Cache-Control", "no-store");
  const rowsRes = await c.env.DB.prepare(
    `SELECT model_id, tier, commission_bps, note, updated_at
     FROM gw_model_commission_tiers
     ORDER BY commission_bps DESC, model_id ASC
     LIMIT 300`,
  ).all<{
    model_id: string;
    tier: string;
    commission_bps: number;
    note: string | null;
    updated_at: string;
  }>();

  return c.json({
    ok: true as const,
    tiers: (rowsRes.results ?? []).map((r) => ({
      modelId: r.model_id,
      tier: r.tier as "high" | "mid" | "thin" | "excluded",
      commissionBps: Math.trunc(Number(r.commission_bps) || 0),
      note: r.note,
      updatedAt: r.updated_at,
    })),
  });
});

adminRoutes.put("/admin/gateway/partner-tiers/:modelId", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawModelId = decodeURIComponent(c.req.param("modelId") || "").trim();
  if (!rawModelId || rawModelId.length > 96 || !/^[a-zA-Z0-9._:/-]+$/.test(rawModelId)) {
    return c.json({ ok: false, error: "invalid_model_id", message: "模型 ID 格式无效" }, 400);
  }
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "invalid_json", message: "请求格式无效" }, 400);
  }
  const tier = typeof body.tier === "string" ? body.tier.trim().toLowerCase() : "";
  if (tier !== "high" && tier !== "mid" && tier !== "thin" && tier !== "excluded") {
    return c.json({ ok: false, error: "invalid_tier", message: "分档仅支持 high / mid / thin / excluded" }, 400);
  }
  const bpsRaw = Number(body.commissionBps);
  if (!Number.isFinite(bpsRaw) || bpsRaw < 0 || bpsRaw > 3000) {
    return c.json({ ok: false, error: "invalid_commission_bps", message: "分成比例须在 0%–30%（0–3000 bps）之间" }, 400);
  }
  const commissionBps = tier === "excluded" ? 0 : Math.trunc(bpsRaw);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : null;

  await c.env.DB.prepare(
    `INSERT INTO gw_model_commission_tiers (model_id, tier, commission_bps, note, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(model_id) DO UPDATE SET
       tier = excluded.tier,
       commission_bps = excluded.commission_bps,
       note = excluded.note,
       updated_at = datetime('now')`,
  )
    .bind(rawModelId, tier, commissionBps, note)
    .run();

  return c.json({
    ok: true as const,
    item: {
      modelId: rawModelId,
      tier,
      commissionBps,
      note,
    },
  });
});
