import { Hono } from "hono";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";

export const modelRoutes = new Hono<{ Bindings: Env }>();

modelRoutes.get("/models", async (c) => {
  return cachedJson(c, 300, 3600, async () => {
    const db = c.env.DB;
    const family = (c.req.query("family") || "all").trim().toLowerCase();
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(80, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    const offset = (page - 1) * pageSize;

    const where: string[] = ["station_count > 0"];
    const params: unknown[] = [];
    if (family !== "all") {
      where.push("family = ?");
      params.push(family);
    }
    if (q) {
      where.push("(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }
    const wSql = where.join(" AND ");

    const [cnt, rows] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS cnt FROM models WHERE ${wSql}`).bind(...params).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT slug, canonical, display_name, family, is_flagship, official_in_cny, official_out_cny,
                  station_count, median_monthly_cny, cheapest_monthly_cny, cheapest_domain, recommended_domain
           FROM models WHERE ${wSql}
           ORDER BY is_flagship DESC, station_count DESC, canonical ASC
           LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all(),
    ]);

    const total = cnt?.cnt ?? 0;
    return {
      ok: true as const,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: rows.results ?? [],
    };
  });
});

modelRoutes.get("/models/:slug", async (c) => {
  const slug = decodeURIComponent(c.req.param("slug")).trim().toLowerCase();
  return cachedJson(c, 300, 3600, async () => {
    const db = c.env.DB;
    const model = await db
      .prepare(`SELECT * FROM models WHERE slug = ? OR LOWER(canonical) = ? LIMIT 1`)
      .bind(slug, slug)
      .first();
    if (!model) return { ok: false, error: "model_not_found", slug };

    const sort = c.req.query("sort") || "price";
    const onlyClean = c.req.query("onlyClean") === "1";
    const onlyVerified = c.req.query("onlyVerified") === "1";
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(100, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    const offset = (page - 1) * pageSize;

    const where = ["q.model_slug = ?", "s.status = 'active'", "s.is_flagged = 0", "q.is_anomaly = 0"];
    const params: unknown[] = [(model as { slug: string }).slug];
    if (onlyClean) where.push("q.lane = 'standard'", "s.has_caveat_groups = 0");
    if (onlyVerified) where.push("s.verif_level IN ('L2+', 'L4+')");

    const orderSql =
      sort === "score"
        ? "s.score DESC, COALESCE(q.monthly_cny, 999999) ASC"
        : "CASE WHEN q.monthly_cny < 0.5 THEN 1 ELSE 0 END ASC, COALESCE(q.monthly_cny, 999999) ASC, s.score DESC";

    const wSql = where.join(" AND ");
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
                  MIN(COALESCE(q.monthly_cny, 999999)) AS _min_mon, q.monthly_cny, q.savings_pct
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

    const total = cnt?.cnt ?? 0;
    return {
      ok: true as const,
      model,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: rows.results ?? [],
    };
  });
});

modelRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim().toLowerCase();
  if (!q) {
    return cachedJson(c, 300, 3600, async () => {
      const [models, stations] = await Promise.all([
        c.env.DB.prepare(
          `SELECT slug, canonical, display_name, family, station_count, median_monthly_cny
           FROM models WHERE is_flagship = 1 ORDER BY flagship_order ASC LIMIT 8`,
        ).all(),
        c.env.DB.prepare(
          `SELECT domain, name, grade, score, uptime_30d, traffic_rank
           FROM stations WHERE status = 'active' AND is_flagged = 0
           ORDER BY score DESC, COALESCE(traffic_rank, 99999999) ASC LIMIT 8`,
        ).all(),
      ]);
      return { ok: true as const, models: models.results ?? [], stations: stations.results ?? [] };
    });
  }

  return cachedJson(c, 120, 600, async () => {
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
         ORDER BY is_flagged ASC, score DESC LIMIT 10`,
      )
        .bind(like, like)
        .all(),
    ]);
    return { ok: true as const, models: models.results ?? [], stations: stations.results ?? [] };
  });
});
