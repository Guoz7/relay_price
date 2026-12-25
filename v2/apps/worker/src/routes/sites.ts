import { Hono, type Context } from "hono";
import { ReviewCreateSchema, extractChannelTagsFromText } from "@relay/shared";
import { type Env, isPrivateHost, safeJsonParse } from "../env.js";
import {
  ANON_MAX_BROWSE_PAGE,
  authRequiredJson,
  cachedOrDirectJson,
  encodeSiteToken,
  isAuthenticatedUser,
  maskDomain,
  resolveDomainParam,
} from "../lib/shield.js";
import {
  type CoreSnapshot,
  buildSteadyAlternatives,
  deriveStationPriceZone,
  formatStationDossierExtra,
  getSnapshotStationByDomain,
  isD1QuotaError,
  loadCoreSnapshot,
  loadStationDossierExtraSnapshot,
  loadStationsSnapshot,
  querySiteDetailFromSnapshot,
  querySiteHistoryFromSnapshot,
  querySiteQuotesFromSnapshot,
  resolveStationGovernanceMeta,
  sanitizePassportForPublic,
} from "../lib/snapshot.js";
import { loadPartnerRegistry } from "../lib/partners.js";
import {
  getSelfApiSupplyPoolSummary,
  loadPublicVerificationLayers,
  loadSiteObservations,
} from "../lib/procurement-store.js";
import {
  buildStationDossier,
  evaluateStationPassport,
  findGroupDescInSummary,
  loadEvidenceStations,
  lookupEvidenceStation,
  resolveCorrectedTopupScale,
  sanitizeDossierForPublic,
  scaleOptCny,
  type CurationVerifRecord,
  type EvidenceStationRecord,
} from "../lib/curation.js";
import {
  computeCompletenessScore,
  computeRequesterHash,
  enqueueDemandEnrich,
} from "../lib/scheduler.js";
import {
  getGlobalShieldedDomains,
  isDomainGloballyShielded,
  isDomainInShieldSet,
  priceShieldedJson,
  resolveShieldContext,
} from "../lib/price-shield.js";

function sanitizeDeepProfile(rawJson: string): Record<string, unknown> {
  const dp = safeJsonParse<Record<string, unknown>>(rawJson, {});
  const infra = dp.infra;
  if (infra && typeof infra === "object" && !Array.isArray(infra)) {
    const nextInfra: Record<string, unknown> = { ...(infra as Record<string, unknown>) };
    if (Array.isArray(nextInfra.mirrorDomains)) {
      nextInfra.mirrorDomains = nextInfra.mirrorDomains.map((d) => maskDomain(String(d || "")));
    }
    const cluster = nextInfra.ownerCluster;
    if (cluster && typeof cluster === "object" && !Array.isArray(cluster)) {
      const nextCluster: Record<string, unknown> = { ...(cluster as Record<string, unknown>) };
      if (Array.isArray(nextCluster.siblings)) {
        nextCluster.siblings = nextCluster.siblings.map((d) => maskDomain(String(d || "")));
      }
      nextInfra.ownerCluster = nextCluster;
    }
    if (nextInfra.statusPage && typeof nextInfra.statusPage === "object") {
      const sp = { ...(nextInfra.statusPage as Record<string, unknown>) };
      delete sp.url;
      nextInfra.statusPage = sp;
    }
    dp.infra = nextInfra;
  }
  const support = dp.support;
  if (support && typeof support === "object" && !Array.isArray(support)) {
    const nextSupport = { ...(support as Record<string, unknown>) };
    delete nextSupport.statusPageUrl;
    dp.support = nextSupport;
  }
  return dp;
}

function hydrateDeepProfileFromEvidence(
  dp: Record<string, unknown>,
  evSt: EvidenceStationRecord | null | undefined,
): Record<string, unknown> {
  if (!evSt?.infra && !evSt?.statusPageMeta) return dp;
  const out: Record<string, unknown> = { ...dp };
  const rawInfra = out.infra;
  const infra: Record<string, unknown> =
    rawInfra && typeof rawInfra === "object" && !Array.isArray(rawInfra)
      ? { ...(rawInfra as Record<string, unknown>) }
      : {};
  let infraChanged = false;

  if (evSt.infra) {
    if (!infra.cdn && evSt.infra.cdn) {
      infra.cdn = evSt.infra.cdn;
      infraChanged = true;
    }
    if (!infra.countryLabel && evSt.infra.country) {
      infra.countryLabel = evSt.infra.country;
      infraChanged = true;
    }
    if (infra.tlsDays == null && evSt.infra.tlsDays != null) {
      infra.tlsDays = evSt.infra.tlsDays;
      infraChanged = true;
    }
    if (infra.tlsValid == null && evSt.infra.tlsValid != null) {
      infra.tlsValid = evSt.infra.tlsValid;
      infraChanged = true;
    }
    if (infra.h3 == null && evSt.infra.h3 != null) {
      infra.h3 = evSt.infra.h3;
      infraChanged = true;
    }
    if (evSt.infra.h3 != null) {
      const rawCap = out.capabilities;
      const cap: Record<string, unknown> =
        rawCap && typeof rawCap === "object" && !Array.isArray(rawCap)
          ? { ...(rawCap as Record<string, unknown>) }
          : {};
      if (cap.http3 == null || (!cap.http3 && evSt.infra.h3 === true)) {
        cap.http3 = evSt.infra.h3;
        out.capabilities = cap;
      }
    }
  }

  if (evSt.statusPageMeta && (!infra.statusPage || typeof infra.statusPage !== "object")) {
    const sp: Record<string, unknown> = {};
    if (evSt.statusPageMeta.uptime24h != null) sp.uptime24h = evSt.statusPageMeta.uptime24h;
    if (evSt.statusPageMeta.status) sp.status = evSt.statusPageMeta.status;
    if (evSt.statusPageMeta.engine) sp.engine = evSt.statusPageMeta.engine;
    if (evSt.statusPageMeta.checkedAt) sp.checkedAt = evSt.statusPageMeta.checkedAt;
    if (Object.keys(sp).length > 0) {
      infra.statusPage = sp;
      infraChanged = true;
    }
  }

  if (infraChanged) {
    out.infra = infra;
  }
  return out;
}

function schedulePassiveDemandEnrich(
  c: Context<{ Bindings: Env }>,
  domain: string,
  ev: EvidenceStationRecord | null | undefined,
): void {
  if (!c.env.AUTH_KV) return;
  const { score, missingFields } = computeCompletenessScore(ev);
  if (score >= 0.5) return;
  const task = (async () => {
    const requesterHash = await computeRequesterHash(c.req.raw, c.env);
    await enqueueDemandEnrich(c.env, {
      domain,
      explicit: false,
      fieldsNeeded: missingFields,
      requesterHash,
    });
  })().catch(() => undefined);
  try {
    c.executionCtx?.waitUntil(task);
  } catch {
    void task;
  }
}

export const siteRoutes = new Hono<{ Bindings: Env }>();

interface StationRow {
  domain: string;
  name: string;
  score: number;
  grade: string;
  stage: number;
  status: string;
  is_flagged: number;
  flag_reason: string | null;
  uptime_30d: number | null;
  median_ms: number | null;
  p90_ms: number | null;
  hb_strip: string;
  traffic_rank: number | null;
  domain_age_days: number | null;
  stability_score: number;
  off_pct: number | null;
  cheaper_pct: number | null;
  topup_price: number | null;
  topup_note: string | null;
  verif_level: string;
  verif_tps: number | null;
  verif_ttft_ms: number | null;
  verif_cache_rate: number | null;
  model_count: number;
  group_count: number;
  has_free: number;
  has_web_chat: number;
  has_caveat_groups: number;
  endpoints_json: string;
  tags_json: string;
  groups_json: string;
  dims_json: string;
  contacts_json: string;
  server_address: string | null;
  docs_url: string | null;
  fetched_at: string;
  claude_mon?: number | null;
  claude_in?: number | null;
  claude_out?: number | null;
  gpt_mon?: number | null;
  gpt_in?: number | null;
  gpt_out?: number | null;
  ds_mon?: number | null;
  ds_in?: number | null;
  ds_out?: number | null;
}

