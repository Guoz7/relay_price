import { Hono } from "hono";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";
import {
  authRequiredJson,
  cachedOrDirectJson,
  encodeSiteToken,
  isAuthenticatedUser,
  maskDomain,
  paginationLimitJson,
} from "../lib/shield.js";
import {
  isD1QuotaError,
  queryModelDetailFromSnapshot,
  queryModelsFromSnapshot,
  querySearchFromSnapshot,
} from "../lib/snapshot.js";
import {
  buildPublicShieldMeta,
  computeModelFloor,
  evaluateQuoteShield,
  getBenchmarkPricesByModel,
  getGlobalShieldedDomains,
  matchesDomainList,
  resolveShieldContext,
} from "../lib/price-shield.js";

function parseOptNum(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const modelRoutes = new Hono<{ Bindings: Env }>();

modelRoutes.get("/models", async (c) => {
  const authed = await isAuthenticatedUser(c);
  if (!authed) {
    return authRequiredJson(c, "浏览全网 17,754 款大模型价格目录需先登录账号");
  }
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (!authed && !q && page > 5) {
    return paginationLimitJson(c);
  }

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const pageSize = Math.min(80, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    const snapModels = await queryModelsFromSnapshot(c.env, c.req.query(), page, pageSize, shieldCtx);
    if (snapModels) {
      return snapModels;
    }

    const db = c.env.DB;
    const family = (c.req.query("family") || "all").trim().toLowerCase();
    const sort = (c.req.query("sort") || "popular").trim().toLowerCase();
    const maxMonthly = parseOptNum(c.req.query("maxMonthly"));
    const minStations = parseOptNum(c.req.query("minStations"));
    const offset = (page - 1) * pageSize;

    const where: string[] = ["station_count > 0"];
    const params: unknown[] = [];
    if (family !== "all") {
      where.push("family = ?");
      params.push(family);
    }
    if (q) {
      where.push("(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(slug) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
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
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };
    const benchPrices = shieldCtx.active ? await getBenchmarkPricesByModel(c.env, shieldCtx.policy) : null;
    const maskedRows = (rows.results ?? []).map((r: Record<string, unknown>) => {
      const rawCheapDom = typeof r.cheapest_domain === "string" ? r.cheapest_domain.trim().toLowerCase() : "";
      const rawRecDom = typeof r.recommended_domain === "string" ? r.recommended_domain.trim().toLowerCase() : "";
      const slugVal = typeof r.slug === "string" ? r.slug : "";
      const medVal = typeof r.median_monthly_cny === "number" ? r.median_monthly_cny : null;
      let cheapMon = typeof r.cheapest_monthly_cny === "number" ? r.cheapest_monthly_cny : null;
      let cheapDomOut: string | null = rawCheapDom ? maskDomain(rawCheapDom) : null;
      let recDomOut: string | null = rawRecDom ? maskDomain(rawRecDom) : null;

      if (shieldCtx.active) {
        const floor = computeModelFloor(shieldCtx.policy, medVal, benchPrices?.get(slugVal) ?? null);
        const cheapShielded =
          (rawCheapDom &&
            (globalShield.domains.has(rawCheapDom) || matchesDomainList(rawCheapDom, shieldCtx.policy.blacklistDomains))) ||
          (floor.effectiveFloorCny > 0 && cheapMon != null && cheapMon < floor.effectiveFloorCny);
        if (cheapShielded) {
          cheapDomOut = null;
          cheapMon = floor.effectiveFloorCny > 0 ? Math.max(floor.effectiveFloorCny, cheapMon ?? 0) : null;
        }
        if (
          rawRecDom &&
          (globalShield.domains.has(rawRecDom) || matchesDomainList(rawRecDom, shieldCtx.policy.blacklistDomains))
        ) {
          recDomOut = null;
        }
      }

      return {
        ...r,
        cheapest_monthly_cny: cheapMon,
        cheapest_domain: cheapDomOut,
        recommended_domain: recDomOut,
      };
    });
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
  if (!authed) {
    return authRequiredJson(c, "查看单模型全网比价明细需先登录账号");
  }
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const rawPageSize = Number(c.req.query("pageSize") || 40) || 40;
  if (!authed && page > 5) {
    return paginationLimitJson(c);
  }
  const pageSize = Math.min(authed ? 100 : 40, Math.max(15, rawPageSize));
  const allowEdgeCache = !authed && page <= 5 && rawPageSize <= 40;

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
    const benchPrices = shieldCtx.active ? await getBenchmarkPricesByModel(c.env, shieldCtx.policy) : null;
    const floor = shieldCtx.active
      ? computeModelFloor(shieldCtx.policy, modelMedian, benchPrices?.get(modelSlugStr) ?? null)
      : null;
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    let total = 0;
    let shieldedCount = 0;
    let pageSlice: Array<Record<string, unknown>> = [];

    if (shieldCtx.active) {
      const allRes = await db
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
           LIMIT 2000`,
        )
        .bind(...params)
        .all();

      const kept: Array<Record<string, unknown>> = [];
      for (const r of (allRes.results ?? []) as Array<Record<string, unknown>>) {
        const realDom = String(r.domain || "").trim().toLowerCase();
        const mon = typeof r.monthly_cny === "number" ? r.monthly_cny : null;
        const isFreeRow = r.lane === "welfare" || (mon != null && mon <= 0);
        const isGloballyShielded =
          globalShield.domains.has(realDom) || matchesDomainList(realDom, shieldCtx.policy.blacklistDomains);
        const quoteVerdict = floor
          ? evaluateQuoteShield(shieldCtx.policy, realDom, mon, isFreeRow, floor)
          : { shielded: false };
        if (isGloballyShielded || quoteVerdict.shielded) {
          shieldedCount++;
          continue;
        }
        kept.push(r);
      }
      total = kept.length;
      pageSlice = kept.slice(offset, offset + pageSize);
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
      total = cnt?.cnt ?? 0;
      pageSlice = (rows.results ?? []) as Array<Record<string, unknown>>;
    }

    const maskedRows = await Promise.all(
      pageSlice.map(async (r: Record<string, unknown>) => {
        const realDom = String(r.domain || "");
        return {
          ...r,
          domain: maskDomain(realDom),
          siteToken: await encodeSiteToken(realDom, c.env),
        };
      }),
    );

    const safeModel: Record<string, unknown> = { ...modelObj };
    if (shieldCtx.active) {
      const rawCheap = typeof safeModel.cheapest_domain === "string" ? safeModel.cheapest_domain.trim().toLowerCase() : "";
      const rawCheapMon = typeof safeModel.cheapest_monthly_cny === "number" ? safeModel.cheapest_monthly_cny : null;
      if (
        (rawCheap && (globalShield.domains.has(rawCheap) || matchesDomainList(rawCheap, shieldCtx.policy.blacklistDomains))) ||
        (floor && floor.effectiveFloorCny > 0 && rawCheapMon != null && rawCheapMon < floor.effectiveFloorCny)
      ) {
        safeModel.cheapest_domain = null;
        safeModel.cheapest_monthly_cny = floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null;
      } else if (rawCheap) {
        safeModel.cheapest_domain = maskDomain(rawCheap);
      }
      if (typeof safeModel.recommended_domain === "string" && safeModel.recommended_domain) {
        const recLow = safeModel.recommended_domain.trim().toLowerCase();
        safeModel.recommended_domain =
          globalShield.domains.has(recLow) || matchesDomainList(recLow, shieldCtx.policy.blacklistDomains)
            ? null
            : maskDomain(recLow);
      }
    }

    return {
      ok: true as const,
      model: safeModel,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: maskedRows,
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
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
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "使用全站模型与站点快速搜索需先登录账号");
  }
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const maskStations = async (items: Array<Record<string, unknown>>, blocked?: Set<string>) =>
    Promise.all(
      items
        .filter((s) => {
          const dom = String(s.domain || "").trim().toLowerCase();
          if (!dom) return false;
          if (blocked && blocked.has(dom)) return false;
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

  const shieldCtx = await resolveShieldContext(c);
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
            shieldCtx.active ? globalShield.domains : undefined,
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
    const [models, stations] = await Promise.all([
      c.env.DB.prepare(
        `SELECT slug, canonical, display_name, family, station_count, median_monthly_cny
         FROM models
         WHERE LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ?
         ORDER BY is_flagship DESC, station_count DESC LIMIT 10`,
      )
        .bind(like, like)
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
    return {
      ok: true as const,
      models: models.results ?? [],
      stations: (
        await maskStations(
          (stations.results ?? []) as Array<Record<string, unknown>>,
          shieldCtx.active ? globalShield.domains : undefined,
        )
      ).slice(0, 10),
    };
  });
});
