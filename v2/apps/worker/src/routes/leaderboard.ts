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
  evaluateCharityEligibility,
  listCharityCategories,
  loadCharityProofSnapshot,
  parseCharityFreeFamily,
  queryLeaderboardFromSnapshot,
  resolveEffectiveCharityCategory,
  resolveStationGovernanceMeta,
  sanitizePassportForPublic,
  summarizeCharityCategoryCounts,
  summarizeCharityFreeFamilyCounts,
} from "../lib/snapshot.js";
import { loadPartnerRegistry } from "../lib/partners.js";
import {
  buildStationDossier,
  countChannelTags,
  evaluateStationPassport,
  hasAnyChannelFilter,
  loadEvidenceStations,
  matchesChannelFilters,
  parseChannelFilters,
  resolveCorrectedTopupScale,
  sanitizeDossierForPublic,
} from "../lib/curation.js";
import {
  buildPublicShieldMeta,
  computeModelFloor,
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  isDomainInWatchSet,
  matchesDomainList,
  resolveShieldContext,
} from "../lib/price-shield.js";

export interface LeaderboardFallbackQuoteRow {
  station_domain: string;
  model_slug: string;
  input_cny: number | null;
  output_cny: number | null;
  monthly_cny: number | null;
}

export interface LeaderboardSlotQuote {
  mon: number;
  inCny: number | null;
  outCny: number | null;
}

const CLAUDE_FLAGSHIP_SLUGS = [
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-sonnet-5",
  "claude-sonnet-4-6",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-sonnet-4-5",
  "claude-haiku-5-5",
  "claude-fable-5",
] as const;

const GPT_FLAGSHIP_SLUGS = [
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.5",
] as const;

const DS_FLAGSHIP_SLUGS = [
  "deepseek-v4.1-flash",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "deepseek-v4.1-flash-1017",
  "deepseek-v4-pro-0813",
  "deepseek-v3.2",
  "deepseek-r1",
] as const;

const FLAGSHIP_PRIORITY_MAP = new Map<string, { family: "claude" | "gpt" | "deepseek"; rank: number }>([
  ...CLAUDE_FLAGSHIP_SLUGS.map((slug, idx): [string, { family: "claude"; rank: number }] => [slug, { family: "claude", rank: idx }]),
  ...GPT_FLAGSHIP_SLUGS.map((slug, idx): [string, { family: "gpt"; rank: number }] => [slug, { family: "gpt", rank: idx }]),
  ...DS_FLAGSHIP_SLUGS.map((slug, idx): [string, { family: "deepseek"; rank: number }] => [slug, { family: "deepseek", rank: idx }]),
]);

function isFlatPlaceholder(pi: number | null, po: number | null): boolean {
  if (pi == null || po == null || pi <= 0) return false;
  return Math.abs(po - pi) / pi < 0.05;
}

/**
 * Picks the highest-priority valid flagship quote per `(station_domain, family)` from batch rows.
 * Rejects broken flat `completion_ratio=1` placeholder rows for Claude and GPT (matching ingest rules).
 */
export function selectFlagshipFallbacks(
  rows: LeaderboardFallbackQuoteRow[],
): Record<"claude" | "gpt" | "deepseek", Map<string, LeaderboardSlotQuote>> {
  const bestRank = {
    claude: new Map<string, { rank: number; quote: LeaderboardSlotQuote }>(),
    gpt: new Map<string, { rank: number; quote: LeaderboardSlotQuote }>(),
    deepseek: new Map<string, { rank: number; quote: LeaderboardSlotQuote }>(),
  };

  for (const q of rows) {
    if (q.monthly_cny == null || !Number.isFinite(q.monthly_cny)) continue;
    const meta = FLAGSHIP_PRIORITY_MAP.get(q.model_slug);
    if (!meta) continue;
    if ((meta.family === "claude" || meta.family === "gpt") && isFlatPlaceholder(q.input_cny, q.output_cny)) {
      continue;
    }
    const targetMap = bestRank[meta.family];
    const existing = targetMap.get(q.station_domain);
    const shouldReplace =
      !existing ||
      meta.rank < existing.rank ||
      (meta.rank === existing.rank && q.monthly_cny < existing.quote.mon);
    if (shouldReplace) {
      targetMap.set(q.station_domain, {
        rank: meta.rank,
        quote: { mon: q.monthly_cny, inCny: q.input_cny, outCny: q.output_cny },
      });
    }
  }

  return {
    claude: new Map(Array.from(bestRank.claude.entries(), ([dom, v]) => [dom, v.quote])),
    gpt: new Map(Array.from(bestRank.gpt.entries(), ([dom, v]) => [dom, v.quote])),
    deepseek: new Map(Array.from(bestRank.deepseek.entries(), ([dom, v]) => [dom, v.quote])),
  };
}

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
  traffic_rank: number | null;
  topup_price: number | null;
  off_pct: number | null;
  model_count: number;
  group_count: number;
  has_free: number;
  has_web_chat: number;
  has_caveat_groups: number;
  has_anthropic: number;
  cache_coverage: number | null;
  claude_mon: number | null;
  claude_in: number | null;
  claude_out: number | null;
  gpt_mon: number | null;
  gpt_in: number | null;
  gpt_out: number | null;
  ds_mon: number | null;
  ds_in: number | null;
  ds_out: number | null;
  dims_compact: string;
  review_count: number;
  review_avg: number | null;
}

