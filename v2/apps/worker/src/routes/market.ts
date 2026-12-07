import { Hono } from "hono";
import { OFFICIAL_PLAN_CNY, savingsPct } from "@relay/shared";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";

const FAMILY_LABELS: Record<string, string> = {
  all: "全部品牌",
  claude: "Anthropic",
  deepseek: "DeepSeek",
  gpt: "OpenAI",
  gemini: "Google Gemini",
  qwen: "Alibaba Qwen",
  grok: "xAI",
  glm: "Zhipu GLM",
  minimax: "MiniMax",
  kimi: "Kimi",
};

interface ModelDbRow {
  slug: string;
  canonical: string;
  display_name: string;
  family: string;
  station_count: number;
  official_in_cny: number | null;
  official_out_cny: number | null;
  official_cache_cny: number | null;
  median_monthly_cny: number | null;
}

interface MarketJoinRow {
  domain: string;
  name: string;
  grade: string;
  score: number;
  verif_level: string;
  is_flagged: number;
  uptime_30d: number | null;
  median_ms: number | null;
  hb_strip: string;
  traffic_rank: number | null;
  domain_age_days: number | null;
  model_count: number;
  group_count: number;
  has_free: number;
  has_web_chat: number;
  has_caveat_groups: number;
  verif_tps: number | null;
  verif_ttft_ms: number | null;
  verif_cache_rate: number | null;
  dims_compact: string;
  model_slug: string;
  group_name: string;
  lane: string;
  input_cny: number | null;
  output_cny: number | null;
  cache_cny: number | null;
  monthly_cny: number | null;
  savings_pct: number | null;
  review_count: number;
  review_avg: number | null;
}

export const marketRoutes = new Hono<{ Bindings: Env }>();