function parseFreshnessMs(ts: unknown): number {
  if (typeof ts !== "string") return Number.NaN;
  const trimmed = ts.trim();
  if (!trimmed) return Number.NaN;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  return Date.parse(normalized);
}

async function finalizeSnapshotSiteDetail(
  c: Context<{ Bindings: Env }>,
  dom: string,
  snapDetail: Record<string, unknown>,
  db: D1Database | null | undefined,
): Promise<Record<string, unknown>> {
  if (c.env.AUTH_KV) {
    const evStations = await loadEvidenceStations(c.env).catch(() => null);
    const evSt = evStations?.byDomain.get(dom.trim().toLowerCase()) ?? null;
    schedulePassiveDemandEnrich(c, dom, evSt);
  }
  const [observations, verificationLayers, partnerMap, liveHealth, liveReviews] = await Promise.all([
    loadSiteObservations(c.env, dom),
    loadPublicVerificationLayers(c.env, dom).catch(() => null),
    loadPartnerRegistry(c.env),
    db
      ? db
          .prepare(
            `SELECT day_utc, checks_ok, checks_total, p50_ms, p90_ms
             FROM station_daily_health
             WHERE station_domain = ?
             ORDER BY day_utc DESC LIMIT 30`,
          )
          .bind(dom)
          .all<{
            day_utc: string;
            checks_ok: number;
            checks_total: number;
            p50_ms: number | null;
            p90_ms: number | null;
          }>()
          .catch(() => null)
      : Promise.resolve(null),
    db
      ? db
          .prepare(`SELECT COUNT(*) AS cnt, AVG(rating) AS avg_rating FROM reviews WHERE station_domain = ?`)
          .bind(dom)
          .first<{ cnt: number; avg_rating: number | null }>()
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const snapSelfGov = resolveStationGovernanceMeta(dom, partnerMap);
  const snapSupplyPool = snapSelfGov.isSelfOperated
    ? await getSelfApiSupplyPoolSummary(c.env).catch(() => undefined)
    : undefined;
  const recentHealthDays =
    liveHealth?.results && liveHealth.results.length > 0
      ? liveHealth.results
          .map((d) => ({
            dayUtc: d.day_utc,
            checksOk: d.checks_ok,
            checksTotal: d.checks_total,
            p50Ms: d.p50_ms,
            p90Ms: d.p90_ms,
          }))
          .reverse()
      : snapDetail.recentHealthDays;
  const reviewSummary =
    liveReviews && typeof liveReviews.cnt === "number" && liveReviews.cnt > 0
      ? {
          count: liveReviews.cnt,
          avg: liveReviews.avg_rating != null ? Math.round(liveReviews.avg_rating * 10) / 10 : null,
        }
      : snapDetail.reviewSummary;
  return {
    ...snapDetail,
    recentHealthDays,
    reviewSummary,
    observations,
    ...(verificationLayers ? { verificationLayers } : {}),
    ...(snapSupplyPool
      ? {
          supplyPool: {
            ...snapSupplyPool,
            qualificationSource: snapSupplyPool.qualificationSource,
          },
        }
      : {}),
  };
}

siteRoutes.get("/sites/:domain", async (c) => {
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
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
  const revealed = Boolean(shieldCtx.username);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const db = c.env.DB;
    const snapDetail = await querySiteDetailFromSnapshot(c.env, dom, shieldCtx, revealed);
    if (!db) {
      if (snapDetail) {
        return snapDetail.ok ? finalizeSnapshotSiteDetail(c, dom, snapDetail, null) : snapDetail;
      }
      return { ok: false, error: "station_not_found", domain: maskDomain(dom) };
    }
    try {
      const st = await db
        .prepare(
          `SELECT s.*, d.topup_note, d.endpoints_json, d.tags_json, d.groups_json, d.dims_json, d.contacts_json, d.server_address, d.docs_url
           FROM stations s
           LEFT JOIN station_details d ON d.domain = s.domain
           WHERE s.domain = ? LIMIT 1`,
        )
        .bind(dom)
        .first<StationRow>();
      if (!st) {
        if (snapDetail?.ok) {
          return finalizeSnapshotSiteDetail(c, dom, snapDetail, db);
        }
        return { ok: false, error: "station_not_found", domain: maskDomain(dom) };
      }
      if (snapDetail?.ok) {
        const snapFetchedMs = parseFreshnessMs(
          (snapDetail.station as { fetchedAt?: unknown } | undefined)?.fetchedAt,
        );
        const dbFetchedMs = parseFreshnessMs(st.fetched_at);
        const snapStrictlyNewer =
          Number.isFinite(snapFetchedMs) && (!Number.isFinite(dbFetchedMs) || snapFetchedMs > dbFetchedMs);
        if (snapStrictlyNewer) {
          return finalizeSnapshotSiteDetail(c, dom, snapDetail, db);
        }
      }

    const [
      flagshipQuotes,
      verifsRes,
      healthDays,
      reviewAgg,
      partnerMap,
      coreSnap,
      evidenceStations,
      dossierExtraMap,
      verificationLayers,
    ] = await Promise.all([
      db
        .prepare(
          `SELECT q.model_slug, m.canonical, m.display_name, m.median_monthly_cny, q.group_name,
                  q.input_cny, q.output_cny, q.cache_cny, q.monthly_cny, q.savings_pct, q.is_free
           FROM quotes q
           JOIN models m ON m.slug = q.model_slug
           WHERE q.station_domain = ? AND q.lane = 'standard' AND q.kind = 'token' AND q.is_anomaly = 0
           GROUP BY q.model_slug
           ORDER BY m.is_flagship DESC, m.flagship_order ASC, m.station_count DESC
           LIMIT 6`,
        )
        .bind(dom)
        .all<{
          model_slug: string;
          canonical: string;
          display_name: string;
          median_monthly_cny?: number | null;
          group_name: string;
          input_cny: number | null;
          output_cny: number | null;
          cache_cny: number | null;
          monthly_cny: number | null;
          savings_pct: number | null;
          is_free?: number;
        }>(),
      db
        .prepare(
          `SELECT tier, verdict, model_slug, uptime_24h, ttft_ms, tps, cache_hit_rate,
                  iq_passed, iq_total, source_name, summary, proof_url, verified_at
           FROM verifications WHERE station_domain = ? ORDER BY verified_at DESC LIMIT 8`,
        )
        .bind(dom)
        .all<{
          tier: string;
          verdict: string;
          model_slug: string;
          uptime_24h: number | null;
          ttft_ms: number | null;
          tps: number | null;
          cache_hit_rate: number | null;
          iq_passed: number | null;
          iq_total: number | null;
          source_name: string;
          summary: string | null;
          proof_url: string | null;
          verified_at: string;
        }>(),
      db
        .prepare(
          `SELECT day_utc, checks_ok, checks_total, p50_ms, p90_ms
           FROM station_daily_health
           WHERE station_domain = ?
           ORDER BY day_utc DESC LIMIT 30`,
        )
        .bind(dom)
        .all<{ day_utc: string; checks_ok: number; checks_total: number; p50_ms: number | null; p90_ms: number | null }>(),
      db
        .prepare(`SELECT COUNT(*) AS cnt, AVG(rating) AS avg_rating FROM reviews WHERE station_domain = ?`)
        .bind(dom)
        .first<{ cnt: number; avg_rating: number | null }>(),
      loadPartnerRegistry(c.env),
      loadCoreSnapshot(c.env),
      loadEvidenceStations(c.env),
      loadStationDossierExtraSnapshot(c.env),
      loadPublicVerificationLayers(c.env, dom).catch(() => null),
    ]);

    const evSt = lookupEvidenceStation(evidenceStations, st.domain);
    const dossierExtra = formatStationDossierExtra(
      dossierExtraMap[st.domain.toLowerCase()] ?? dossierExtraMap[st.domain],
      revealed,
    );
    schedulePassiveDemandEnrich(c, st.domain, evSt);
    const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), st.domain);
    const stationChannelTags = dossier?.channelTags ?? [];
    const { effectiveTopupPrice: siteEffectiveTopup, scale: siteFxScale } = resolveCorrectedTopupScale(
      st.topup_price,
      evSt,
    );
    const rawGroups = safeJsonParse<
      Array<{ name: string; ratio: number; selectable?: boolean; caveats?: string[]; desc?: string }>
    >(st.groups_json, []);
    const groupMetaMap = new Map(rawGroups.map((g) => [String(g.name || "").trim().toLowerCase(), g]));
    const enrichedGroups = rawGroups.map((g) => {
      const caveatsStr = Array.isArray(g.caveats) ? g.caveats.join(" ") : "";
      const gDesc = g.desc || findGroupDescInSummary(evSt?.groupSummary, g.name) || "";
      return {
        ...g,
        channelTags: extractChannelTagsFromText([g.name, gDesc, caveatsStr].filter(Boolean).join(" ")),
      };
    });

    const quoteChannelTags = (groupName: string, modelName: string) => {
      const gm = groupMetaMap.get(String(groupName || "").trim().toLowerCase());
      const gDesc = gm?.desc || findGroupDescInSummary(evSt?.groupSummary, groupName);
      const caveatsStr = Array.isArray(gm?.caveats) ? gm.caveats.join(" ") : "";
      return extractChannelTagsFromText([groupName, gDesc, caveatsStr, modelName].filter(Boolean).join(" "));
    };

    const resolvedFlagshipQuotes = (() => {
      const direct = (flagshipQuotes.results ?? []).map((q) => ({
        modelSlug: q.model_slug,
        canonical: q.canonical,
        displayName: q.display_name,
        groupName: q.group_name,
        inputCny: scaleOptCny(q.input_cny, siteFxScale, 4),
        outputCny: scaleOptCny(q.output_cny, siteFxScale, 4),
        cacheCny: scaleOptCny(q.cache_cny, siteFxScale, 4),
        monthlyCny: scaleOptCny(q.monthly_cny, siteFxScale, 2),
        savingsPct: q.savings_pct,
        channelTags: quoteChannelTags(q.group_name, q.canonical),
      }));
      if (direct.length > 0) return direct;
      const synth: typeof direct = [];
      if (st.claude_mon != null) {
        synth.push({
          modelSlug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude 旗舰",
          groupName: "default",
          inputCny: scaleOptCny(st.claude_in ?? null, siteFxScale, 4),
          outputCny: scaleOptCny(st.claude_out ?? null, siteFxScale, 4),
          cacheCny: null,
          monthlyCny: scaleOptCny(st.claude_mon, siteFxScale, 2),
          savingsPct: null,
          channelTags: quoteChannelTags("default", "claude-sonnet-5-5"),
        });
      }
      if (st.gpt_mon != null) {
        synth.push({
          modelSlug: "gpt-6-astra",
          canonical: "gpt-6-astra",
          displayName: "GPT 旗舰",
          groupName: "default",
          inputCny: scaleOptCny(st.gpt_in ?? null, siteFxScale, 4),
          outputCny: scaleOptCny(st.gpt_out ?? null, siteFxScale, 4),
          cacheCny: null,
          monthlyCny: scaleOptCny(st.gpt_mon, siteFxScale, 2),
          savingsPct: null,
          channelTags: quoteChannelTags("default", "gpt-6-astra"),
        });
      }
      if (st.ds_mon != null) {
        synth.push({
          modelSlug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek 旗舰",
          groupName: "default",
          inputCny: scaleOptCny(st.ds_in ?? null, siteFxScale, 4),
          outputCny: scaleOptCny(st.ds_out ?? null, siteFxScale, 4),
          cacheCny: null,
          monthlyCny: scaleOptCny(st.ds_mon, siteFxScale, 2),
          savingsPct: null,
          channelTags: quoteChannelTags("default", "deepseek-v4.1-flash"),
        });
      }
      return synth;
    })();

    const medianBySlug = new Map<string, number | null>();
    if (coreSnap) {
      for (const f of coreSnap.flagships) {
        medianBySlug.set(f.slug.toLowerCase(), f.medianMonthlyCny);
      }
    }
    for (const q of flagshipQuotes.results ?? []) {
      if (q.median_monthly_cny != null) {
        medianBySlug.set(q.model_slug.toLowerCase(), q.median_monthly_cny);
      }
    }

    const gov = resolveStationGovernanceMeta(st.domain, partnerMap);
    const primaryModelSlug = resolvedFlagshipQuotes[0]?.modelSlug ?? null;
    const verifRecords: CurationVerifRecord[] = (verifsRes.results ?? []).map((v) => ({
      modelSlug: v.model_slug,
      tier: v.tier,
      verdict: v.verdict,
      verifiedAt: v.verified_at,
      ttftMs: v.ttft_ms,
      tps: v.tps,
      uptime24h: v.uptime_24h,
      sourceName: v.source_name,
    }));
    const passport = sanitizePassportForPublic(
      evaluateStationPassport({
        verifLevel: st.verif_level,
        verifications: verifRecords,
        primaryModelSlug,
        hasModelListing: resolvedFlagshipQuotes.length > 0 || st.model_count > 0,
        uptime30d: st.uptime_30d,
        medianMs: st.median_ms,
        hbStrip: st.hb_strip || "............",
        hasFree: st.has_free === 1,
        topupPrice: siteEffectiveTopup,
        verifCacheRate: st.verif_cache_rate,
        fetchedAt: st.fetched_at,
        evidenceStation: evSt,
      }),
    );
    const priceZone = deriveStationPriceZone(
      resolvedFlagshipQuotes.map((q, idx) => ({
        modelSlug: q.modelSlug,
        monthlyCny: q.monthlyCny,
        isFree: (flagshipQuotes.results ?? [])[idx]?.is_free === 1 || q.monthlyCny === 0,
      })),
      medianBySlug,
      {
        hasFree: st.has_free === 1,
        rateGrade: passport.rateGrade,
        rateFlag: evSt?.rateFlag ?? null,
        rateExtracted: evSt?.rateExtracted ?? null,
        topupPrice: siteEffectiveTopup,
      },
    );

    const [observations, siteToken, steadyAlternatives, supplyPool] = await Promise.all([
      loadSiteObservations(c.env, dom),
      encodeSiteToken(st.domain, c.env),
      buildSteadyAlternatives(c.env, st.domain, primaryModelSlug, shieldCtx, partnerMap),
      gov.isSelfOperated
        ? getSelfApiSupplyPoolSummary(c.env).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const maskedDomain = maskDomain(st.domain);

    return {
      ok: true as const,
      station: {
        domain: maskedDomain,
        siteToken,
        isDomainMasked: true,
        name: st.name,
        score: st.score,
        grade: st.grade,
        stage: st.stage,
        status: st.status,
        isFlagged: st.is_flagged === 1,
        flagReason: st.flag_reason,
        uptime30d: st.uptime_30d,
        medianMs: st.median_ms,
        p90Ms: st.p90_ms,
        hbStrip: st.hb_strip || "............",
        trafficRank: st.traffic_rank,
        domainAgeDays: st.domain_age_days,
        stabilityScore: st.stability_score,
        offPct: st.off_pct,
        cheaperPct: st.cheaper_pct,
        topupPrice: siteEffectiveTopup,
        topupNote:
          siteFxScale !== 1 && siteEffectiveTopup != null
            ? `按美元实汇结算（¥${siteEffectiveTopup} = $1 额度）`
            : st.topup_note,
        verifLevel: st.verif_level,
        verifTps: st.verif_tps,
        verifTtftMs: st.verif_ttft_ms,
        verifCacheRate: st.verif_cache_rate,
        modelCount: st.model_count,
        groupCount: st.group_count,
        hasFree: st.has_free === 1,
        hasWebChat: st.has_web_chat === 1,
        hasCaveatGroups: st.has_caveat_groups === 1,
        endpoints: [] as string[],
        tags: safeJsonParse<string[]>(st.tags_json, []),
        groups: enrichedGroups,
        dims: safeJsonParse(st.dims_json, []),
        deepProfile: hydrateDeepProfileFromEvidence(sanitizeDeepProfile(st.contacts_json), evSt),
        serverAddress: null,
        docsUrl: null,
        fetchedAt: st.fetched_at,
        isSelfOperated: gov.isSelfOperated,
        isAffiliatePartner: gov.isAffiliatePartner,
        partnerTier: gov.partnerTier,
        supportsInvoice: gov.supportsInvoice,
        supportsContract: gov.supportsContract,
        supportsSla: gov.supportsSla,
        priceZone,
        channelTags: stationChannelTags,
        dossier,
      },
      observations,
      steadyAlternatives,
      flagshipQuotes: resolvedFlagshipQuotes,
      latestVerification: (() => {
        const v0 = (verifsRes.results ?? [])[0];
        return v0
          ? {
              tier: v0.tier,
              verdict: v0.verdict,
              modelSlug: v0.model_slug,
              uptime24h: v0.uptime_24h,
              ttftMs: v0.ttft_ms,
              tps: v0.tps,
              cacheHitRate: v0.cache_hit_rate,
              iqPassed: v0.iq_passed,
              iqTotal: v0.iq_total,
              sourceName: v0.source_name,
              summary: v0.summary,
              proofUrl: v0.proof_url,
              verifiedAt: v0.verified_at,
            }
          : null;
      })(),
      verifications: (verifsRes.results ?? []).map((v) => ({
        tier: v.tier,
        verdict: v.verdict,
        modelSlug: v.model_slug,
        uptime24h: v.uptime_24h,
        ttftMs: v.ttft_ms,
        tps: v.tps,
        cacheHitRate: v.cache_hit_rate,
        iqPassed: v.iq_passed,
        iqTotal: v.iq_total,
        sourceName: v.source_name,
        summary: v.summary,
        proofUrl: v.proof_url,
        verifiedAt: v.verified_at,
      })),
      recentHealthDays: (healthDays.results ?? [])
        .map((d) => ({
          dayUtc: d.day_utc,
          checksOk: d.checks_ok,
          checksTotal: d.checks_total,
          p50Ms: d.p50_ms,
          p90Ms: d.p90_ms,
        }))
        .reverse(),
      reviewSummary: {
        count: reviewAgg?.cnt ?? 0,
        avg: reviewAgg?.avg_rating != null ? Math.round(reviewAgg.avg_rating * 10) / 10 : null,
      },
      passport,
      dossierExtra,
      ...(verificationLayers ? { verificationLayers } : {}),
      ...(supplyPool
        ? {
            supplyPool: {
              ...supplyPool,
              qualificationSource: supplyPool.qualificationSource,
            },
          }
        : {}),
    };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const fallbackSnap = snapDetail ?? (await querySiteDetailFromSnapshot(c.env, dom, shieldCtx, revealed));
        if (fallbackSnap) {
          return fallbackSnap.ok ? finalizeSnapshotSiteDetail(c, dom, fallbackSnap, null) : fallbackSnap;
        }
      }
      throw err;
    }
  });
});

