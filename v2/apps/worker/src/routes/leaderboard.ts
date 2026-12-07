import { Hono } from "hono";
import { cachedJson } from "../cache.js";
import type { Env } from "../env.js";

export const leaderboardRoutes = new Hono<{ Bindings: Env }>();

interface LbRow {
  domain: string;
  name: string;
  grade: string;
  score: number;
  verif_level: string;
  verif_tps: number | null;
  verif_ttft_ms: number | null;
  verif_cache_rate: number | null;
  uptime_30d: number | null;
  median_ms: number | null;
  stability_score: number;
  topup_price: number | null;
  off_pct: number | null;
  has_free: number;
  has_web_chat: number;
  has_caveat_groups: number;
  has_anthropic: number;
  group_count: number;
  claude_mon: number | null;
  claude_in: number | null;
  claude_out: number | null;
  gpt_mon: number | null;
  gpt_in: number | null;
  gpt_out: number | null;
  ds_mon: number | null;
  ds_in: number | null;
  ds_out: number | null;
  review_count: number;
  review_avg: number | null;
}

/**
 * Buyer-First Multi-Model Comparison Leaderboard (reads strictly from hot ~1.2 MB `stations` table -> <5ms!).
 * Shows ONLY high-signal buyer decision columns:
 *  - Real Claude Sonnet / GPT-6.1 Sol / DeepSeek V4.1 prices
 *  - Real top-up ratio (¥1=$1 vs ¥7.3=$1) & pure-standard vs caveat-group transparency
 *  - Real probe speed (TTFT/TPS/Cache) or genuine outage/slowness alerts (ZERO all-100% spam!)
 */
