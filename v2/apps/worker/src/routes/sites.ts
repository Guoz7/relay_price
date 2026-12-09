import { Hono } from "hono";
import { ReviewCreateSchema } from "@relay/shared";
import { cachedJson } from "../cache.js";
import { type Env, safeJsonParse } from "../env.js";
import { authRequiredJson, encodeSiteToken, isAuthenticatedUser, maskDomain, resolveDomainParam } from "../lib/shield.js";
import {
  isD1QuotaError,
  querySiteDetailFromSnapshot,
  querySiteHistoryFromSnapshot,
  querySiteQuotesFromSnapshot,
} from "../lib/snapshot.js";
import { isDomainGloballyShielded, priceShieldedJson, resolveShieldContext } from "../lib/price-shield.js";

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

siteRoutes.get("/sites/:domain", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看站点完整档案、全模型报价与接入引导需先登录账号");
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
  return cachedJson(c, 300, 3600, async () => {
    try {
      const db = c.env.DB;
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
        return { ok: false, error: "station_not_found", domain: maskDomain(dom) };
      }

    const [flagshipQuotes, verifsRes, healthDays, reviewAgg] = await Promise.all([
      db
        .prepare(
          `SELECT q.model_slug, m.canonical, m.display_name, q.group_name,
                  q.input_cny, q.output_cny, q.cache_cny, q.monthly_cny, q.savings_pct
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
          group_name: string;
          input_cny: number | null;
          output_cny: number | null;
          cache_cny: number | null;
          monthly_cny: number | null;
          savings_pct: number | null;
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
    ]);

    const siteToken = await encodeSiteToken(st.domain, c.env);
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
        topupPrice: st.topup_price,
        topupNote: st.topup_note,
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
        groups: safeJsonParse(st.groups_json, []),
        dims: safeJsonParse(st.dims_json, []),
        deepProfile: sanitizeDeepProfile(st.contacts_json),
        serverAddress: null,
        docsUrl: null,
        fetchedAt: st.fetched_at,
      },
      flagshipQuotes: (() => {
        const direct = (flagshipQuotes.results ?? []).map((q) => ({
          modelSlug: q.model_slug,
          canonical: q.canonical,
          displayName: q.display_name,
          groupName: q.group_name,
          inputCny: q.input_cny,
          outputCny: q.output_cny,
          cacheCny: q.cache_cny,
          monthlyCny: q.monthly_cny,
          savingsPct: q.savings_pct,
        }));
        if (direct.length > 0) return direct;
        const synth: typeof direct = [];
        if (st.claude_mon != null) {
          synth.push({
            modelSlug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude 旗舰",
            groupName: "default",
            inputCny: st.claude_in ?? null,
            outputCny: st.claude_out ?? null,
            cacheCny: null,
            monthlyCny: st.claude_mon,
            savingsPct: null,
          });
        }
        if (st.gpt_mon != null) {
          synth.push({
            modelSlug: "gpt-6-astra",
            canonical: "gpt-6-astra",
            displayName: "GPT 旗舰",
            groupName: "default",
            inputCny: st.gpt_in ?? null,
            outputCny: st.gpt_out ?? null,
            cacheCny: null,
            monthlyCny: st.gpt_mon,
            savingsPct: null,
          });
        }
        if (st.ds_mon != null) {
          synth.push({
            modelSlug: "deepseek-v4.1-flash",
            canonical: "deepseek-v4.1-flash",
            displayName: "DeepSeek 旗舰",
            groupName: "default",
            inputCny: st.ds_in ?? null,
            outputCny: st.ds_out ?? null,
            cacheCny: null,
            monthlyCny: st.ds_mon,
            savingsPct: null,
          });
        }
        return synth;
      })(),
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
    };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const snapDetail = await querySiteDetailFromSnapshot(c.env, dom);
        if (snapDetail) return snapDetail;
      }
      throw err;
    }
  });
});

siteRoutes.get("/sites/:domain/quotes", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看站点全模型报价明细需先登录账号");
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
  return cachedJson(c, 300, 3600, async () => {
    const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
    const pageSize = Math.min(100, Math.max(15, Number(c.req.query("pageSize") || 40) || 40));
    try {
      const db = c.env.DB;
      const q = (c.req.query("q") || "").trim().toLowerCase();
      const lane = c.req.query("lane") || "all";
      const group = c.req.query("group") || "all";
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

    const [cnt, rows] = await Promise.all([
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
        .all(),
    ]);

    const total = cnt?.cnt ?? 0;
    return {
      ok: true as const,
      domain: maskDomain(dom),
      siteToken: await encodeSiteToken(dom, c.env),
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: rows.results ?? [],
    };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const snapQuotes = await querySiteQuotesFromSnapshot(c.env, dom, page, pageSize);
        if (snapQuotes) return snapQuotes;
      }
      throw err;
    }
  });
});

siteRoutes.get("/sites/:domain/history", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看站点历史走势与同行对比需先登录账号");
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
  return cachedJson(c, 300, 3600, async () => {
    try {
      const db = c.env.DB;
    const [phRes, peersRes, changesRes] = await Promise.all([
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
          `WITH me AS (SELECT score FROM stations WHERE domain = ?)
           SELECT s.domain, s.name, s.grade, s.score, s.off_pct, s.uptime_30d, s.median_ms,
                  s.domain_age_days, s.stability_score, s.traffic_rank
           FROM stations s, me
           WHERE s.status = 'active' AND s.is_flagged = 0 AND s.domain != ?
             AND s.score BETWEEN me.score - 10 AND me.score + 10
           ORDER BY ABS(s.score - me.score) ASC, COALESCE(s.traffic_rank, 99999999) ASC
           LIMIT 5`,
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
    ]);

    // Group price history by model
    const byModel: Record<string, { modelSlug: string; label: string; points: Array<{ day: string; price: number }> }> = {};
    for (const r of phRes.results ?? []) {
      if (!byModel[r.model_slug]) {
        byModel[r.model_slug] = { modelSlug: r.model_slug, label: r.display_name || r.model_slug, points: [] };
      }
      byModel[r.model_slug]!.points.push({ day: r.day_utc, price: r.input_cny });
    }

    const [siteToken, maskedPeers] = await Promise.all([
      encodeSiteToken(dom, c.env),
      Promise.all(
        (peersRes.results ?? []).map(async (p: Record<string, unknown>) => {
          const realDom = String(p.domain || "");
          return {
            ...p,
            domain: maskDomain(realDom),
            siteToken: await encodeSiteToken(realDom, c.env),
          };
        }),
      ),
    ]);

    return {
      ok: true as const,
      domain: maskDomain(dom),
      siteToken,
      priceSeries: Object.values(byModel),
      peers: maskedPeers,
      recentChanges: changesRes.results ?? [],
    };
    } catch (err) {
      if (isD1QuotaError(err)) {
        const snapHist = await querySiteHistoryFromSnapshot(c.env, dom);
        if (snapHist) return snapHist;
      }
      throw err;
    }
  });
});

siteRoutes.get("/sites/:domain/reviews", async (c) => {
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看站内用户真实评价需先登录账号");
  }
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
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
