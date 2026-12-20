import { Hono } from "hono";
import type { Env } from "../env.js";
import {
  ANON_MAX_BROWSE_PAGE,
  authRequiredJson,
  cachedOrDirectJson,
  encodeSiteToken,
  isAuthenticatedUser,
  maskDomain,
} from "../lib/shield.js";
import {
  classifyModelModality,
  classifyUncensoredTag,
  guardUncensoredMonthlyPrice,
  isD1QuotaError,
  isExplicitUncensoredModel,
  isUncensoredParam,
  normalizeModalityParam,
  queryModelDetailFromSnapshot,
  queryModelsFromSnapshot,
  querySearchFromSnapshot,
  resolveStationGovernanceMeta,
  type ModalityCounts,
} from "../lib/snapshot.js";
import { loadPartnerRegistry } from "../lib/partners.js";
import { buildSqlModelSearchPredicate, scoreModelMatch } from "../lib/model-search.js";
import {
  buildPublicShieldMeta,
  computeModelFloor,
  evaluateQuoteShield,
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  isDomainInWatchSet,
  type GlobalShieldSets,
  resolveShieldContext,
} from "../lib/price-shield.js";
import {
  buildStationDossier,
  countChannelTags,
  findGroupDescInSummary,
  hasAnyChannelFilter,
  loadEvidenceModel,
  loadEvidenceStations,
  matchesChannelFilters,
  parseChannelFilters,
  resolveRowChannelTags,
  sanitizeDossierForPublic,
} from "../lib/curation.js";