/**
 * Beginner-friendly 5-star rating & plain-Chinese consumer verdict derived strictly
 * from honest signals (real probe > traffic/transparency/stability > caveat warning).
 */
function buildEasyRating(r: LbRow): { stars: number; label: string; tone: "ok" | "blue" | "warn" | "bad"; hint: string } {
  const isProbed = r.verif_level === "L2+" || r.verif_level === "L4+";
  const isUnstable = (r.uptime_30d != null && r.uptime_30d < 92) || r.stability_score < 75;
  const isSlow = (r.median_ms != null && r.median_ms > 3000) || (r.verif_ttft_ms != null && r.verif_ttft_ms > 3000);
  if (isProbed && !isUnstable) {
    if (isSlow) {
      return {
        stars: 3.6,
        label: "实测偏慢",
        tone: "warn",
        hint: "虽有外部真伪核验，但近期响应超过 3 秒，建议先小额试用",
      };
    }
    const fastBonus = r.verif_ttft_ms != null && r.verif_ttft_ms <= 1500 ? 0.2 : 0;
    const scaleBonus = r.traffic_rank != null && r.traffic_rank <= 500_000 ? 0.1 : 0;
    const cleanBonus = r.has_caveat_groups === 0 ? 0.1 : 0;
    const stars = Math.min(
      4.9,
      Math.max(4.4, Math.round((4.3 + Math.max(0, r.score - 70) * 0.025 + fastBonus + scaleBonus + cleanBonus) * 10) / 10),
    );
    return {
      stars,
      label: "实测靠谱",
      tone: "ok",
      hint: "已通过真实对话实测，近期在线率与响应速度均达标",
    };
  }
  if (isUnstable) {
    return {
      stars: 2.9,
      label: "近期波动",
      tone: "bad",
      hint: "近期出现掉线或大幅涨价记录，建议先小额试用",
    };
  }
  if (r.has_caveat_groups === 1) {
    const base = r.traffic_rank && r.traffic_rank <= 500_000 ? 3.9 : 3.6;
    return {
      stars: isSlow ? Math.max(3.1, base - 0.3) : base,
      label: "留意分组",
      tone: "warn",
      hint: "含低价特惠或逆向分组，下单前务必核对所选分组",
    };
  }
  if (r.traffic_rank && r.traffic_rank <= 500_000 && !isSlow) {
    return {
      stars: 4.3,
      label: "热门大站",
      tone: "blue",
      hint: "全球访问量靠前、纯常规分组且 30 天巡检稳定（尚未人工发对话实测）",
    };
  }
  return {
    stars: isSlow ? 3.5 : 3.9,
    label: isSlow ? "接口偏慢" : "公开参考",
    tone: isSlow ? "warn" : "blue",
    hint: "基于 30 天公开巡检与价目透明度评估，建议带 Key 实测后再大额充值",
  };
}

/**
 * Complete 7-Signal Buyer-First Leaderboard (reads hot ~1.3 MB `stations` table -> <15ms):
 * 1. Flagship prices (Claude Sonnet / GPT-6.1 Sol / DeepSeek V4.1) + Top-up ratio
 * 2. Model count (`model_count`)
 * 3. Stability (real TTFT/TPS when probed, uptime % + human seconds, outage alerts)
 * 4. Prompt Cache rate (real hit rate when probed vs public cache pricing coverage %)
 * 5. Scale / Traffic Rank (honest external Tranco/Umbrella global traffic rank — never fabricated token totals!)
 * 6. Beginner-friendly 5-star rating & 4-char verdict
 * 7. Real user reviews count/avg + inline review drawer
 */