siteRoutes.get("/sites/:domain/quotes", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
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
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const pageSize = Math.min(authed ? 100 : 40, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const lane = (c.req.query("lane") || "all").trim() || "all";
    const group = (c.req.query("group") || "all").trim() || "all";
    const filters = { q, lane, group };
    const shardQuotes = await querySiteQuotesFromSnapshot(c.env, dom, page, pageSize, filters, {
      shardOnly: true,
    });
    if (shardQuotes) {
      return shardQuotes;
    }
    const db = c.env.DB;
    if (!db) {
      const snapQuotes = await querySiteQuotesFromSnapshot(c.env, dom, page, pageSize, filters);
      if (snapQuotes) return snapQuotes;
      return {
        ok: true as const,
        domain: maskDomain(dom),
        siteToken: await encodeSiteToken(dom, c.env),
        pagination: { page, pageSize, total: 0, totalPages: 1 },
        rows: [],
      };
    }
    try {
      const offset = (page - 1) * pageSize;

      const where: string[] = ["q.station_domain = ?"];
      const params: unknown[] = [dom];
      if (lane !== "all") {
        where.push("q.lane = ?");
        params.push(lane);
      }
      if (group !== "all") {
        where.push("q.group_name = ?");
        params.push(group);
      }
      if (q) {
        where.push("(LOWER(m.canonical) LIKE ? OR LOWER(m.display_name) LIKE ? OR LOWER(q.group_name) LIKE ?)");
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      const wSql = where.join(" AND ");

      const [cnt, rows, stTopupRow, stGroupsRow, evSts] = await Promise.all([
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM quotes q JOIN models m ON m.slug = q.model_slug WHERE ${wSql}`)
          .bind(...params)
          .first<{ cnt: number }>(),
        db
          .prepare(
            `SELECT q.model_slug, m.canonical, m.display_name, m.family, q.lane, q.group_name,
                    q.group_ratio, q.kind, q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                    q.monthly_cny, q.savings_pct, q.is_free, q.is_anomaly
             FROM quotes q
             JOIN models m ON m.slug = q.model_slug
             WHERE ${wSql}
             ORDER BY m.is_flagship DESC, m.flagship_order ASC, q.is_anomaly ASC, COALESCE(q.monthly_cny, 999999) ASC
             LIMIT ? OFFSET ?`,
          )
          .bind(...params, pageSize, offset)
          .all<Record<string, unknown>>(),
        db
          .prepare("SELECT topup_price FROM stations WHERE domain = ?")
          .bind(dom)
          .first<{ topup_price: number | null }>()
          .catch(() => null),
        db
          .prepare("SELECT groups_json FROM station_details WHERE domain = ?")
          .bind(dom)
          .first<{ groups_json: string | null }>()
          .catch(() => null),
        loadEvidenceStations(c.env),
      ]);

      const total = cnt?.cnt ?? 0;
      if (total === 0) {
        const snapQuotes = await querySiteQuotesFromSnapshot(c.env, dom, page, pageSize, filters);
        const snapTotal =
          (snapQuotes?.pagination as { total?: number } | undefined)?.total ?? 0;
        if (snapQuotes && snapTotal > 0) {
          return snapQuotes;
        }
      }

      const qEvSt = evSts.byDomain.get(dom.trim().toLowerCase()) ?? null;
      const { scale: qFxScale } = resolveCorrectedTopupScale(stTopupRow?.topup_price ?? null, qEvSt);
      const parsedGroupsForQuotes = safeJsonParse<Array<{ name: string; desc?: string; caveats?: string[] }>>(
        stGroupsRow?.groups_json || "[]",
        [],
      );
      const quoteGroupMeta = new Map(
        parsedGroupsForQuotes.map((g) => [String(g.name || "").trim().toLowerCase(), g]),
      );
      const scaledRows = (rows.results ?? []).map((r) => {
        const gName = typeof r.group_name === "string" ? r.group_name : "";
        const gm = quoteGroupMeta.get(gName.trim().toLowerCase());
        const gDesc = gm?.desc || findGroupDescInSummary(qEvSt?.groupSummary, gName) || "";
        const caveatsStr = Array.isArray(gm?.caveats) ? gm.caveats.join(" ") : "";
        const modelName = typeof r.canonical === "string" ? r.canonical : typeof r.model_slug === "string" ? r.model_slug : "";
        const channelTags = extractChannelTagsFromText([gName, gDesc, caveatsStr, modelName].filter(Boolean).join(" "));
        if (qFxScale !== 1) {
          return {
            ...r,
            input_cny: scaleOptCny(typeof r.input_cny === "number" ? r.input_cny : null, qFxScale, 4),
            output_cny: scaleOptCny(typeof r.output_cny === "number" ? r.output_cny : null, qFxScale, 4),
            cache_cny: scaleOptCny(typeof r.cache_cny === "number" ? r.cache_cny : null, qFxScale, 4),
            call_cny: scaleOptCny(typeof r.call_cny === "number" ? r.call_cny : null, qFxScale, 4),
            monthly_cny: scaleOptCny(typeof r.monthly_cny === "number" ? r.monthly_cny : null, qFxScale, 2),
            channelTags,
          };
        }
        return {
          ...r,
          channelTags,
        };
      });

      return {
        ok: true as const,
        domain: maskDomain(dom),
        siteToken: await encodeSiteToken(dom, c.env),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        rows: scaledRows,
      };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const snapQuotes = await querySiteQuotesFromSnapshot(c.env, dom, page, pageSize, filters);
        if (snapQuotes) return snapQuotes;
      }
      throw err;
    }
  });
});

// Public history windows: identical for anon / free / member (no tier-based slicing).
const PUBLIC_PRICE_DAYS = 90;
const PUBLIC_HEALTH_DAYS = 30;
const PUBLIC_VERIF_LIMIT = 20;

type HistoryTier = "anon" | "free" | "pro";

interface HistoryPricePoint {
  day: string;
  price: number;
}

interface HistoryPriceSeries {
  modelSlug: string;
  label: string;
  points: HistoryPricePoint[];
}

interface HistoryHealthPoint {
  day: string;
  uptimePct: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  checksOk: number;
  checksTotal: number;
}

interface HistoryVerificationItem {
  tier: string;
  verdict: string;
  modelSlug: string;
  uptime24h: number | null;
  ttftMs: number | null;
  tps: number | null;
  cacheHitRate: number | null;
  iqPassed: number | null;
  iqTotal: number | null;
  sourceName: string | null;
  summary: string | null;
  verifiedAt: string;
}

interface HistoryEntitlement {
  tier: HistoryTier;
  isSubscriber: boolean;
  priceDaysLimit: number;
  healthDaysLimit: number;
  verifLimit: number;
  hiddenPricePoints: number;
  hiddenHealthDays: number;
  hiddenVerifications: number;
}

function extractSnapshotVerifications(core: CoreSnapshot | null, domain: string): HistoryVerificationItem[] {
  if (!core?.verifications) return [];
  const lower = domain.toLowerCase();
  const tuples =
    core.verifications[domain] ??
    core.verifications[lower] ??
    Object.entries(core.verifications).find(([k]) => k.toLowerCase() === lower)?.[1] ??
    [];
  return tuples.map((v) => ({
    tier: v[0],
    verdict: v[1],
    modelSlug: v[2],
    uptime24h: v[3] != null ? Number(v[3]) : null,
    ttftMs: v[4] != null ? Number(v[4]) : null,
    tps: v[5] != null ? Number(v[5]) : null,
    cacheHitRate: v[6] != null ? Number(v[6]) : null,
    iqPassed: v[7] != null ? Number(v[7]) : null,
    iqTotal: v[8] != null ? Number(v[8]) : null,
    sourceName: v[9] ?? null,
    summary: v[10] ?? null,
    verifiedAt: v[12],
  }));
}

function applyHistoryEntitlement(
  raw: {
    priceSeries: HistoryPriceSeries[];
    healthSeries: HistoryHealthPoint[];
    verifications: HistoryVerificationItem[];
  },
  tier: HistoryTier,
): {
  priceSeries: HistoryPriceSeries[];
  healthSeries: HistoryHealthPoint[];
  verifications: HistoryVerificationItem[];
  entitlement: HistoryEntitlement;
} {
  const isSubscriber = tier === "pro";

  const priceSeries = raw.priceSeries.map((series) => {
    const sorted = [...series.points].sort((a, b) => a.day.localeCompare(b.day));
    return { ...series, points: sorted.slice(-PUBLIC_PRICE_DAYS) };
  });

  const sortedHealth = [...raw.healthSeries].sort((a, b) => a.day.localeCompare(b.day));
  const healthSeries = sortedHealth.slice(-PUBLIC_HEALTH_DAYS);

  const sortedVerifs = [...raw.verifications].sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt));
  const verifications = sortedVerifs.slice(0, PUBLIC_VERIF_LIMIT);

  return {
    priceSeries,
    healthSeries,
    verifications,
    entitlement: {
      tier,
      isSubscriber,
      priceDaysLimit: PUBLIC_PRICE_DAYS,
      healthDaysLimit: PUBLIC_HEALTH_DAYS,
      verifLimit: PUBLIC_VERIF_LIMIT,
      hiddenPricePoints: 0,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
    },
  };
}

siteRoutes.get("/sites/:domain/history", async (c) => {
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
  if (!dom) {
    c.header("Cache-Control", "private, no-store");
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }
  const shieldCtx = await resolveShieldContext(c);
  const historyTier: HistoryTier = shieldCtx.isSubscriber ? "pro" : shieldCtx.username ? "free" : "anon";
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  try {
    const db = c.env.DB;
    const [phRes, peersRes, changesRes, healthRes, verifRes, globalShield, stationsSnap] = await Promise.all([
      db
        .prepare(
          `SELECT h.model_slug, m.display_name, h.day_utc, h.input_cny
           FROM station_price_history h
           LEFT JOIN models m ON m.slug = h.model_slug
           WHERE h.station_domain = ?
           ORDER BY h.model_slug ASC, h.day_utc ASC`,
        )
        .bind(dom)
        .all<{ model_slug: string; display_name: string | null; day_utc: string; input_cny: number }>(),
      db
        .prepare(
          `WITH me AS (SELECT score, name FROM stations WHERE domain = ?)
           SELECT s.domain, s.name, s.grade, s.score, s.off_pct, s.uptime_30d, s.median_ms,
                  s.domain_age_days, s.stability_score, s.traffic_rank, me.name AS _self_name
           FROM stations s, me
           WHERE s.status = 'active' AND s.is_flagged = 0 AND s.domain != ?
             AND s.score BETWEEN me.score - 10 AND me.score + 10
           ORDER BY ABS(s.score - me.score) ASC, COALESCE(s.traffic_rank, 99999999) ASC
           LIMIT 30`,
        )
        .bind(dom, dom)
        .all(),
      db
        .prepare(
          `SELECT model_slug, model_name, change_type, old_in_cny, new_in_cny, pct_delta, occurred_at
           FROM price_changes WHERE station_domain = ? ORDER BY occurred_at DESC LIMIT 12`,
        )
        .bind(dom)
        .all(),
      db
        .prepare(
          `SELECT day_utc, checks_ok, checks_total, p50_ms, p90_ms
           FROM station_daily_health
           WHERE station_domain = ?
           ORDER BY day_utc DESC LIMIT 30`,
        )
        .bind(dom)
        .all<{
          day_utc: string;
          checks_ok: number;
          checks_total: number;
          p50_ms: number | null;
          p90_ms: number | null;
        }>(),
      db
        .prepare(
          `SELECT tier, verdict, model_slug, uptime_24h, ttft_ms, tps,
                  cache_hit_rate, iq_passed, iq_total, source_name, summary, verified_at
           FROM verifications
           WHERE station_domain = ?
           ORDER BY verified_at DESC LIMIT 20`,
        )
        .bind(dom)
        .all<{
          tier: string;
          verdict: string;
          model_slug: string;
          uptime_24h: number | null;
          ttft_ms: number | null;
          tps: number | null;
          cache_hit_rate: number | null;
          iq_passed: number | null;
          iq_total: number | null;
          source_name: string | null;
          summary: string | null;
          verified_at: string;
        }>(),
      shieldCtx.active
        ? getGlobalShieldedDomains(c.env, shieldCtx.policy)
        : Promise.resolve({ domains: new Set<string>(), reasons: new Map<string, string>() }),
      loadStationsSnapshot(c.env),
    ]);

    // Group price history by model
    const byModel: Record<string, HistoryPriceSeries> = {};
    for (const r of phRes.results ?? []) {
      if (!byModel[r.model_slug]) {
        byModel[r.model_slug] = { modelSlug: r.model_slug, label: r.display_name || r.model_slug, points: [] };
      }
      byModel[r.model_slug]!.points.push({ day: r.day_utc, price: r.input_cny });
    }

    const rawHealth: HistoryHealthPoint[] = (healthRes.results ?? []).map((d) => {
      const checksOk = Number(d.checks_ok ?? 0);
      const checksTotal = Number(d.checks_total ?? 0);
      return {
        day: d.day_utc,
        uptimePct: checksTotal > 0 ? Math.round((checksOk / checksTotal) * 1000) / 10 : null,
        p50Ms: d.p50_ms != null ? Number(d.p50_ms) : null,
        p90Ms: d.p90_ms != null ? Number(d.p90_ms) : null,
        checksOk,
        checksTotal,
      };
    });

    const rawVerifs: HistoryVerificationItem[] = (verifRes.results ?? []).map((v) => ({
      tier: v.tier,
      verdict: v.verdict,
      modelSlug: v.model_slug,
      uptime24h: v.uptime_24h != null ? Number(v.uptime_24h) : null,
      ttftMs: v.ttft_ms != null ? Number(v.ttft_ms) : null,
      tps: v.tps != null ? Number(v.tps) : null,
      cacheHitRate: v.cache_hit_rate != null ? Number(v.cache_hit_rate) : null,
      iqPassed: v.iq_passed != null ? Number(v.iq_passed) : null,
      iqTotal: v.iq_total != null ? Number(v.iq_total) : null,
      sourceName: v.source_name ?? null,
      summary: v.summary ?? null,
      verifiedAt: v.verified_at,
    }));

    const entitled = applyHistoryEntitlement(
      {
        priceSeries: Object.values(byModel),
        healthSeries: rawHealth,
        verifications: rawVerifs,
      },
      historyTier,
    );

    const rawPeerRows = (peersRes.results ?? []) as Array<Record<string, unknown>>;
    const selfSnap = stationsSnap?.byDomain.get(dom.toLowerCase()) ?? null;
    const rawSelfName =
      typeof rawPeerRows[0]?._self_name === "string" && rawPeerRows[0]._self_name.trim()
        ? rawPeerRows[0]._self_name.trim().toLowerCase()
        : (selfSnap?.name.trim().toLowerCase() ?? "");

    const seenPeerNames = new Set<string>();
    const seenPeerClusters = new Set<string>();
    const seenPeerBrands = new Set<string>();
    if (rawSelfName) seenPeerNames.add(rawSelfName);
    const selfCluster = (selfSnap?.brandCluster || "").trim().toLowerCase();
    if (selfCluster && selfCluster !== "__unbound__") seenPeerClusters.add(selfCluster);
    if (selfSnap?.brandKey.startsWith("b:")) seenPeerBrands.add(selfSnap.brandKey);

    const filteredPeers: Array<Record<string, unknown>> = [];
    for (const p of rawPeerRows) {
      const realDom = String(p.domain || "").trim();
      const realDomLower = realDom.toLowerCase();
      if (!realDomLower || realDomLower === dom.toLowerCase()) continue;
      if (shieldCtx.active && isDomainInShieldSet(realDomLower, shieldCtx.policy, globalShield)) {
        continue;
      }
      const nameKey = String(p.name || "").trim().toLowerCase();
      const peerSnap = stationsSnap?.byDomain.get(realDomLower);
      const clusterKey = (peerSnap?.brandCluster || "").trim().toLowerCase();
      if (nameKey && seenPeerNames.has(nameKey)) continue;
      if (clusterKey && clusterKey !== "__unbound__" && seenPeerClusters.has(clusterKey)) continue;
      if (peerSnap?.brandKey.startsWith("b:") && seenPeerBrands.has(peerSnap.brandKey)) continue;

      if (nameKey) seenPeerNames.add(nameKey);
      if (clusterKey && clusterKey !== "__unbound__") seenPeerClusters.add(clusterKey);
      if (peerSnap?.brandKey.startsWith("b:")) seenPeerBrands.add(peerSnap.brandKey);

      const { _self_name: _ignored, ...cleanPeer } = p;
      filteredPeers.push(cleanPeer);
      if (filteredPeers.length >= 5) break;
    }

    const [siteToken, maskedPeers] = await Promise.all([
      encodeSiteToken(dom, c.env),
      Promise.all(
        filteredPeers.map(async (p) => {
          const realDom = String(p.domain || "");
          return {
            ...p,
            domain: maskDomain(realDom),
            siteToken: await encodeSiteToken(realDom, c.env),
          };
        }),
      ),
    ]);

    c.header("Cache-Control", "private, no-store");
    return c.json({
      ok: true as const,
      domain: maskDomain(dom),
      siteToken,
      priceSeries: entitled.priceSeries,
      healthSeries: entitled.healthSeries,
      verifications: entitled.verifications,
      entitlement: entitled.entitlement,
      peers: maskedPeers,
      recentChanges: changesRes.results ?? [],
    });
  } catch (err) {
    if (isD1QuotaError(err)) {
      const [snapHist, coreSnap] = await Promise.all([
        querySiteHistoryFromSnapshot(c.env, dom, shieldCtx),
        loadCoreSnapshot(c.env),
      ]);
      if (snapHist) {
        const rawPriceSeries = Array.isArray(snapHist.priceSeries)
          ? (snapHist.priceSeries as HistoryPriceSeries[])
          : [];
        const rawVerifs = extractSnapshotVerifications(coreSnap, dom);
        const entitled = applyHistoryEntitlement(
          {
            priceSeries: rawPriceSeries,
            // hbStrip records recent ticks, not dated daily aggregates or check counts.
            healthSeries: [],
            verifications: rawVerifs,
          },
          historyTier,
        );
        c.header("Cache-Control", "private, no-store");
        return c.json({
          ...snapHist,
          priceSeries: entitled.priceSeries,
          healthSeries: entitled.healthSeries,
          verifications: entitled.verifications,
          entitlement: entitled.entitlement,
        });
      }
    }
    throw err;
  }
});

siteRoutes.get("/sites/:domain/reviews", async (c) => {
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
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
  try {
    const rows = await c.env.DB.prepare(
      `SELECT id, author_label, rating, tags_json, comment, created_at
       FROM reviews WHERE station_domain = ? ORDER BY created_at DESC LIMIT 30`,
    )
      .bind(dom)
      .all<{ id: number; author_label: string; rating: number; tags_json: string; comment: string; created_at: string }>();

    return c.json({
      ok: true,
      domain: maskDomain(dom),
      siteToken: await encodeSiteToken(dom, c.env),
      reviews: (rows.results ?? []).map((r) => ({
        id: r.id,
        authorLabel: r.author_label,
        rating: r.rating,
        tags: safeJsonParse<string[]>(r.tags_json, []),
        comment: r.comment,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    if (isD1QuotaError(err)) {
      return c.json({
        ok: true,
        domain: maskDomain(dom),
        siteToken: await encodeSiteToken(dom, c.env),
        reviews: [],
      });
    }
    throw err;
  }
});

siteRoutes.post("/sites/:domain/reviews", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "提交站点评价需先登录账号");
  }
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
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
  const exists = await c.env.DB.prepare("SELECT 1 FROM stations WHERE domain = ?").bind(dom).first();
  if (!exists) return c.json({ ok: false, error: "station_not_found" }, 404);

  const raw = await c.req.json().catch(() => null);
  const parsed = ReviewCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_payload", issues: parsed.error.issues }, 400);
  }

  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "local";
  const salt = c.env.REVIEW_SALT || "relay-v2-review-salt";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ip}:${salt}:${dom}`));
  const authorHash = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO reviews (station_domain, author_hash, author_label, rating, tags_json, comment, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(dom, authorHash, parsed.data.authorLabel, parsed.data.rating, JSON.stringify(parsed.data.tags), parsed.data.comment, nowIso)
    .run();

  return c.json({ ok: true, createdAt: nowIso }, 201);
});

interface LivePriceSample {
  model: string;
  kind: "token" | "call";
  group: string;
  groupRatio: number;
  inputCny: number | null;
  outputCny: number | null;
  callCny: number | null;
  quotaDisplayText: string | null;
}

interface LivePriceCheckResponse {
  ok: true;
  domain: string;
  checkedAt: string;
  cached: boolean;
  reachable: boolean;
  wafBlocked: boolean;
  statusHttp: number | null;
  pricingHttp: number | null;
  live: {
    declaredPrice: number | null;
    effectiveTopupPrice: number | null;
    topupAdjustedFrom73: boolean;
    modelPlazaQuotaDisplay: boolean;
    quotaDisplayType: string | null;
    customCurrencySymbol: string | null;
    usdExchangeRate: number | null;
    modelCount: number | null;
    samples: LivePriceSample[];
  };
  snapshot: {
    fetchedAt: string | null;
    topupPrice: number | null;
    modelCount: number;
  };
  hasDrift: boolean;
  summary: string;
}

function resolveLiveTopupPrice(st: Record<string, unknown>): {
  declaredPrice: number | null;
  effectiveTopupPrice: number | null;
  topupAdjustedFrom73: boolean;
  modelPlazaQuotaDisplay: boolean;
  quotaDisplayType: string | null;
  customCurrencySymbol: string | null;
  usdExchangeRate: number | null;
} {
  const rawPrice = Number(st.price);
  const declaredPrice = Number.isFinite(rawPrice) && rawPrice > 0 && rawPrice <= 100 ? rawPrice : null;
  const rawFx = Number(st.usd_exchange_rate);
  const usdExchangeRate = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : null;
  const qdt = typeof st.quota_display_type === "string" && st.quota_display_type.trim()
    ? st.quota_display_type.trim().toUpperCase()
    : null;
  const sym = typeof st.custom_currency_symbol === "string" && st.custom_currency_symbol.trim()
    ? st.custom_currency_symbol.trim().slice(0, 4)
    : null;
  const rawCcr = Number(st.custom_currency_exchange_rate);
  const ccr = Number.isFinite(rawCcr) && rawCcr > 0 ? rawCcr : null;
  const modelPlazaQuotaDisplay = Boolean(st.model_plaza_quota_display);
  const enableOnlineTopup = st.enable_online_topup === true;

  let effectiveTopupPrice = declaredPrice;
  let topupAdjustedFrom73 = false;
  // Commercial international USD-settlement engines (RixAPI / OpenLux / QuickRouter / 4Z API):
  // price <= 3 represents USD multiplier, while live multi-decimal usd_exchange_rate >= 5 is CNY/$ FX.
  const rawVer = typeof st.version === "string" ? st.version.trim() : "";
  const isCommercialBuildVer = /^\d{8}-\d{6}$/.test(rawVer);
  const payOnline = st.pay_online === true;
  const hasOnlinePm =
    Array.isArray(st.payment_methods) &&
    st.payment_methods.some((x) => String(x || "").trim().toLowerCase() === "online");
  const fxFrac = usdExchangeRate !== null ? usdExchangeRate.toFixed(5).replace(/0+$/, "").split(".")[1] || "" : "";
  if (
    declaredPrice !== null &&
    declaredPrice > 0 &&
    declaredPrice <= 3 &&
    usdExchangeRate !== null &&
    usdExchangeRate >= 5 &&
    usdExchangeRate <= 15 &&
    qdt !== "CNY" &&
    qdt !== "CUSTOM" &&
    (isCommercialBuildVer || (payOnline && hasOnlinePm && !qdt) || (fxFrac.length >= 3 && !qdt))
  ) {
    effectiveTopupPrice = Math.round(declaredPrice * usdExchangeRate * 10000) / 10000;
  } else if (declaredPrice !== null && Math.abs(declaredPrice - 7.3) < 1e-6 && !enableOnlineTopup) {
    const isCny1to1 = qdt === "CNY" && usdExchangeRate !== null && Math.abs(usdExchangeRate - 1) < 1e-6;
    const isCustomCny1to1 =
      qdt === "CUSTOM" &&
      (sym === "¥" || sym === "￥") &&
      usdExchangeRate !== null &&
      Math.abs(usdExchangeRate - 1) < 1e-6 &&
      ccr !== null &&
      Math.abs(ccr - 1) < 1e-6;
    if (isCny1to1 || isCustomCny1to1) {
      effectiveTopupPrice = 1;
      topupAdjustedFrom73 = true;
    }
  }
  return {
    declaredPrice,
    effectiveTopupPrice,
    topupAdjustedFrom73,
    modelPlazaQuotaDisplay,
    quotaDisplayType: qdt,
    customCurrencySymbol: sym,
    usdExchangeRate,
  };
}

function roundPrice(v: number | null): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  return Math.round(v * 1_000_000) / 1_000_000;
}

function looksLikeWafHtml(status: number | null, text: string): boolean {
  if (status !== 403 && status !== 503 && status !== 429) return false;
  return /cloudflare|just a moment|cf-browser-verification|attention required|ddos-guard|captcha/i.test(text);
}

/**
 * On-demand live pricing verification against an allowlisted station's public GET /api/status + /api/pricing.
 * Strictly auth-gated, SSRF-protected (only indexed public stations), and KV-cached for 60s per domain.
 */
siteRoutes.get("/sites/:domain/live-price-check", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "实时核对官网最新价格需先登录账号");
  }
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
  if (!dom || isPrivateHost(dom)) {
    c.header("Cache-Control", "private, no-store");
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
  let snapFetchedAt = snapSt?.fetchedAt ?? null;
  let snapTopupPrice = snapSt?.topupPrice ?? null;
  let snapModelCount = snapSt?.modelCount ?? 0;

  if (!snapSt) {
    try {
      const row = await c.env.DB.prepare(
        "SELECT fetched_at, topup_price, model_count FROM stations WHERE domain = ? LIMIT 1",
      )
        .bind(dom)
        .first<{ fetched_at: string | null; topup_price: number | null; model_count: number }>();
      if (!row) {
        return c.json({ ok: false, error: "station_not_found" }, 404);
      }
      snapFetchedAt = row.fetched_at;
      snapTopupPrice = row.topup_price;
      snapModelCount = row.model_count || 0;
    } catch (err) {
      if (isD1QuotaError(err)) {
        return c.json({ ok: false, error: "station_not_found" }, 404);
      }
      throw err;
    }
  }

  c.header("Cache-Control", "private, no-store");
  const cacheKey = `live:price:v1:${dom}`;
  if (c.env.AUTH_KV) {
    const hit = await c.env.AUTH_KV.get<LivePriceCheckResponse>(cacheKey, "json").catch(() => null);
    if (hit && hit.ok) {
      return c.json({ ...hit, domain: maskDomain(dom), cached: true });
    }
  }

  const fetchWithTimeout = async (url: string, ms = 5500): Promise<{ status: number | null; text: string }> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
      const resp = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: ac.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; RelayPrice-LiveCheck/2.0)",
          Accept: "application/json, text/plain, */*",
        },
      });
      const text = await resp.text();
      return { status: resp.status, text: text.slice(0, 1_500_000) };
    } catch {
      return { status: null, text: "" };
    } finally {
      clearTimeout(timer);
    }
  };

  const stResp = await fetchWithTimeout(`https://${dom}/api/status`);
  let wafBlocked = looksLikeWafHtml(stResp.status, stResp.text);
  let prResp: { status: number | null; text: string } = { status: null, text: "" };
  if (!wafBlocked) {
    prResp = await fetchWithTimeout(`https://${dom}/api/pricing`);
    if (looksLikeWafHtml(prResp.status, prResp.text)) {
      wafBlocked = true;
    }
  }

  let stObj: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(stResp.text) as Record<string, unknown>;
    if (parsed && typeof parsed.data === "object" && parsed.data && !Array.isArray(parsed.data)) {
      stObj = parsed.data as Record<string, unknown>;
    } else if (parsed && typeof parsed === "object") {
      stObj = parsed;
    }
  } catch {
    // non-json status
  }

  const topupInfo = resolveLiveTopupPrice(stObj);
  let liveModelCount: number | null = null;
  const samples: LivePriceSample[] = [];

  try {
    const prObj = JSON.parse(prResp.text) as Record<string, unknown>;
    const list = Array.isArray(prObj?.data) ? (prObj.data as Array<Record<string, unknown>>) : [];
    const groupRatio =
      prObj?.group_ratio && typeof prObj.group_ratio === "object" && !Array.isArray(prObj.group_ratio)
        ? (prObj.group_ratio as Record<string, unknown>)
        : {};
    if (list.length > 0) {
      liveModelCount = list.length;
      const priorityRe = /^(claude-sonnet|claude-opus|gpt-6|gpt-5|deepseek-v4|gemini-4|gemini-3)/i;
      const sorted = [...list].sort((a, b) => {
        const na = String(a.model_name || "");
        const nb = String(b.model_name || "");
        const pa = priorityRe.test(na) ? 0 : 1;
        const pb = priorityRe.test(nb) ? 0 : 1;
        return pa - pb || na.localeCompare(nb);
      });
      const rate = topupInfo.effectiveTopupPrice ?? 1;
      const quotaScale =
        topupInfo.quotaDisplayType === "CUSTOM"
          ? (Number(stObj.custom_currency_exchange_rate) || 1) * 100
          : topupInfo.quotaDisplayType === "CNY"
            ? (topupInfo.usdExchangeRate || 1) * 100
            : 100;

      for (const m of sorted) {
        if (samples.length >= 6) break;
        const modelName = String(m.model_name || "").trim();
        if (!modelName) continue;
        const groups = Array.isArray(m.enable_groups) ? (m.enable_groups as string[]) : [];
        const pickGroup = groups.includes("default") ? "default" : groups[0] || "default";
        const grRaw = Number(groupRatio[pickGroup]);
        const gr = Number.isFinite(grRaw) && grRaw >= 0 ? grRaw : 1;
        const qt = Number(m.quota_type);
        if (qt === 1) {
          const mp = Number(m.model_price);
          if (!Number.isFinite(mp)) continue;
          const basePerCall = mp * gr;
          const callCny = roundPrice(basePerCall * rate);
          const qDisp = topupInfo.modelPlazaQuotaDisplay
            ? `${Number((basePerCall * quotaScale).toFixed(4))} 配额/次`
            : null;
          samples.push({
            model: modelName,
            kind: "call",
            group: pickGroup,
            groupRatio: gr,
            inputCny: null,
            outputCny: null,
            callCny,
            quotaDisplayText: qDisp,
          });
        } else {
          const mr = Number(m.model_ratio);
          const cr = Number(m.completion_ratio);
          if (!Number.isFinite(mr) || mr < 0) continue;
          const inBase = mr * 2 * gr;
          const outBase = inBase * (Number.isFinite(cr) && cr > 0 ? cr : 1);
          const qDisp = topupInfo.modelPlazaQuotaDisplay
            ? `${Number((inBase * quotaScale).toFixed(4))} 配额/1M`
            : null;
          samples.push({
            model: modelName,
            kind: "token",
            group: pickGroup,
            groupRatio: gr,
            inputCny: roundPrice(inBase * rate),
            outputCny: roundPrice(outBase * rate),
            callCny: null,
            quotaDisplayText: qDisp,
          });
        }
      }
    }
  } catch {
    // non-json pricing
  }

  const reachable = !wafBlocked && (stResp.status === 200 || prResp.status === 200);
  const topupDrift =
    topupInfo.effectiveTopupPrice !== null &&
    snapTopupPrice !== null &&
    Math.abs(topupInfo.effectiveTopupPrice - snapTopupPrice) > 0.05;
  const modelCountDrift =
    liveModelCount !== null && snapModelCount > 0 && Math.abs(liveModelCount - snapModelCount) >= Math.max(5, Math.round(snapModelCount * 0.15));
  const hasDrift = reachable && (topupDrift || modelCountDrift);

  let summary = "官网实时接口可访问，核心口径与本站快照一致";
  if (wafBlocked) {
    summary = "官网当前开启了人机校验/WAF 防护（403），无法免登录拉取，请点击「站内开窗登录」直接核对官网页面。";
  } else if (!reachable) {
    summary = `官网公开接口暂不可达（status=${stResp.status ?? "超时"}, pricing=${prResp.status ?? "超时"}），充值前建议先开窗实测。`;
  } else if (hasDrift) {
    const parts: string[] = [];
    if (topupDrift) {
      parts.push(`充值折算口径变动（快照 ¥${snapTopupPrice} → 实时 ¥${topupInfo.effectiveTopupPrice}）`);
    }
    if (modelCountDrift) {
      parts.push(`公开模型数变动（快照 ${snapModelCount} → 实时 ${liveModelCount}）`);
    }
    summary = `检测到官网最新数据与快照存在差异：${parts.join("；")}，请以下方实时返回或官网为准。`;
  } else if (topupInfo.modelPlazaQuotaDisplay) {
    summary = "实时核对一致；该站模型广场已开启「配额 (×100)」显示模式，下表已换算为人民币单价。";
  }

  const result: LivePriceCheckResponse = {
    ok: true,
    domain: maskDomain(dom),
    checkedAt: new Date().toISOString(),
    cached: false,
    reachable,
    wafBlocked,
    statusHttp: stResp.status,
    pricingHttp: prResp.status,
    live: {
      ...topupInfo,
      modelCount: liveModelCount,
      samples,
    },
    snapshot: {
      fetchedAt: snapFetchedAt,
      topupPrice: snapTopupPrice,
      modelCount: snapModelCount,
    },
    hasDrift,
    summary,
  };

  if (c.env.AUTH_KV) {
    await c.env.AUTH_KV.put(cacheKey, JSON.stringify(result), { expirationTtl: 60 }).catch(() => undefined);
  }
  return c.json(result);
});