function parseOptNum(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const modelRoutes = new Hono<{ Bindings: Env }>();

modelRoutes.get("/models", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const pageSize = Math.min(authed ? 80 : 40, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    const query = c.req.query();
    const requestedSort = (query.sort || "popular").trim().toLowerCase();
    const snapModels = await queryModelsFromSnapshot(c.env, { ...query, sort: requestedSort }, page, pageSize, shieldCtx);
    if (snapModels) {
      return snapModels;
    }

    const db = c.env.DB;
    const family = (c.req.query("family") || "all").trim().toLowerCase();
    // Heat scores exist only in the snapshot; D1 keeps the established popular order.
    const sort = requestedSort === "heat" ? "popular" : requestedSort;
    const maxMonthly = parseOptNum(c.req.query("maxMonthly"));
    const minStations = parseOptNum(c.req.query("minStations"));
    const uncensored = isUncensoredParam(c.req.query("uncensored"));
    const modalityFilter = normalizeModalityParam(c.req.query("modality"));
    const offset = (page - 1) * pageSize;

    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    const formatD1ModelRow = (r: Record<string, unknown>, forceUncensoredFields: boolean) => {
      const rawCheapDom = typeof r.cheapest_domain === "string" ? r.cheapest_domain.trim().toLowerCase() : "";
      const rawRecDom = typeof r.recommended_domain === "string" ? r.recommended_domain.trim().toLowerCase() : "";
      const rawMed = typeof r.median_monthly_cny === "number" ? r.median_monthly_cny : null;
      const rawCheapMon = typeof r.cheapest_monthly_cny === "number" ? r.cheapest_monthly_cny : null;
      const medOut = guardUncensoredMonthlyPrice(rawMed, uncensored);
      let cheapMon = guardUncensoredMonthlyPrice(rawCheapMon, uncensored);
      let cheapDomOut: string | null = rawCheapDom ? maskDomain(rawCheapDom) : null;
      let recDomOut: string | null = rawRecDom ? maskDomain(rawRecDom) : null;

      if (shieldCtx.active) {
        // Only an explicit safety/fraud blacklist hides a station; low-price stations stay visible.
        if (rawCheapDom && isDomainInShieldSet(rawCheapDom, shieldCtx.policy, globalShield)) {
          cheapDomOut = null;
          cheapMon = null;
        }
        if (rawRecDom && isDomainInShieldSet(rawRecDom, shieldCtx.policy, globalShield)) {
          recDomOut = null;
        }
      }

      const labelLike = {
        slug: typeof r.slug === "string" ? r.slug : "",
        canonical: typeof r.canonical === "string" ? r.canonical : "",
        display_name: typeof r.display_name === "string" ? r.display_name : "",
      };
      const isHit = forceUncensoredFields || isExplicitUncensoredModel(labelLike);
      return {
        ...r,
        median_monthly_cny: medOut,
        cheapest_monthly_cny: cheapMon,
        cheapest_domain: cheapDomOut,
        recommended_domain: recDomOut,
        ...(isHit
          ? {
              modality: classifyModelModality(labelLike),
              uncensoredTag: classifyUncensoredTag(labelLike),
            }
          : {}),
      };
    };

    if (uncensored || modalityFilter !== "all") {
      const scanWhere: string[] = ["station_count > 0"];
      const scanParams: unknown[] = [];
      if (q) {
        const pred = buildSqlModelSearchPredicate(q);
        if (pred) {
          scanWhere.push(pred.clause);
          scanParams.push(...pred.params);
        } else {
          scanWhere.push("(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(slug) LIKE ?)");
          scanParams.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
      }
      if (minStations !== null) {
        scanWhere.push("station_count >= ?");
        scanParams.push(Math.floor(minStations));
      }
      const scanRes = await db
        .prepare(
          `SELECT slug, canonical, display_name, family, is_flagship, official_in_cny, official_out_cny, official_cache_cny,
                  station_count, median_monthly_cny, cheapest_monthly_cny, cheapest_domain, recommended_domain
           FROM models WHERE ${scanWhere.join(" AND ")}`,
        )
        .bind(...scanParams)
        .all<Record<string, unknown>>();

      const allRows = (scanRes.results ?? []) as Array<Record<string, unknown>>;
      const baseMatched = allRows.filter((r) => {
        const labelLike = {
          slug: typeof r.slug === "string" ? r.slug : "",
          canonical: typeof r.canonical === "string" ? r.canonical : "",
          display_name: typeof r.display_name === "string" ? r.display_name : "",
        };
        if (uncensored && !isExplicitUncensoredModel(labelLike)) return false;
        if (maxMonthly !== null) {
          const med = guardUncensoredMonthlyPrice(
            typeof r.median_monthly_cny === "number" ? r.median_monthly_cny : null,
            uncensored,
          );
          const chp = guardUncensoredMonthlyPrice(
            typeof r.cheapest_monthly_cny === "number" ? r.cheapest_monthly_cny : null,
            uncensored,
          );
          const ref = med ?? chp;
          if (ref == null || ref > maxMonthly) return false;
        }
        return true;
      });

      let modalityCounts: ModalityCounts | undefined;
      if (uncensored) {
        modalityCounts = { all: 0, text: 0, image: 0, video: 0 };
        for (const r of baseMatched) {
          const mod = classifyModelModality({
            slug: typeof r.slug === "string" ? r.slug : "",
            canonical: typeof r.canonical === "string" ? r.canonical : "",
            display_name: typeof r.display_name === "string" ? r.display_name : "",
          });
          modalityCounts.all++;
          modalityCounts[mod]++;
        }
      }

      const modalityMatched =
        modalityFilter === "all"
          ? baseMatched
          : baseMatched.filter(
              (r) =>
                classifyModelModality({
                  slug: typeof r.slug === "string" ? r.slug : "",
                  canonical: typeof r.canonical === "string" ? r.canonical : "",
                  display_name: typeof r.display_name === "string" ? r.display_name : "",
                }) === modalityFilter,
            );

      const filtered =
        family === "all"
          ? modalityMatched
          : modalityMatched.filter((r) => String(r.family || "other").toLowerCase() === family);

      const cmpNum = (a: number | null, b: number | null, dir: "ASC" | "DESC") => {
        if (a == null && b == null) return 0;
        if (a == null) return 1;
        if (b == null) return -1;
        return dir === "ASC" ? a - b : b - a;
      };
      filtered.sort((a, b) => {
        const aCnt = Number(a.station_count || 0);
        const bCnt = Number(b.station_count || 0);
        const aCan = String(a.canonical || "");
        const bCan = String(b.canonical || "");
        const tie = () => bCnt - aCnt || aCan.localeCompare(bCan);
        const aChp = guardUncensoredMonthlyPrice(typeof a.cheapest_monthly_cny === "number" ? a.cheapest_monthly_cny : null, uncensored);
        const bChp = guardUncensoredMonthlyPrice(typeof b.cheapest_monthly_cny === "number" ? b.cheapest_monthly_cny : null, uncensored);
        const aMed = guardUncensoredMonthlyPrice(typeof a.median_monthly_cny === "number" ? a.median_monthly_cny : null, uncensored);
        const bMed = guardUncensoredMonthlyPrice(typeof b.median_monthly_cny === "number" ? b.median_monthly_cny : null, uncensored);
        if (sort === "cheapest") return cmpNum(aChp, bChp, "ASC") || tie();
        if (sort === "median_asc") return cmpNum(aMed, bMed, "ASC") || tie();
        if (sort === "median_desc") return cmpNum(aMed, bMed, "DESC") || tie();
        if (sort === "official_asc") {
          return (
            cmpNum(
              typeof a.official_in_cny === "number" ? a.official_in_cny : null,
              typeof b.official_in_cny === "number" ? b.official_in_cny : null,
              "ASC",
            ) || tie()
          );
        }
        return Number(b.is_flagship || 0) - Number(a.is_flagship || 0) || tie();
      });

      const famMap = new Map<string, number>();
      for (const r of modalityMatched) {
        const f = String(r.family || "other").toLowerCase();
        famMap.set(f, (famMap.get(f) ?? 0) + 1);
      }
      const families = [
        { id: "all", count: modalityMatched.length },
        ...Array.from(famMap.entries())
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([id, count]) => ({ id, count })),
      ];

      const total = filtered.length;
      const maskedRows = filtered.slice(offset, offset + pageSize).map((r) => formatD1ModelRow(r, uncensored));
      return {
        ok: true as const,
        families,
        ...(modalityCounts ? { modalityCounts } : {}),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        rows: maskedRows,
      };
    }

    const where: string[] = ["station_count > 0"];
    const params: unknown[] = [];
    if (family !== "all") {
      where.push("family = ?");
      params.push(family);
    }
    if (q) {
      const pred = buildSqlModelSearchPredicate(q);
      if (pred) {
        where.push(pred.clause);
        params.push(...pred.params);
      } else {
        where.push("(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(slug) LIKE ?)");
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
    }
    if (maxMonthly !== null) {
      where.push("COALESCE(median_monthly_cny, cheapest_monthly_cny) IS NOT NULL AND COALESCE(median_monthly_cny, cheapest_monthly_cny) <= ?");
      params.push(maxMonthly);
    }
    if (minStations !== null) {
      where.push("station_count >= ?");
      params.push(Math.floor(minStations));
    }
    const wSql = where.join(" AND ");

    let orderSql = "is_flagship DESC, station_count DESC, canonical ASC";
    if (sort === "cheapest") {
      orderSql = "CASE WHEN cheapest_monthly_cny IS NULL THEN 1 ELSE 0 END ASC, cheapest_monthly_cny ASC, station_count DESC, canonical ASC";
    } else if (sort === "median_asc") {
      orderSql = "CASE WHEN median_monthly_cny IS NULL THEN 1 ELSE 0 END ASC, median_monthly_cny ASC, station_count DESC, canonical ASC";
    } else if (sort === "median_desc") {
      orderSql = "CASE WHEN median_monthly_cny IS NULL THEN 1 ELSE 0 END ASC, median_monthly_cny DESC, station_count DESC, canonical ASC";
    } else if (sort === "official_asc") {
      orderSql = "CASE WHEN official_in_cny IS NULL THEN 1 ELSE 0 END ASC, official_in_cny ASC, station_count DESC, canonical ASC";
    }

    const [cnt, rows, famRes] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS cnt FROM models WHERE ${wSql}`).bind(...params).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT slug, canonical, display_name, family, is_flagship, official_in_cny, official_out_cny, official_cache_cny,
                  station_count, median_monthly_cny, cheapest_monthly_cny, cheapest_domain, recommended_domain
           FROM models WHERE ${wSql}
           ORDER BY ${orderSql}
           LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all(),
      db
        .prepare(`SELECT family, COUNT(*) AS cnt FROM models WHERE station_count > 0 GROUP BY family ORDER BY cnt DESC`)
        .all<{ family: string; cnt: number }>(),
    ]);

    const famRows = famRes.results ?? [];
    const totalAllModels = famRows.reduce((acc, r) => acc + r.cnt, 0);
    const families = [
      { id: "all", count: totalAllModels },
      ...famRows.map((r) => ({ id: r.family, count: r.cnt })),
    ];

    const total = cnt?.cnt ?? 0;
    const maskedRows = (rows.results ?? []).map((r: Record<string, unknown>) => formatD1ModelRow(r, false));
    return {
      ok: true as const,
      families,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: maskedRows,
    };
  });
});

modelRoutes.get("/models/:slug", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const rawPageSize = Number(c.req.query("pageSize") || 40) || 40;
  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }
  const pageSize = Math.min(authed ? 100 : 40, Math.max(15, rawPageSize));

  const slug = decodeURIComponent(c.req.param("slug")).trim().toLowerCase();
  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const snapFlagship = await queryModelDetailFromSnapshot(c.env, slug, c.req.query(), page, pageSize, false, shieldCtx);
    if (snapFlagship) {
      return snapFlagship;
    }

    try {
      const db = c.env.DB;
      const model = await db
        .prepare(`SELECT * FROM models WHERE slug = ? OR LOWER(canonical) = ? LIMIT 1`)
        .bind(slug, slug)
        .first();
      if (!model) return { ok: false, error: "model_not_found", slug };

    const sort = (c.req.query("sort") || "price").trim().toLowerCase();
    const rawDir = (c.req.query("dir") || "").trim().toLowerCase();
    const dir: "ASC" | "DESC" = rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : sort === "score" ? "DESC" : "ASC";
    const rawLane = (c.req.query("lane") || "all").trim().toLowerCase();
    const lane = rawLane === "standard" || rawLane === "caveat" || rawLane === "welfare" ? rawLane : "all";
    const rawKind = (c.req.query("kind") || "all").trim().toLowerCase();
    const kind = rawKind === "token" || rawKind === "call" ? rawKind : "all";
    const maxInput = parseOptNum(c.req.query("maxInput"));
    const maxOutput = parseOptNum(c.req.query("maxOutput"));
    const maxMonthly = parseOptNum(c.req.query("maxMonthly"));
    const onlyClean = c.req.query("onlyClean") === "1";
    const onlyVerified = c.req.query("onlyVerified") === "1";
    const channelFilters = parseChannelFilters(c.req.query());
    const offset = (page - 1) * pageSize;

    const where = ["q.model_slug = ?", "s.status = 'active'", "s.is_flagged = 0", "q.is_anomaly = 0"];
    const params: unknown[] = [(model as { slug: string }).slug];

    if (onlyClean) {
      where.push("q.lane = 'standard'", "s.has_caveat_groups = 0");
    } else if (lane !== "all") {
      where.push("q.lane = ?");
      params.push(lane);
    }

    if (kind === "token") {
      where.push("q.kind = 'token'", "q.monthly_cny IS NOT NULL");
    } else if (kind === "call") {
      where.push("q.kind = 'call'", "q.call_cny IS NOT NULL");
    } else {
      where.push("((q.kind = 'token' AND q.monthly_cny IS NOT NULL) OR (q.kind = 'call' AND q.call_cny IS NOT NULL))");
    }

    if (maxInput !== null) {
      where.push("q.input_cny IS NOT NULL AND q.input_cny <= ?");
      params.push(maxInput);
    }
    if (maxOutput !== null) {
      where.push("q.output_cny IS NOT NULL AND q.output_cny <= ?");
      params.push(maxOutput);
    }
    if (maxMonthly !== null) {
      where.push("q.monthly_cny IS NOT NULL AND q.monthly_cny <= ?");
      params.push(maxMonthly);
    }
    if (onlyVerified) where.push("s.verif_level IN ('L2+', 'L4+')");

    const pickExpr =
      sort === "input"
        ? "COALESCE(q.input_cny, 999999999)"
        : sort === "output"
          ? "COALESCE(q.output_cny, 999999999)"
          : sort === "cache"
            ? "COALESCE(q.cache_cny, 999999999)"
            : "COALESCE(q.monthly_cny, q.call_cny, q.input_cny, 999999999)";

    let orderSql =
      `CASE WHEN COALESCE(q.monthly_cny, q.call_cny) IS NULL THEN 1 ELSE 0 END ASC, ` +
      `CASE WHEN q.monthly_cny IS NOT NULL THEN 0 ELSE 1 END ASC, ` +
      `COALESCE(q.monthly_cny, q.call_cny) ${dir}, s.score DESC, s.domain ASC`;

    if (sort === "score") {
      orderSql = `s.score ${dir}, CASE WHEN q.monthly_cny IS NULL THEN 1 ELSE 0 END ASC, q.monthly_cny ASC, s.domain ASC`;
    } else if (sort === "speed") {
      orderSql = `CASE WHEN COALESCE(s.verif_ttft_ms, s.median_ms) IS NULL THEN 1 ELSE 0 END ASC, COALESCE(s.verif_ttft_ms, s.median_ms) ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "input") {
      orderSql = `CASE WHEN q.input_cny IS NULL THEN 1 ELSE 0 END ASC, q.input_cny ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "output") {
      orderSql = `CASE WHEN q.output_cny IS NULL THEN 1 ELSE 0 END ASC, q.output_cny ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "cache") {
      orderSql = `CASE WHEN q.cache_cny IS NULL THEN 1 ELSE 0 END ASC, q.cache_cny ${dir}, s.score DESC, s.domain ASC`;
    }

    const wSql = where.join(" AND ");
    const modelObj = model as Record<string, unknown>;
    const modelMedian = typeof modelObj.median_monthly_cny === "number" ? modelObj.median_monthly_cny : null;
    const modelSlugStr = typeof modelObj.slug === "string" ? modelObj.slug : slug;
    const modelCanonicalStr = typeof modelObj.canonical === "string" ? modelObj.canonical : modelSlugStr;
    const [evidenceStations, evidenceModel, mdPartnerMap] = await Promise.all([
      loadEvidenceStations(c.env),
      loadEvidenceModel(c.env, modelSlugStr),
      loadPartnerRegistry(c.env),
    ]);
    let globalShield: GlobalShieldSets = {
      domains: new Set<string>(),
      reasons: new Map<string, string>(),
      watch: new Set<string>(),
    };
    if (shieldCtx.active) {
      globalShield = await getGlobalShieldedDomains(c.env, shieldCtx.policy);
    }
    const floor = shieldCtx.active ? computeModelFloor(shieldCtx.policy, modelMedian) : null;

    let total = 0;
    let shieldedCount = 0;
    const watchDomains = new Set<string>();
    const needFullScan = shieldCtx.active || hasAnyChannelFilter(channelFilters);
    let rawRows: Array<Record<string, unknown>> = [];
    let sqlTotalCnt = 0;

    if (needFullScan) {
      const allRes = await db
        .prepare(
          `SELECT s.domain, s.name, s.grade, s.score, s.uptime_30d, s.median_ms, s.hb_strip,
                  s.verif_level, s.traffic_rank, s.domain_age_days, s.has_caveat_groups,
                  q.group_name, q.lane, q.kind, q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                  MIN(${pickExpr}) AS _min_mon, q.monthly_cny, q.savings_pct, q.is_free
           FROM quotes q
           JOIN stations s ON s.domain = q.station_domain
           WHERE ${wSql}
           GROUP BY q.station_domain
           ORDER BY ${orderSql}
           LIMIT 2000`,
        )
        .bind(...params)
        .all();

      const kept: Array<Record<string, unknown>> = [];
      for (const r of (allRes.results ?? []) as Array<Record<string, unknown>>) {
        if (shieldCtx.active) {
          const realDom = String(r.domain || "").trim().toLowerCase();
          const mon = typeof r.monthly_cny === "number" ? r.monthly_cny : null;
          const callCny = typeof r.call_cny === "number" ? r.call_cny : null;
          const isFreeRow =
            r.is_free === 1 ||
            r.lane === "welfare" ||
            (mon != null && mon <= 0 && (callCny == null || callCny <= 0));
          const isGloballyShielded = isDomainInShieldSet(realDom, shieldCtx.policy, globalShield);
          const quoteVerdict = floor
            ? evaluateQuoteShield(shieldCtx.policy, realDom, mon, isFreeRow, floor, callCny)
            : { shielded: false };
          if (isGloballyShielded || quoteVerdict.shielded) {
            shieldedCount++;
            continue;
          }
          if (
            ("watch" in quoteVerdict && quoteVerdict.watch) ||
            isDomainInWatchSet(realDom, shieldCtx.policy, globalShield)
          ) {
            watchDomains.add(realDom);
          }
        }
        kept.push(r);
      }
      rawRows = kept;
    } else {
      const [cnt, rows] = await Promise.all([
        db
          .prepare(`SELECT COUNT(DISTINCT q.station_domain) AS cnt FROM quotes q JOIN stations s ON s.domain = q.station_domain WHERE ${wSql}`)
          .bind(...params)
          .first<{ cnt: number }>(),
        db
          .prepare(
            `SELECT s.domain, s.name, s.grade, s.score, s.uptime_30d, s.median_ms, s.hb_strip,
                    s.verif_level, s.traffic_rank, s.domain_age_days, s.has_caveat_groups,
                    q.group_name, q.lane, q.kind, q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                    MIN(${pickExpr}) AS _min_mon, q.monthly_cny, q.savings_pct
             FROM quotes q
             JOIN stations s ON s.domain = q.station_domain
             WHERE ${wSql}
             GROUP BY q.station_domain
             ORDER BY ${orderSql}
             LIMIT ? OFFSET ?`,
          )
          .bind(...params, pageSize, offset)
          .all(),
      ]);
      sqlTotalCnt = cnt?.cnt ?? 0;
      rawRows = (rows.results ?? []) as Array<Record<string, unknown>>;
    }

    const enrichedRows = rawRows.map((r) => {
      const realDom = String(r.domain || "");
      const dLow = realDom.trim().toLowerCase();
      const evSt = evidenceStations.byDomain.get(dLow) ?? null;
      const evMod = evidenceModel.get(dLow);
      const groupName = typeof r.group_name === "string" ? r.group_name : "";
      const rowGroupDesc = findGroupDescInSummary(evSt?.groupSummary, groupName);
      const channelTags = resolveRowChannelTags({
        modelChannelMask: evMod?.[3] ?? 0,
        rowGroup: groupName,
        rowGroupDesc,
        rawModelName: evMod?.[0] ?? modelCanonicalStr,
        stationChannelMask: evSt?.channelMask ?? 0,
      });
      const modelGroups = evMod?.[4] ?? [];
      const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), realDom);
      return { r, channelTags, modelGroups, dossier };
    });

    const channelTagCounts = countChannelTags(enrichedRows.map((x) => x.channelTags));
    const filteredEnriched = hasAnyChannelFilter(channelFilters)
      ? enrichedRows.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, channelFilters))
      : enrichedRows;

    const finalSlice = needFullScan ? filteredEnriched.slice(offset, offset + pageSize) : filteredEnriched;
    total = needFullScan ? filteredEnriched.length : sqlTotalCnt;

    const maskedRows = await Promise.all(
      finalSlice.map(async ({ r, channelTags, modelGroups, dossier }) => {
        const realDom = String(r.domain || "");
        // Display-only identity (row tint / badge). Resolved AFTER SQL ORDER BY + pagination, zero ranking boost.
        const mdGov = resolveStationGovernanceMeta(realDom, mdPartnerMap);
        return {
          ...r,
          domain: maskDomain(realDom),
          siteToken: await encodeSiteToken(realDom, c.env),
          isSelfOperated: mdGov.isSelfOperated,
          isAffiliatePartner: mdGov.isAffiliatePartner,
          partnerTier: mdGov.partnerTier,
          channelTags,
          modelGroups,
          dossier,
        };
      }),
    );

    const safeModel: Record<string, unknown> = { ...modelObj };
    const rawCheap = typeof safeModel.cheapest_domain === "string" ? safeModel.cheapest_domain.trim().toLowerCase() : "";
    const rawCheapMon = typeof safeModel.cheapest_monthly_cny === "number" ? safeModel.cheapest_monthly_cny : null;
    if (shieldCtx.active) {
      if (rawCheap && isDomainInShieldSet(rawCheap, shieldCtx.policy, globalShield)) {
        safeModel.cheapest_domain = null;
        safeModel.cheapest_monthly_cny = null;
      } else if (rawCheap) {
        safeModel.cheapest_domain = maskDomain(rawCheap);
      }
      if (typeof safeModel.recommended_domain === "string" && safeModel.recommended_domain) {
        const recLow = safeModel.recommended_domain.trim().toLowerCase();
        safeModel.recommended_domain = isDomainInShieldSet(recLow, shieldCtx.policy, globalShield)
          ? null
          : maskDomain(recLow);
      }
    } else {
      if (rawCheap) safeModel.cheapest_domain = maskDomain(rawCheap);
      if (typeof safeModel.recommended_domain === "string" && safeModel.recommended_domain) {
        safeModel.recommended_domain = maskDomain(safeModel.recommended_domain.trim().toLowerCase());
      }
    }

    return {
      ok: true as const,
      model: safeModel,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: maskedRows,
      channelTagCounts,
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        lowPriceWatchCount: watchDomains.size,
        floorBasis: floor?.basis ?? "none",
        effectiveFloorCny: floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null,
      }),
    };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const metaFallback = await queryModelDetailFromSnapshot(c.env, slug, c.req.query(), page, pageSize, true, shieldCtx);
        if (metaFallback) return metaFallback;
      }
      throw err;
    }
  });
});

modelRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const shieldCtx = await resolveShieldContext(c);
  const maskStations = async (
    items: Array<Record<string, unknown>>,
    globalShield?: { domains: Set<string> },
  ) =>
    Promise.all(
      items
        .filter((s) => {
          const dom = String(s.domain || "").trim().toLowerCase();
          if (!dom) return false;
          if (globalShield && isDomainInShieldSet(dom, shieldCtx.policy, globalShield)) return false;
          return true;
        })
        .map(async (s) => {
          const realDom = String(s.domain || "");
          return {
            ...s,
            domain: maskDomain(realDom),
            siteToken: await encodeSiteToken(realDom, c.env),
          };
        }),
    );

  if (!q) {
    return cachedOrDirectJson(c, false, 300, 3600, async () => {
      const snapRes = await querySearchFromSnapshot(c.env, "", shieldCtx);
      if (snapRes) return snapRes;
      const globalShield = shieldCtx.active
        ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
        : { domains: new Set<string>(), reasons: new Map<string, string>() };
      const [models, stations] = await Promise.all([
        c.env.DB.prepare(
          `SELECT slug, canonical, display_name, family, station_count, median_monthly_cny
           FROM models WHERE is_flagship = 1 ORDER BY flagship_order ASC LIMIT 8`,
        ).all(),
        c.env.DB.prepare(
          `SELECT domain, name, grade, score, uptime_30d, traffic_rank
           FROM stations WHERE status = 'active' AND is_flagged = 0
           ORDER BY score DESC, COALESCE(traffic_rank, 99999999) ASC LIMIT 30`,
        ).all(),
      ]);
      return {
        ok: true as const,
        models: models.results ?? [],
        stations: (
          await maskStations(
            (stations.results ?? []) as Array<Record<string, unknown>>,
            shieldCtx.active ? globalShield : undefined,
          )
        ).slice(0, 8),
      };
    });
  }

  return cachedOrDirectJson(c, false, 120, 600, async () => {
    const snapRes = await querySearchFromSnapshot(c.env, q, shieldCtx);
    if (snapRes) return snapRes;
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };
    const like = `%${q}%`;
    const pred = buildSqlModelSearchPredicate(q);
    const modelWhere = pred ? pred.clause : "(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ?)";
    const modelBind = pred ? pred.params : [like, like];
    const [models, stations] = await Promise.all([
      c.env.DB.prepare(
        `SELECT slug, canonical, display_name, family, is_flagship, station_count, median_monthly_cny
         FROM models
         WHERE ${modelWhere}
         ORDER BY is_flagship DESC, station_count DESC LIMIT 30`,
      )
        .bind(...modelBind)
        .all(),
      c.env.DB.prepare(
        `SELECT domain, name, grade, score, uptime_30d, traffic_rank
         FROM stations
         WHERE status = 'active' AND (LOWER(domain) LIKE ? OR LOWER(name) LIKE ?)
         ORDER BY is_flagged ASC, score DESC LIMIT 30`,
      )
        .bind(like, like)
        .all(),
    ]);
    const sortedModels = ((models.results ?? []) as Array<{
      slug: string;
      canonical: string;
      display_name: string;
      family: string;
      is_flagship?: number;
      station_count: number;
      median_monthly_cny: number | null;
    }>)
      .map((m) => ({
        row: m,
        ms: scoreModelMatch(
          {
            slug: m.slug,
            canonical: m.canonical,
            displayName: m.display_name,
            isFlagship: m.is_flagship ?? 0,
            stationCount: m.station_count,
          },
          q,
        ),
      }))
      .sort((a, b) => b.ms - a.ms || b.row.station_count - a.row.station_count)
      .slice(0, 10)
      .map((x) => ({
        slug: x.row.slug,
        canonical: x.row.canonical,
        display_name: x.row.display_name,
        family: x.row.family,
        station_count: x.row.station_count,
        median_monthly_cny: x.row.median_monthly_cny,
      }));
    return {
      ok: true as const,
      models: sortedModels,
      stations: (
        await maskStations(
          (stations.results ?? []) as Array<Record<string, unknown>>,
          shieldCtx.active ? globalShield : undefined,
        )
      ).slice(0, 10),
    };
  });
});