function parseOptNum(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const LB_LOWER_BETTER = new Set(["scale", "claude", "gpt", "deepseek", "topup", "speed"]);

leaderboardRoutes.get("/leaderboard", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const rawTier = (c.req.query("tier") || "priced").trim().toLowerCase();
  const tier =
    rawTier === "verified" || rawTier === "gateway" || rawTier === "flagged" ? rawTier : "priced";
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const rawPageSize = Number(c.req.query("pageSize") || 25) || 25;

  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }

  const maxPageSize = authed ? 50 : 25;
  const pageSize = Math.min(maxPageSize, Math.max(15, rawPageSize));

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const snapRes = await queryLeaderboardFromSnapshot(c.env, c.req.query(), tier, page, pageSize, shieldCtx);
    if (snapRes) {
      return snapRes;
    }

    const db = c.env.DB;
    const sort = (c.req.query("sort") || "recommend").trim().toLowerCase();
    const rawDir = (c.req.query("dir") || "").trim().toLowerCase();
    const dir: "ASC" | "DESC" =
      rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : LB_LOWER_BETTER.has(sort) ? "ASC" : "DESC";

    const maxClaude = parseOptNum(c.req.query("maxClaude"));
    const maxGpt = parseOptNum(c.req.query("maxGpt"));
    const maxDs = parseOptNum(c.req.query("maxDs"));
    const maxTopup = parseOptNum(c.req.query("maxTopup"));

    const onlyVerified = c.req.query("onlyVerified") === "1";
    const onlyClean = c.req.query("onlyClean") === "1";
    const onlyFree = c.req.query("onlyFree") === "1";
    const onlyClaudeCode = c.req.query("onlyClaudeCode") === "1";
    const onlyCache = c.req.query("onlyCache") === "1";
    const channelFilters = parseChannelFilters(c.req.query());
    const offset = (page - 1) * pageSize;

    const where: string[] = [];
    if (tier === "verified") {
      where.push("s.status IN ('active', 'gateway')", "s.is_flagged = 0", "s.verif_level IN ('L2+', 'L4+')");
    } else if (tier === "gateway") {
      where.push(
        "s.status IN ('active', 'gateway')",
        "s.is_flagged = 0",
        "s.claude_mon IS NULL",
        "s.gpt_mon IS NULL",
        "s.ds_mon IS NULL",
      );
    } else if (tier === "flagged") {
      where.push("s.is_flagged = 1");
    } else {
      where.push(
        "s.status = 'active'",
        "s.is_flagged = 0",
        "(s.claude_mon IS NOT NULL OR s.gpt_mon IS NOT NULL OR s.ds_mon IS NOT NULL)",
      );
    }

    const params: unknown[] = [];

    if (onlyVerified) where.push("s.verif_level IN ('L2+','L4+')");
    if (onlyClean) where.push("s.has_caveat_groups = 0");
    if (onlyClaudeCode) where.push("s.has_anthropic = 1");
    if (onlyCache) where.push("(s.verif_cache_rate >= 0.5 OR COALESCE(s.cache_coverage, 0) >= 60)");
    if (maxClaude !== null) {
      where.push("s.claude_mon IS NOT NULL AND s.claude_mon <= ?");
      params.push(maxClaude);
    }
    if (maxGpt !== null) {
      where.push("s.gpt_mon IS NOT NULL AND s.gpt_mon <= ?");
      params.push(maxGpt);
    }
    if (maxDs !== null) {
      where.push("s.ds_mon IS NOT NULL AND s.ds_mon <= ?");
      params.push(maxDs);
    }
    if (maxTopup !== null) {
      where.push("s.topup_price IS NOT NULL AND s.topup_price <= ?");
      params.push(maxTopup);
    }
    if (q) {
      where.push("(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }

    // Professional stability-first default ranking:
    // Tier 0: Healthy verified stations (fast, clean, >=30 models, sane pricing)
    // Tier 1: Proven high-stability mainstream stations (score>=70, uptime>=97, <=2.5s, clean, >=30 models, sane pricing)
    // Tier 2: Verified or popular stations with caveat/promo groups (healthy, >=20 models)
    // Tier 3: Slow (>3s), tiny (<20 models), unstable (<95%), or extreme-discount stations
    let orderSql =
      dir === "ASC"
        ? "s.score ASC, s.model_count ASC, COALESCE(s.traffic_rank, 99999999) DESC, s.domain ASC"
        : "CASE " +
          "  WHEN s.verif_level IN ('L2+','L4+') AND s.score >= 70 AND COALESCE(s.uptime_30d, 100) >= 95 " +
          "       AND COALESCE(s.median_ms, 1500) <= 2500 AND COALESCE(s.verif_ttft_ms, 1500) <= 2500 " +
          "       AND s.model_count >= 30 AND s.has_caveat_groups = 0 " +
          "       AND COALESCE(s.claude_mon, 99) >= 8 AND COALESCE(s.gpt_mon, 99) >= 5 THEN 0 " +
          "  WHEN s.score >= 70 AND COALESCE(s.uptime_30d, 0) >= 97 AND COALESCE(s.median_ms, 2000) <= 2500 " +
          "       AND s.model_count >= 30 AND s.has_caveat_groups = 0 " +
          "       AND COALESCE(s.claude_mon, 99) >= 8 AND COALESCE(s.gpt_mon, 99) >= 5 THEN 1 " +
          "  WHEN s.score >= 66 AND COALESCE(s.uptime_30d, 0) >= 95 AND COALESCE(s.median_ms, 2500) <= 3000 " +
          "       AND s.model_count >= 25 THEN 2 " +
          "  ELSE 3 END ASC, " +
          "CASE WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank <= 500000 THEN 0 ELSE 1 END ASC, " +
          "s.score DESC, s.model_count DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC";

    if (sort === "scale") {
      where.push("s.traffic_rank IS NOT NULL");
      orderSql = `s.traffic_rank ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "claude") {
      where.push("s.claude_mon IS NOT NULL AND s.claude_mon >= 2.0");
      orderSql = `s.claude_mon ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "gpt") {
      where.push("s.gpt_mon IS NOT NULL AND s.gpt_mon >= 1.0");
      orderSql = `s.gpt_mon ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "deepseek") {
      where.push("s.ds_mon IS NOT NULL AND s.ds_mon >= 0.2");
      orderSql = `s.ds_mon ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "topup") {
      where.push("s.topup_price IS NOT NULL");
      orderSql = `s.topup_price ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "cache") {
      orderSql =
        `CASE WHEN s.verif_cache_rate IS NULL AND s.cache_coverage IS NULL THEN 1 ELSE 0 END ASC, ` +
        `COALESCE(s.verif_cache_rate * 100, -1) ${dir}, COALESCE(s.cache_coverage, -1) ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "models") {
      orderSql = `s.model_count ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "uptime") {
      orderSql = `CASE WHEN s.uptime_30d IS NULL THEN 1 ELSE 0 END ASC, s.uptime_30d ${dir}, COALESCE(s.median_ms, 999999) ASC, s.score DESC, s.domain ASC`;
    } else if (sort === "speed") {
      orderSql = `CASE WHEN COALESCE(s.verif_ttft_ms, s.median_ms) IS NULL THEN 1 ELSE 0 END ASC, COALESCE(s.verif_ttft_ms, s.median_ms) ${dir}, s.score DESC, s.domain ASC`;
    } else if (sort === "score") {
      orderSql = `s.score ${dir}, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC`;
    } else if (sort === "verified") {
      orderSql =
        dir === "ASC"
          ? "CASE WHEN s.verif_level IN ('L2+','L4+') THEN 0 ELSE 1 END ASC, COALESCE(s.verif_tps, 0) ASC, s.score ASC, s.domain ASC"
          : "CASE WHEN s.verif_level IN ('L2+','L4+') AND COALESCE(s.median_ms, 1500) <= 3000 THEN 0 WHEN s.verif_level IN ('L2+','L4+') THEN 1 ELSE 2 END ASC, " +
            "COALESCE(s.verif_tps, 0) DESC, s.score DESC, s.domain ASC";
    }

    const wSql = where.join(" AND ");
    const [globalShield, evidenceStations, charityProofSnap, lbPartnerMap] = await Promise.all([
      shieldCtx.active
        ? getGlobalShieldedDomains(c.env, shieldCtx.policy)
        : Promise.resolve({ domains: new Set<string>(), reasons: new Map<string, string>(), watch: new Set<string>() }),
      loadEvidenceStations(c.env),
      loadCharityProofSnapshot(c.env),
      loadPartnerRegistry(c.env),
    ]);

    const needFullScan = shieldCtx.active || hasAnyChannelFilter(channelFilters) || onlyFree;
    const fetchLimit = needFullScan
      ? tier === "gateway" && !q && !hasAnyChannelFilter(channelFilters) && !onlyFree
        ? Math.max(offset + pageSize + 200, 1000)
        : tier === "gateway"
          ? 12000
          : 25000
      : pageSize;

    const rowsQuery = needFullScan
      ? db
          .prepare(
            `SELECT
               s.domain, s.name, s.grade, s.score, s.verif_level, s.verif_tps, s.verif_ttft_ms,
               s.verif_cache_rate, s.uptime_30d, s.median_ms, s.stability_score, s.traffic_rank,
               s.topup_price, s.off_pct, s.model_count, s.group_count, s.has_free, s.has_web_chat,
               s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
               s.claude_mon, s.claude_in, s.claude_out, s.gpt_mon, s.gpt_in,
               s.gpt_out, s.ds_mon, s.ds_in, s.ds_out, s.dims_compact,
               COALESCE(rv.cnt, 0) AS review_count,
               rv.avg_rating AS review_avg
             FROM stations s
             LEFT JOIN (
               SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_rating
               FROM reviews GROUP BY station_domain
             ) rv ON rv.station_domain = s.domain
             WHERE ${wSql}
             ORDER BY ${orderSql}
             LIMIT ?`,
          )
          .bind(...params, fetchLimit)
          .all<LbRow>()
      : db
          .prepare(
            `SELECT
               s.domain, s.name, s.grade, s.score, s.verif_level, s.verif_tps, s.verif_ttft_ms,
               s.verif_cache_rate, s.uptime_30d, s.median_ms, s.stability_score, s.traffic_rank,
               s.topup_price, s.off_pct, s.model_count, s.group_count, s.has_free, s.has_web_chat,
               s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
               s.claude_mon, s.claude_in, s.claude_out, s.gpt_mon, s.gpt_in,
               s.gpt_out, s.ds_mon, s.ds_in, s.ds_out, s.dims_compact,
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
          .all<LbRow>();

    const needCntQuery =
      !needFullScan || (tier === "gateway" && !q && !hasAnyChannelFilter(channelFilters) && !onlyFree);

    const [cntRow, rowsRes, summaryRow, indexedRow, metaRow, d1ShieldRef] = await Promise.all([
      needCntQuery
        ? db.prepare(`SELECT COUNT(*) AS cnt FROM stations s WHERE ${wSql}`).bind(...params).first<{ cnt: number }>()
        : Promise.resolve(null),
      rowsQuery,
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_stations,
             SUM(CASE WHEN verif_level IN ('L2+','L4+') THEN 1 ELSE 0 END) AS verified_cnt,
             SUM(CASE WHEN traffic_rank IS NOT NULL THEN 1 ELSE 0 END) AS ranked_scale_cnt,
             SUM(CASE WHEN COALESCE(cache_coverage, 0) >= 60 OR verif_cache_rate >= 0.5 THEN 1 ELSE 0 END) AS cache_ready_cnt,
             SUM(CASE WHEN COALESCE(uptime_30d, 0) >= 98 AND COALESCE(median_ms, 9999) <= 2500 THEN 1 ELSE 0 END) AS stable_cnt
           FROM stations
           WHERE status = 'active' AND is_flagged = 0
             AND (claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL)`,
        )
        .first<{
          total_stations: number;
          verified_cnt: number;
          ranked_scale_cnt: number;
          cache_ready_cnt: number;
          stable_cnt: number;
        }>(),
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_indexed,
             SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND claude_mon IS NULL AND gpt_mon IS NULL AND ds_mon IS NULL THEN 1 ELSE 0 END) AS gateway_only_cnt,
             SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_cnt,
             SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_all_cnt
           FROM stations`,
        )
        .first<{
          total_indexed: number;
          gateway_only_cnt: number;
          flagged_cnt: number;
          verified_all_cnt: number;
        }>(),
      db.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").first<{ value: string }>(),
      shieldCtx.active
        ? Promise.all([
            db
              .prepare(
                `SELECT slug, median_monthly_cny FROM models WHERE slug IN ('claude-sonnet-5-5','gpt-6.1-sol','gpt-6-astra','deepseek-v4.1-flash')`,
              )
              .all<{ slug: string; median_monthly_cny: number | null }>()
              .catch(() => ({ results: [] as Array<{ slug: string; median_monthly_cny: number | null }> })),
          ])
        : Promise.resolve(null),
    ]);

    let shieldedCount = 0;
    const watchDomains = new Set<string>();
    let unshieldedRows: LbRow[];

    if (shieldCtx.active) {
      const medMap = new Map<string, number | null>();
      for (const m of d1ShieldRef?.[0]?.results ?? []) {
        if (typeof m.slug === "string" && typeof m.median_monthly_cny === "number") {
          medMap.set(m.slug, m.median_monthly_cny);
        }
      }
      const claudeFloor = computeModelFloor(shieldCtx.policy, medMap.get("claude-sonnet-5-5") ?? null);
      const gptSlug = medMap.has("gpt-6.1-sol") ? "gpt-6.1-sol" : "gpt-6-astra";
      const gptFloor = computeModelFloor(shieldCtx.policy, medMap.get(gptSlug) ?? null);
      const dsFloor = computeModelFloor(shieldCtx.policy, medMap.get("deepseek-v4.1-flash") ?? null);

      const kept: LbRow[] = [];
      for (const r of rowsRes.results ?? []) {
        const dLow = r.domain.trim().toLowerCase();
        // Only an explicit safety/fraud blacklist hides a station (it wins over any whitelist entry).
        if (isDomainInShieldSet(dLow, shieldCtx.policy, globalShield)) {
          shieldedCount++;
          continue;
        }
        const hitCols =
          !matchesDomainList(dLow, shieldCtx.policy.whitelistDomains) &&
          ((r.claude_mon != null && r.claude_mon > 0 && claudeFloor.effectiveFloorCny > 0 && r.claude_mon < claudeFloor.effectiveFloorCny) ||
            (r.gpt_mon != null && r.gpt_mon > 0 && gptFloor.effectiveFloorCny > 0 && r.gpt_mon < gptFloor.effectiveFloorCny) ||
            (r.ds_mon != null && r.ds_mon > 0 && dsFloor.effectiveFloorCny > 0 && r.ds_mon < dsFloor.effectiveFloorCny));
        // Low-price risk observation zone: stays visible to everyone.
        if (hitCols || isDomainInWatchSet(dLow, shieldCtx.policy, globalShield)) watchDomains.add(dLow);
        kept.push(r);
      }
      unshieldedRows = kept;
    } else {
      unshieldedRows = rowsRes.results ?? [];
    }

    const effectiveFreeCategory = resolveEffectiveCharityCategory(
      c.req.query("freeCategory"),
      channelFilters.onlyCheckin,
    );
    const effectiveFreeFamily = onlyFree ? parseCharityFreeFamily(c.req.query("freeFamily")) : "all";
    const nonCheckinChannelFilters = { ...channelFilters, onlyCheckin: false };
    const requireCheckinIntersection = onlyFree && effectiveFreeCategory !== "checkin" && channelFilters.onlyCheckin;

    const enrichedD1Lb = unshieldedRows.map((r) => {
      const dLow = r.domain.trim().toLowerCase();
      const evSt = evidenceStations.byDomain.get(dLow) ?? null;
      const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), r.domain);
      const channelTags = dossier?.channelTags ?? [];
      const charityProof = charityProofSnap.byDomain.get(dLow) ?? null;
      const charityEval = onlyFree
        ? evaluateCharityEligibility(
            dossier,
            evSt,
            charityProof,
            channelFilters.onlyCheckin,
            { dsIn: r.ds_in, claudeIn: r.claude_in, gptIn: r.gpt_in, offPct: r.off_pct },
            effectiveFreeCategory,
          )
        : null;
      return { r, evSt, dossier, channelTags, charityProof, charityEval };
    });

    const charityD1CountBase = onlyFree
      ? enrichedD1Lb.filter((x) => {
          if (requireCheckinIntersection && x.charityEval?.hasCheckin !== true) return false;
          if (
            hasAnyChannelFilter(nonCheckinChannelFilters) &&
            !matchesChannelFilters(x.channelTags, x.dossier, nonCheckinChannelFilters)
          ) {
            return false;
          }
          return true;
        })
      : [];

    const freeFamilyCounts = onlyFree
      ? summarizeCharityFreeFamilyCounts(charityD1CountBase.map((x) => x.charityEval))
      : undefined;

    const freeCategoryCounts = onlyFree
      ? summarizeCharityCategoryCounts(
          charityD1CountBase
            .filter((x) => effectiveFreeFamily === "all" || x.charityEval?.freeFamilies.includes(effectiveFreeFamily))
            .map((x) => x.charityEval),
        )
      : undefined;

    const charityEligibleD1Lb = onlyFree
      ? enrichedD1Lb.filter(
          (x) =>
            x.charityEval?.eligible === true &&
            (!requireCheckinIntersection || x.charityEval?.hasCheckin === true) &&
            (effectiveFreeFamily === "all" || x.charityEval?.freeFamilies.includes(effectiveFreeFamily)),
        )
      : enrichedD1Lb;

    if (onlyFree && sort === "recommend" && dir !== "ASC") {
      charityEligibleD1Lb.sort(
        (a, b) => (a.charityEval?.charityPriority ?? 4) - (b.charityEval?.charityPriority ?? 4),
      );
    }

    const channelTagCounts = countChannelTags(charityEligibleD1Lb.map((x) => x.channelTags));

    const activeChannelFilters = onlyFree ? nonCheckinChannelFilters : channelFilters;

    const channelFilteredD1Lb = hasAnyChannelFilter(activeChannelFilters)
      ? charityEligibleD1Lb.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, activeChannelFilters))
      : charityEligibleD1Lb;

    let lbSlice: typeof enrichedD1Lb;
    let total: number;
    const totalTruncated =
      needFullScan &&
      (rowsRes.results?.length ?? 0) >= fetchLimit &&
      (cntRow?.cnt ?? 0) > fetchLimit;
    if (needFullScan) {
      total =
        tier === "gateway" && !q && !hasAnyChannelFilter(channelFilters) && !onlyFree
          ? Math.max(channelFilteredD1Lb.length, (cntRow?.cnt ?? 0) - shieldedCount)
          : channelFilteredD1Lb.length;
      lbSlice = channelFilteredD1Lb.slice(offset, offset + pageSize);
    } else {
      lbSlice = channelFilteredD1Lb;
      total = cntRow?.cnt ?? 0;
    }
    const lbRows = lbSlice.map((x) => x.r);
    const missingDomSet = new Set<string>();
    let needClaude = false;
    let needGpt = false;
    let needDs = false;
    for (const r of lbRows) {
      if (r.claude_mon == null) {
        needClaude = true;
        missingDomSet.add(r.domain);
      }
      if (r.gpt_mon == null) {
        needGpt = true;
        missingDomSet.add(r.domain);
      }
      if (r.ds_mon == null) {
        needDs = true;
        missingDomSet.add(r.domain);
      }
    }

    let fallbacks: Record<"claude" | "gpt" | "deepseek", Map<string, LeaderboardSlotQuote>> = {
      claude: new Map(),
      gpt: new Map(),
      deepseek: new Map(),
    };
    if (missingDomSet.size > 0) {
      const targetSlugs: string[] = [
        ...(needClaude ? CLAUDE_FLAGSHIP_SLUGS : []),
        ...(needGpt ? GPT_FLAGSHIP_SLUGS : []),
        ...(needDs ? DS_FLAGSHIP_SLUGS : []),
      ];
      if (targetSlugs.length > 0) {
        const missingDoms = Array.from(missingDomSet);
        const slugSql = targetSlugs.map((s) => `'${s}'`).join(",");
        const domPh = missingDoms.map(() => "?").join(",");
        const fbRes = await db
          .prepare(
            `SELECT q.station_domain, q.model_slug, q.input_cny, q.output_cny, q.monthly_cny
             FROM quotes q
             WHERE q.model_slug IN (${slugSql})
               AND q.lane = 'standard'
               AND q.is_anomaly = 0
               AND q.kind = 'token'
               AND q.station_domain IN (${domPh})
               AND q.monthly_cny IS NOT NULL`,
          )
          .bind(...missingDoms)
          .all<LeaderboardFallbackQuoteRow>();
        fallbacks = selectFlagshipFallbacks(fbRes.results ?? []);
      }
    }

    const maskedRows = await Promise.all(
      lbSlice.map(async ({ r, evSt, dossier, channelTags, charityProof, charityEval }) => {
        const siteToken = await encodeSiteToken(r.domain, c.env);
        const masked = maskDomain(r.domain);
        const effectiveTopup = resolveCorrectedTopupScale(r.topup_price, evSt).effectiveTopupPrice;
        const passport = sanitizePassportForPublic(
          evaluateStationPassport({
            verifLevel: r.verif_level,
            hasModelListing: r.model_count > 0 || r.claude_mon != null || r.gpt_mon != null || r.ds_mon != null,
            uptime30d: r.uptime_30d,
            medianMs: r.median_ms,
            hbStrip: "............",
            hasFree: r.has_free === 1,
            topupPrice: effectiveTopup,
            verifCacheRate: r.verif_cache_rate,
            evidenceStation: evSt,
          }),
        );
        // Display-only identity (row tint / badge). Resolved AFTER SQL ORDER BY + pagination, zero ranking boost.
        const lbGov = resolveStationGovernanceMeta(r.domain, lbPartnerMap);
        return {
          domain: masked,
          siteToken,
          domainMasked: masked,
          name: r.name,
          grade: r.grade,
          score: r.score,
          easyRating: buildEasyRating(r),
          isSelfOperated: lbGov.isSelfOperated,
          isAffiliatePartner: lbGov.isAffiliatePartner,
          partnerTier: lbGov.partnerTier,
          verifLevel: r.verif_level,
          verifTps: r.verif_tps,
          verifTtftMs: r.verif_ttft_ms,
          verifCacheRate: r.verif_cache_rate,
          cacheCoverage: r.cache_coverage,
          uptime30d: r.uptime_30d,
          medianMs: r.median_ms,
          stabilityScore: r.stability_score,
          trafficRank: r.traffic_rank,
          topupPrice: effectiveTopup,
          offPct: r.off_pct,
          modelCount: r.model_count,
          groupCount: r.group_count,
          hasFree: r.has_free === 1,
          hasWebChat: r.has_web_chat === 1,
          hasCaveatGroups: r.has_caveat_groups === 1,
          hasAnthropic: r.has_anthropic === 1,
          dims: (r.dims_compact || "50,50,50,50,50,50,50").split(",").map((x) => Number(x) || 50),
          reviewCount: r.review_count ?? 0,
          reviewAvg: r.review_avg != null ? Math.round(r.review_avg * 10) / 10 : null,
          claude:
            r.claude_mon != null
              ? { mon: r.claude_mon, inCny: r.claude_in, outCny: r.claude_out }
              : (fallbacks.claude.get(r.domain) ?? null),
          gpt:
            r.gpt_mon != null
              ? { mon: r.gpt_mon, inCny: r.gpt_in, outCny: r.gpt_out }
              : (fallbacks.gpt.get(r.domain) ?? null),
          deepseek:
            r.ds_mon != null
              ? { mon: r.ds_mon, inCny: r.ds_in, outCny: r.ds_out }
              : (fallbacks.deepseek.get(r.domain) ?? null),
          channelTags,
          dossier,
          passport,
          freeProof: charityProof
            ? { freeModels: charityProof.freeModels, freeGroups: charityProof.freeGroups }
            : null,
          ...(onlyFree
            ? {
                charityTier: charityEval?.primaryCategory ?? null,
                charityCategories: listCharityCategories(charityEval),
              }
            : {}),
        };
      }),
    );

    return {
      ok: true as const,
      updatedAt: metaRow?.value ?? null,
      tier,
      summary: {
        totalIndexed: indexedRow?.total_indexed ?? summaryRow?.total_stations ?? total,
        gatewayOnlyCount: indexedRow?.gateway_only_cnt ?? 0,
        flaggedCount: indexedRow?.flagged_cnt ?? 0,
        totalStations: summaryRow?.total_stations ?? total,
        verifiedCount: indexedRow?.verified_all_cnt ?? summaryRow?.verified_cnt ?? 0,
        rankedScaleCount: summaryRow?.ranked_scale_cnt ?? 0,
        cacheReadyCount: summaryRow?.cache_ready_cnt ?? 0,
        stableCount: summaryRow?.stable_cnt ?? 0,
      },
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        ...(totalTruncated ? { totalTruncated: true } : {}),
      },
      rows: maskedRows,
      channelTagCounts,
      ...(onlyFree && freeCategoryCounts ? { freeCategoryCounts } : {}),
      ...(onlyFree && freeFamilyCounts ? { freeFamilyCounts } : {}),
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        lowPriceWatchCount: watchDomains.size,
        floorBasis: shieldCtx.policy.marketFloorEnabled ? "market_median" : "none",
      }),
    };
  });
});