leaderboardRoutes.get("/leaderboard", async (c) => {
  return cachedJson(c, 300, 3600, async () => {
    const db = c.env.DB;
    const sort = (c.req.query("sort") || "recommend").trim();
    const onlyVerified = c.req.query("onlyVerified") === "1";
    const onlyClean = c.req.query("onlyClean") === "1";
    const onlyFree = c.req.query("onlyFree") === "1";
    const onlyClaudeCode = c.req.query("onlyClaudeCode") === "1";
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(50, Math.max(15, Number(c.req.query("pageSize") || 25) || 25));
    const offset = (page - 1) * pageSize;

    const where: string[] = [
      "s.status = 'active'",
      "s.is_flagged = 0",
      "(s.claude_mon IS NOT NULL OR s.gpt_mon IS NOT NULL OR s.ds_mon IS NOT NULL)",
    ];
    const params: unknown[] = [];

    if (onlyVerified) where.push("s.verif_level IN ('L2+','L4+')");
    if (onlyClean) where.push("s.has_caveat_groups = 0");
    if (onlyFree) where.push("s.has_free = 1");
    if (onlyClaudeCode) where.push("s.has_anthropic = 1");
    if (q) {
      where.push("(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }

    let orderSql =
      "CASE WHEN s.verif_level IN ('L2+','L4+') THEN 0 ELSE 1 END ASC, " +
      "(CASE WHEN s.claude_mon IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN s.gpt_mon IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN s.ds_mon IS NOT NULL THEN 1 ELSE 0 END) DESC, " +
      "s.score DESC, COALESCE(s.claude_mon, 9999) ASC";

    if (sort === "claude") {
      where.push("s.claude_mon IS NOT NULL AND s.claude_mon >= 0.5");
      orderSql = "s.claude_mon ASC, s.score DESC";
    } else if (sort === "gpt") {
      where.push("s.gpt_mon IS NOT NULL AND s.gpt_mon >= 0.5");
      orderSql = "s.gpt_mon ASC, s.score DESC";
    } else if (sort === "deepseek") {
      where.push("s.ds_mon IS NOT NULL AND s.ds_mon >= 0.1");
      orderSql = "s.ds_mon ASC, s.score DESC";
    } else if (sort === "topup") {
      where.push("s.topup_price IS NOT NULL AND s.topup_price > 0");
      orderSql = "s.topup_price ASC, s.score DESC";
    } else if (sort === "verified") {
      orderSql =
        "CASE WHEN s.verif_level IN ('L2+','L4+') THEN 0 ELSE 1 END ASC, COALESCE(s.verif_tps, 0) DESC, s.score DESC";
    }

    const wSql = where.join(" AND ");
    const [cntRow, rowsRes, summaryRow] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS cnt FROM stations s WHERE ${wSql}`).bind(...params).first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT
             s.domain, s.name, s.grade, s.score, s.verif_level, s.verif_tps, s.verif_ttft_ms,
             s.verif_cache_rate, s.uptime_30d, s.median_ms, s.stability_score, s.topup_price,
             s.off_pct, s.has_free, s.has_web_chat, s.has_caveat_groups, s.has_anthropic,
             s.group_count, s.claude_mon, s.claude_in, s.claude_out, s.gpt_mon, s.gpt_in,
             s.gpt_out, s.ds_mon, s.ds_in, s.ds_out,
             COALESCE(rv.cnt, 0) AS review_count,
             rv.avg_rating AS review_avg
           FROM stations s
           LEFT JOIN (
             SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_rating
             FROM reviews GROUP BY station_domain
           ) rv ON rv.station_domain = s.domain
           WHERE ${wSql}
           ORDER BY ${orderSql}
           LIMIT ? OFFSET ?`,
        )
        .bind(...params, pageSize, offset)
        .all<LbRow>(),
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_stations,
             SUM(CASE WHEN verif_level IN ('L2+','L4+') THEN 1 ELSE 0 END) AS verified_cnt,
             SUM(CASE WHEN has_anthropic = 1 THEN 1 ELSE 0 END) AS claude_code_cnt,
             SUM(CASE WHEN topup_price IS NOT NULL AND topup_price <= 2.5 THEN 1 ELSE 0 END) AS discount_topup_cnt
           FROM stations
           WHERE status = 'active' AND is_flagged = 0
             AND (claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL)`,
        )
        .first<{ total_stations: number; verified_cnt: number; claude_code_cnt: number; discount_topup_cnt: number }>(),
    ]);

    const total = cntRow?.cnt ?? 0;
    return {
      ok: true as const,
      summary: {
        totalStations: summaryRow?.total_stations ?? total,
        verifiedCount: summaryRow?.verified_cnt ?? 0,
        claudeCodeCount: summaryRow?.claude_code_cnt ?? 0,
        discountTopupCount: summaryRow?.discount_topup_cnt ?? 0,
      },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: (rowsRes.results ?? []).map((r) => ({
        domain: r.domain,
        name: r.name,
        grade: r.grade,
        score: r.score,
        verifLevel: r.verif_level,
        verifTps: r.verif_tps,
        verifTtftMs: r.verif_ttft_ms,
        verifCacheRate: r.verif_cache_rate,
        uptime30d: r.uptime_30d,
        medianMs: r.median_ms,
        stabilityScore: r.stability_score,
        topupPrice: r.topup_price,
        offPct: r.off_pct,
        hasFree: r.has_free === 1,
        hasWebChat: r.has_web_chat === 1,
        hasCaveatGroups: r.has_caveat_groups === 1,
        hasAnthropic: r.has_anthropic === 1,
        groupCount: r.group_count,
        reviewCount: r.review_count ?? 0,
        reviewAvg: r.review_avg != null ? Math.round(r.review_avg * 10) / 10 : null,
        claude: r.claude_mon != null ? { mon: r.claude_mon, inCny: r.claude_in, outCny: r.claude_out } : null,
        gpt: r.gpt_mon != null ? { mon: r.gpt_mon, inCny: r.gpt_in, outCny: r.gpt_out } : null,
        deepseek: r.ds_mon != null ? { mon: r.ds_mon, inCny: r.ds_in, outCny: r.ds_out } : null,
      })),
    };
  });
});
