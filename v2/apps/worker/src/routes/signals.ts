import { Hono } from "hono";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";

export const signalRoutes = new Hono<{ Bindings: Env }>();

signalRoutes.get("/changes", async (c) => {
  return cachedJson(c, 180, 1800, async () => {
    const db = c.env.DB;
    const type = (c.req.query("type") || "all").trim();
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(80, Math.max(15, Number(c.req.query("pageSize") || 30) || 30));
    const offset = (page - 1) * pageSize;

    const where: string[] = ["1=1"];
    const params: unknown[] = [];
    if (type === "up" || type === "down" || type === "new") {
      where.push("change_type = ?");
      params.push(type);
    }
    if (q) {
      where.push("(LOWER(station_domain) LIKE ? OR LOWER(station_name) LIKE ? OR LOWER(model_name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const wSql = where.join(" AND ");

    const [cnt, rows, stats] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS cnt FROM price_changes WHERE ${wSql}`).bind(...params).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT id, station_domain, station_name, model_slug, model_name, change_type,
                  old_in_cny, new_in_cny, pct_delta, occurred_at
           FROM price_changes WHERE ${wSql}
           ORDER BY occurred_at DESC LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all(),
      db
        .prepare(
          `SELECT
             SUM(CASE WHEN change_type = 'down' THEN 1 ELSE 0 END) AS down_cnt,
             SUM(CASE WHEN change_type = 'up' THEN 1 ELSE 0 END) AS up_cnt,
             SUM(CASE WHEN change_type = 'new' THEN 1 ELSE 0 END) AS new_cnt
           FROM price_changes`,
        )
        .first<{ down_cnt: number; up_cnt: number; new_cnt: number }>(),
    ]);

    const total = cnt?.cnt ?? 0;
    return {
      ok: true as const,
      counts: { down: stats?.down_cnt ?? 0, up: stats?.up_cnt ?? 0, new: stats?.new_cnt ?? 0 },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: rows.results ?? [],
    };
  });
});

signalRoutes.get("/trust", async (c) => {
  return cachedJson(c, 300, 3600, async () => {
    const db = c.env.DB;
    const tab = (c.req.query("tab") || "verified").trim();
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(60, Math.max(15, Number(c.req.query("pageSize") || 25) || 25));
    const offset = (page - 1) * pageSize;

    const counts = await db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND verif_level IN ('L2+','L4+') THEN 1 ELSE 0 END) AS verified_cnt,
           SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_cnt,
           SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND has_free = 1 THEN 1 ELSE 0 END) AS free_cnt
         FROM stations`,
      )
      .first<{ verified_cnt: number; flagged_cnt: number; free_cnt: number }>();

    let where = "status = 'active' AND is_flagged = 0 AND verif_level IN ('L2+','L4+')";
    let order = "score DESC, COALESCE(traffic_rank, 99999999) ASC";
    if (tab === "flagged") {
      where = "is_flagged = 1";
      order = "CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, updated_at DESC";
    } else if (tab === "free") {
      where = "status = 'active' AND is_flagged = 0 AND has_free = 1";
      order = "score DESC, COALESCE(traffic_rank, 99999999) ASC";
    }

    const [cnt, rows] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS cnt FROM stations WHERE ${where}`).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT domain, name, grade, score, status, is_flagged, flag_reason, uptime_30d, median_ms,
                  hb_strip, traffic_rank, domain_age_days, off_pct, verif_level, verif_tps, verif_ttft_ms,
                  verif_cache_rate, has_free, has_web_chat, model_count, group_count
           FROM stations WHERE ${where}
           ORDER BY ${order}
           LIMIT ? OFFSET ?`,
        )
        .bind(pageSize, offset)
        .all(),
    ]);

    const total = cnt?.cnt ?? 0;
    return {
      ok: true as const,
      tab,
      counts: {
        verified: counts?.verified_cnt ?? 0,
        flagged: counts?.flagged_cnt ?? 0,
        free: counts?.free_cnt ?? 0,
      },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: rows.results ?? [],
    };
  });
});

signalRoutes.get("/compare", async (c) => {
  const raw = (c.req.query("s") || "").trim();
  const doms = raw
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 4);

  return cachedJson(c, 180, 1800, async () => {
    const db = c.env.DB;
    if (!doms.length) {
      return { ok: true as const, stations: [], models: [], matrix: {} };
    }
    const ph = doms.map(() => "?").join(",");
    const [stRes, mdlRes, qRes] = await Promise.all([
      db
        .prepare(
          `SELECT domain, name, grade, score, uptime_30d, median_ms, traffic_rank, domain_age_days,
                  stability_score, off_pct, verif_level, has_free, has_web_chat, has_caveat_groups,
                  model_count, group_count
           FROM stations WHERE domain IN (${ph})`,
        )
        .bind(...doms)
        .all(),
      db
        .prepare(
          `SELECT slug, canonical, display_name, official_in_cny, official_out_cny
           FROM models WHERE is_flagship = 1 ORDER BY flagship_order ASC LIMIT 6`,
        )
        .all<{ slug: string; canonical: string; display_name: string; official_in_cny: number | null; official_out_cny: number | null }>(),
      db
        .prepare(
          `SELECT station_domain, model_slug, MIN(monthly_cny) AS monthly_cny, MIN(input_cny) AS input_cny,
                  MIN(output_cny) AS output_cny, MAX(savings_pct) AS savings_pct
           FROM quotes
           WHERE station_domain IN (${ph}) AND lane = 'standard' AND is_anomaly = 0
           GROUP BY station_domain, model_slug`,
        )
        .bind(...doms)
        .all<{
          station_domain: string;
          model_slug: string;
          monthly_cny: number | null;
          input_cny: number | null;
          output_cny: number | null;
          savings_pct: number | null;
        }>(),
    ]);

    const byDom = new Map((stRes.results ?? []).map((s: Record<string, unknown>) => [String(s.domain), s]));
    const orderedStations = doms.map((d) => byDom.get(d)).filter(Boolean);
    const matrix: Record<string, Record<string, unknown>> = {};
    for (const r of qRes.results ?? []) {
      if (!matrix[r.model_slug]) matrix[r.model_slug] = {};
      matrix[r.model_slug]![r.station_domain] = {
        monthlyCny: r.monthly_cny,
        inputCny: r.input_cny,
        outputCny: r.output_cny,
        savingsPct: r.savings_pct,
      };
    }

    return {
      ok: true as const,
      stations: orderedStations,
      models: mdlRes.results ?? [],
      matrix,
    };
  });
});