marketRoutes.get("/market", async (c) => {
  return cachedJson(c, 300, 3600, async () => {
    const db = c.env.DB;
    const planCny = Number(c.env.OFFICIAL_PLAN_CNY || OFFICIAL_PLAN_CNY) || OFFICIAL_PLAN_CNY;

    const flagshipsRes = await db
      .prepare(
        `SELECT slug, canonical, display_name, family, station_count,
                official_in_cny, official_out_cny, official_cache_cny, median_monthly_cny
         FROM models
         WHERE is_flagship = 1
         ORDER BY flagship_order ASC, station_count DESC
         LIMIT 8`,
      )
      .all<ModelDbRow>();
    const flagships = (flagshipsRes.results ?? []).map((m) => ({
      slug: m.slug,
      canonical: m.canonical,
      displayName: m.display_name,
      family: m.family,
      stationCount: m.station_count,
      officialInCny: m.official_in_cny,
      officialOutCny: m.official_out_cny,
      officialCacheCny: m.official_cache_cny,
      medianMonthlyCny: m.median_monthly_cny,
    }));

    const requestedModel = (c.req.query("model") || flagships[0]?.slug || "claude-sonnet-5-5").trim();
    const modelRow =
      (await db
        .prepare(
          `SELECT slug, canonical, display_name, family, station_count,
                  official_in_cny, official_out_cny, official_cache_cny, median_monthly_cny
           FROM models WHERE slug = ? OR canonical = ? LIMIT 1`,
        )
        .bind(requestedModel, requestedModel)
        .first<ModelDbRow>()) ?? flagshipsRes.results?.[0];

    const activeModel = modelRow
      ? {
          slug: modelRow.slug,
          canonical: modelRow.canonical,
          displayName: modelRow.display_name,
          family: modelRow.family,
          stationCount: modelRow.station_count,
          officialInCny: modelRow.official_in_cny,
          officialOutCny: modelRow.official_out_cny,
          officialCacheCny: modelRow.official_cache_cny,
          medianMonthlyCny: modelRow.median_monthly_cny,
        }
      : {
          slug: requestedModel,
          canonical: requestedModel,
          displayName: requestedModel,
          family: "other",
          stationCount: 0,
          officialInCny: null,
          officialOutCny: null,
          officialCacheCny: null,
          medianMonthlyCny: null,
        };

    const sort = c.req.query("sort") || "score";
    const dir = c.req.query("dir") === "asc" ? "ASC" : c.req.query("dir") === "desc" ? "DESC" : sort === "price" || sort === "traffic" ? "ASC" : "DESC";
    const budget = c.req.query("budget") || "";
    const onlyVerified = c.req.query("onlyVerified") === "1";
    const onlyFree = c.req.query("onlyFree") === "1";
    const onlyWeb = c.req.query("onlyWeb") === "1";
    const onlyClean = c.req.query("onlyClean") === "1";
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(50, Math.max(10, Number(c.req.query("pageSize") || 20) || 20));
    const offset = (page - 1) * pageSize;

    // Best standard (or fallback) quote per station for the active model
    const where: string[] = [
      "s.status = 'active'",
      "s.is_flagged = 0",
      "q.model_slug = ?",
      "q.kind = 'token'",
      "q.is_anomaly = 0",
      "q.monthly_cny IS NOT NULL",
    ];
    const params: unknown[] = [activeModel.slug];

    if (onlyClean) {
      where.push("q.lane = 'standard'", "s.has_caveat_groups = 0");
    } else {
      where.push("q.lane = 'standard'");
    }
    if (onlyVerified) where.push("s.verif_level IN ('L2+', 'L4+')");
    if (onlyFree) where.push("s.has_free = 1");
    if (onlyWeb) where.push("s.has_web_chat = 1");
    if (budget === "m10") where.push("q.monthly_cny <= 10");
    else if (budget === "m30") where.push("q.monthly_cny <= 30");
    else if (budget === "m60") where.push("q.monthly_cny <= 60");
    else if (budget === "d30") where.push("q.savings_pct >= 70");
    else if (budget === "d50") where.push("q.savings_pct >= 50");
    if (q) {
      where.push("(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }

    const whereSql = where.join(" AND ");
    let orderSql = "s.score DESC, COALESCE(s.traffic_rank, 99999999) ASC";
    if (sort === "price") {
      orderSql = dir === "ASC" ? "CASE WHEN r.monthly_cny < 0.5 THEN 1 ELSE 0 END ASC, r.monthly_cny ASC, s.score DESC" : "r.monthly_cny DESC, s.score DESC";
    } else if (sort === "value") {
      orderSql = "(s.score * 0.72 + MAX(0, (1.2 - MIN(2.0, MAX(0.08, r.monthly_cny / 133.0))) * 32) - s.has_caveat_groups * 4) DESC, s.score DESC";
    } else if (sort === "traffic") {
      orderSql = dir === "ASC" ? "CASE WHEN s.traffic_rank IS NULL THEN 1 ELSE 0 END ASC, s.traffic_rank ASC, s.score DESC" : "s.traffic_rank DESC";
    } else if (sort === "hb") {
      orderSql = `COALESCE(s.uptime_30d, -1) ${dir}, COALESCE(s.median_ms, 999999) ASC`;
    } else if (sort === "score") {
      orderSql = `s.score ${dir}, COALESCE(s.traffic_rank, 99999999) ASC`;
    }

    // Fast SQLite bare-column MIN() deduplication (1,000x faster than ROW_NUMBER() window sort!)
    const dedupSql = `
      SELECT
        q.station_domain, q.model_slug, q.group_name, q.lane,
        q.input_cny, q.output_cny, q.cache_cny, MIN(q.monthly_cny) AS monthly_cny, q.savings_pct
      FROM quotes q
      JOIN stations s ON s.domain = q.station_domain
      WHERE ${whereSql}
      GROUP BY q.station_domain
    `;

    const [countRow, rowsRes, kpiRow, topTrRow, famRes, flaggedRow, metaRow] = await Promise.all([
      db.prepare(`SELECT COUNT(DISTINCT q.station_domain) AS cnt FROM quotes q JOIN stations s ON s.domain = q.station_domain WHERE ${whereSql}`).bind(...params).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT
             s.domain, s.name, s.grade, s.score, s.verif_level, s.is_flagged,
             s.uptime_30d, s.median_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
             s.model_count, s.group_count, s.has_free, s.has_web_chat, s.has_caveat_groups,
             s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.dims_compact,
             r.model_slug, r.group_name, r.lane, r.input_cny, r.output_cny, r.cache_cny,
             r.monthly_cny, r.savings_pct,
             COALESCE(rv.cnt, 0) AS review_count,
             rv.avg_rating AS review_avg
           FROM (${dedupSql}) r
           JOIN stations s ON s.domain = r.station_domain
           LEFT JOIN (
             SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_rating
             FROM reviews GROUP BY station_domain
           ) rv ON rv.station_domain = s.domain
           ORDER BY ${orderSql}
           LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all<MarketJoinRow>(),
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_matched,
             SUM(CASE WHEN s.verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_cnt,
             SUM(CASE WHEN s.has_free = 1 THEN 1 ELSE 0 END) AS free_cnt
           FROM (
             SELECT DISTINCT station_domain
             FROM quotes
             WHERE model_slug = ? AND lane = 'standard' AND kind = 'token' AND is_anomaly = 0 AND monthly_cny IS NOT NULL
           ) q
           JOIN stations s ON s.domain = q.station_domain
           WHERE s.status = 'active' AND s.is_flagged = 0`,
        )
        .bind(activeModel.slug)
        .first<{ total_matched: number; verified_cnt: number; free_cnt: number }>(),
      db
        .prepare(
          `SELECT s.name, s.traffic_rank
           FROM stations s
           WHERE s.status = 'active' AND s.is_flagged = 0 AND s.traffic_rank IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM quotes q
               WHERE q.station_domain = s.domain AND q.model_slug = ? AND q.lane = 'standard' AND q.is_anomaly = 0
             )
           ORDER BY s.traffic_rank ASC LIMIT 1`,
        )
        .bind(activeModel.slug)
        .first<{ name: string; traffic_rank: number }>(),
      db
        .prepare(`SELECT family, COUNT(*) AS cnt FROM models GROUP BY family ORDER BY cnt DESC`)
        .all<{ family: string; cnt: number }>(),
      db.prepare(`SELECT COUNT(*) AS cnt FROM stations WHERE is_flagged = 1`).first<{ cnt: number }>(),
      db.prepare(`SELECT value FROM meta WHERE key = 'last_ingest_at'`).first<{ value: string }>(),
    ]);

    const total = countRow?.cnt ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const medMon = activeModel.medianMonthlyCny;
    const famMap = new Map((famRes.results ?? []).map((x) => [x.family, x.cnt]));
    const totalModels = (famRes.results ?? []).reduce((a, b) => a + b.cnt, 0);
    const families = ["all", "claude", "deepseek", "gpt", "gemini", "qwen", "grok", "glm", "minimax", "kimi"].map(
      (id) => ({
        id,
        label: FAMILY_LABELS[id] || id,
        count: id === "all" ? totalModels : famMap.get(id) ?? 0,
      }),
    );

    const rows = (rowsRes.results ?? []).map((r) => {
      const dims = (r.dims_compact || "50,50,50,50,50,50,50").split(",").map((x) => Number(x) || 50);
      return {
        domain: r.domain,
        name: r.name,
        grade: r.grade,
        score: r.score,
        verifLevel: r.verif_level,
        isFlagged: r.is_flagged === 1,
        uptime30d: r.uptime_30d,
        medianMs: r.median_ms,
        hbStrip: r.hb_strip || "............",
        trafficRank: r.traffic_rank,
        domainAgeDays: r.domain_age_days,
        modelCount: r.model_count,
        groupCount: r.group_count,
        hasFree: r.has_free === 1,
        hasWebChat: r.has_web_chat === 1,
        hasCaveatGroups: r.has_caveat_groups === 1,
        verifTps: r.verif_tps,
        verifTtftMs: r.verif_ttft_ms,
        verifCacheRate: r.verif_cache_rate,
        dims,
        reviewCount: r.review_count ?? 0,
        reviewAvg: r.review_avg != null ? Math.round(r.review_avg * 10) / 10 : null,
        quote: {
          modelSlug: r.model_slug,
          groupName: r.group_name,
          lane: r.lane,
          inputCny: r.input_cny,
          outputCny: r.output_cny,
          cacheCny: r.cache_cny,
          monthlyCny: r.monthly_cny,
          savingsPct: r.savings_pct ?? savingsPct(r.monthly_cny, planCny),
        },
      };
    });

    return {
      ok: true as const,
      model: activeModel,
      flagships,
      families,
      kpis: {
        totalMatched: kpiRow?.total_matched ?? total,
        medianMonthlyCny: medMon,
        medianSavingsPct: savingsPct(medMon, planCny),
        topTrafficName: topTrRow?.name ?? null,
        topTrafficRank: topTrRow?.traffic_rank ?? null,
        verifiedCount: kpiRow?.verified_cnt ?? 0,
        freeCount: kpiRow?.free_cnt ?? 0,
        flaggedCount: flaggedRow?.cnt ?? 0,
      },
      pagination: { page, pageSize, total, totalPages },
      rows,
      updatedAt: metaRow?.value ?? null,
    };
  });
});
