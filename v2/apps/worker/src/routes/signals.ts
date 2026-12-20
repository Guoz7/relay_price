import { Hono } from "hono";
import type { Env } from "../env.js";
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
  queryChangesFromSnapshot,
  queryCompareFromSnapshot,
  queryTrustFromSnapshot,
  sanitizePassportForPublic,
} from "../lib/snapshot.js";
import {
  buildStationDossier,
  evaluateStationPassport,
  loadEvidenceStations,
  resolveCorrectedTopupScale,
  sanitizeDossierForPublic,
} from "../lib/curation.js";
import {
  buildPublicShieldMeta,
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  resolveShieldContext,
} from "../lib/price-shield.js";

export interface PriceChangeRow {
  id: number;
  station_domain: string;
  station_name: string;
  model_slug: string;
  model_name: string;
  change_type: "up" | "down" | "new" | string;
  old_in_cny: number | null;
  new_in_cny: number | null;
  pct_delta: number | null;
  occurred_at: string;
}

function posNum(v: number | null | undefined): number | null {
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
}

function hourBucketKey(occurredAt: string): string {
  const ms = Date.parse(occurredAt);
  if (Number.isFinite(ms)) return String(Math.floor(ms / 3_600_000));
  return occurredAt.slice(0, 13);
}

function occurredMs(occurredAt: string): number {
  const ms = Date.parse(occurredAt);
  return Number.isFinite(ms) ? ms : 0;
}

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

/**
 * Drops invalid empty rows (both old and new price missing or <= 0) and collapses
 * conflicting multi-group changes for the same (station_domain, model_slug, hourBucket)
 * into a single net-change representative row.
 */
export function dedupeAndFilterPriceChanges(rows: PriceChangeRow[]): PriceChangeRow[] {
  const buckets = new Map<string, PriceChangeRow[]>();

  for (const r of rows) {
    const oldVal = posNum(r.old_in_cny);
    const newVal = posNum(r.new_in_cny);
    if (oldVal == null && newVal == null) continue;
    if (r.change_type !== "new" && oldVal != null && newVal != null && Math.abs(newVal - oldVal) <= 1e-9) {
      continue;
    }
    const key = `${r.station_domain}\0${r.model_slug}\0${hourBucketKey(r.occurred_at)}`;
    const list = buckets.get(key);
    const normalized: PriceChangeRow = { ...r, old_in_cny: oldVal, new_in_cny: newVal };
    if (list) list.push(normalized);
    else buckets.set(key, [normalized]);
  }

  const merged: PriceChangeRow[] = [];
  for (const grp of buckets.values()) {
    grp.sort((a, b) => occurredMs(b.occurred_at) - occurredMs(a.occurred_at) || b.id - a.id);
    const head = grp[0]!;
    if (grp.length === 1) {
      merged.push(head);
      continue;
    }

    const pricedDiffs = grp.filter((r) => r.old_in_cny != null && r.new_in_cny != null);
    if (pricedDiffs.length > 0) {
      let sumOld = 0;
      let sumNew = 0;
      for (const r of pricedDiffs) {
        sumOld += r.old_in_cny!;
        sumNew += r.new_in_cny!;
      }
      const avgOld = round6(sumOld / pricedDiffs.length);
      const avgNew = round6(sumNew / pricedDiffs.length);
      if (Math.abs(avgNew - avgOld) <= 1e-9) continue;
      const pctDelta = Math.round(((avgNew - avgOld) / avgOld) * 1000) / 10;
      merged.push({
        ...head,
        change_type: avgNew > avgOld ? "up" : "down",
        old_in_cny: avgOld,
        new_in_cny: avgNew,
        pct_delta: pctDelta === 0 ? 0 : pctDelta,
      });
      continue;
    }

    // Only partial or 'new' rows exist in this bucket: prefer up/down over new, else lowest valid new price.
    const diffRow = grp.find((r) => r.change_type === "up" || r.change_type === "down");
    if (diffRow) {
      merged.push(diffRow);
    } else {
      const sortedNew = [...grp].sort(
        (a, b) => (a.new_in_cny ?? Number.POSITIVE_INFINITY) - (b.new_in_cny ?? Number.POSITIVE_INFINITY),
      );
      merged.push(sortedNew[0]!);
    }
  }

  merged.sort((a, b) => occurredMs(b.occurred_at) - occurredMs(a.occurred_at) || b.id - a.id);
  return merged;
}

export const signalRoutes = new Hono<{ Bindings: Env }>();

signalRoutes.get("/changes", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 180, 1800, async () => {
    const type = (c.req.query("type") || "all").trim();
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const pageSize = Math.min(80, Math.max(15, Number(c.req.query("pageSize") || 30) || 30));
    const snapChanges = await queryChangesFromSnapshot(c.env, type, q, page, pageSize, shieldCtx);
    if (snapChanges) return snapChanges;

    const db = c.env.DB;
    const offset = (page - 1) * pageSize;
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    const rawRes = await db
      .prepare(
        `SELECT id, station_domain, station_name, model_slug, model_name, change_type,
                old_in_cny, new_in_cny, pct_delta, occurred_at
         FROM price_changes
         WHERE (COALESCE(old_in_cny, 0) > 0 OR COALESCE(new_in_cny, 0) > 0)
         ORDER BY occurred_at DESC, id DESC
         LIMIT 5000`,
      )
      .all<PriceChangeRow>();

    let shieldedCount = 0;
    const unshieldedRaw: PriceChangeRow[] = [];
    for (const r of rawRes.results ?? []) {
      if (shieldCtx.active && isDomainInShieldSet(r.station_domain, shieldCtx.policy, globalShield)) {
        shieldedCount++;
        continue;
      }
      unshieldedRaw.push(r);
    }

    const merged = dedupeAndFilterPriceChanges(unshieldedRaw);

    let down = 0;
    let up = 0;
    let nw = 0;
    for (const r of merged) {
      if (r.change_type === "down") down++;
      else if (r.change_type === "up") up++;
      else if (r.change_type === "new") nw++;
    }

    const filtered = merged.filter((r) => {
      if ((type === "up" || type === "down" || type === "new") && r.change_type !== type) return false;
      if (q) {
        return (
          r.station_domain.toLowerCase().includes(q) ||
          r.station_name.toLowerCase().includes(q) ||
          r.model_name.toLowerCase().includes(q) ||
          r.model_slug.toLowerCase().includes(q)
        );
      }
      return true;
    });

    const total = filtered.length;
    const maskedRows = await Promise.all(
      filtered.slice(offset, offset + pageSize).map(async (r) => ({
        ...r,
        station_domain: maskDomain(r.station_domain),
        siteToken: await encodeSiteToken(r.station_domain, c.env),
      })),
    );
    return {
      ok: true as const,
      counts: { down, up, new: nw },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: maskedRows,
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        floorBasis: shieldCtx.policy.marketFloorEnabled ? "market_median" : "none",
      }),
    };
  });
});

signalRoutes.get("/trust", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const tab = (c.req.query("tab") || "verified").trim();
    const kind = (c.req.query("kind") || "all").trim().toLowerCase();
    const pageSize = Math.min(60, Math.max(15, Number(c.req.query("pageSize") || 25) || 25));
    const snapTrust = await queryTrustFromSnapshot(c.env, tab, page, pageSize, shieldCtx, kind);
    if (snapTrust) return snapTrust;

    const db = c.env.DB;
    const offset = (page - 1) * pageSize;
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    let where = "status = 'active' AND is_flagged = 0 AND verif_level IN ('L2+','L4+')";
    let order = "score DESC, COALESCE(traffic_rank, 99999999) ASC";
    if (tab === "flagged") {
      where = "is_flagged = 1";
      order = "CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, updated_at DESC";
    } else if (tab === "free") {
      where = "status = 'active' AND is_flagged = 0 AND has_free = 1";
      order = "score DESC, COALESCE(traffic_rank, 99999999) ASC";
    }

    let total = 0;
    let shieldedCount = 0;
    let verifiedCount = 0;
    let flaggedCount = 0;
    let freeCount = 0;
    let pageRows: Array<Record<string, unknown>> = [];

    if (shieldCtx.active) {
      const [allCountsRes, tabRowsRes] = await Promise.all([
        db
          .prepare(
            `SELECT domain, status, is_flagged, verif_level, has_free
             FROM stations
             WHERE is_flagged = 1 OR (status = 'active' AND is_flagged = 0 AND (verif_level IN ('L2+','L4+') OR has_free = 1))`,
          )
          .all<{ domain: string; status: string; is_flagged: number; verif_level: string; has_free: number }>(),
        db
          .prepare(
            `SELECT domain, name, grade, score, status, is_flagged, flag_reason, uptime_30d, median_ms,
                    hb_strip, traffic_rank, domain_age_days, off_pct, verif_level, verif_tps, verif_ttft_ms,
                    verif_cache_rate, has_free, has_web_chat, model_count, group_count
             FROM stations WHERE ${where}
             ORDER BY ${order}
             LIMIT 5000`,
          )
          .all<Record<string, unknown>>(),
      ]);

      for (const s of allCountsRes.results ?? []) {
        if (isDomainInShieldSet(s.domain, shieldCtx.policy, globalShield)) continue;
        if (s.is_flagged === 1) flaggedCount++;
        if (s.status === "active" && s.is_flagged === 0 && (s.verif_level === "L2+" || s.verif_level === "L4+")) {
          verifiedCount++;
        }
        if (s.status === "active" && s.is_flagged === 0 && s.has_free === 1) {
          freeCount++;
        }
      }

      const kept: Array<Record<string, unknown>> = [];
      for (const r of tabRowsRes.results ?? []) {
        const realDom = String(r.domain || "");
        if (isDomainInShieldSet(realDom, shieldCtx.policy, globalShield)) {
          shieldedCount++;
          continue;
        }
        kept.push(r);
      }
      total = kept.length;
      pageRows = kept.slice(offset, offset + pageSize);
    } else {
      const [counts, cnt, rows] = await Promise.all([
        db
          .prepare(
            `SELECT
               SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND verif_level IN ('L2+','L4+') THEN 1 ELSE 0 END) AS verified_cnt,
               SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_cnt,
               SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND has_free = 1 THEN 1 ELSE 0 END) AS free_cnt
             FROM stations`,
          )
          .first<{ verified_cnt: number; flagged_cnt: number; free_cnt: number }>(),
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
          .all<Record<string, unknown>>(),
      ]);
      verifiedCount = counts?.verified_cnt ?? 0;
      flaggedCount = counts?.flagged_cnt ?? 0;
      freeCount = counts?.free_cnt ?? 0;
      total = cnt?.cnt ?? 0;
      pageRows = rows.results ?? [];
    }

    const maskedRows = await Promise.all(
      pageRows.map(async (r) => {
        const realDom = String(r.domain || "");
        return {
          ...r,
          domain: maskDomain(realDom),
          siteToken: await encodeSiteToken(realDom, c.env),
        };
      }),
    );
    return {
      ok: true as const,
      tab,
      kind: kind || "all",
      counts: {
        verified: verifiedCount,
        flagged: flaggedCount,
        free: freeCount,
      },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: maskedRows,
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        floorBasis: shieldCtx.policy.marketFloorEnabled ? "market_median" : "none",
      }),
    };
  });
});

signalRoutes.get("/compare", async (c) => {
  const raw = (c.req.query("s") || "").trim();
  const rawList = raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

  const resolvedList = await Promise.all(rawList.map((item) => resolveDomainParam(item, c.env)));
  const doms: string[] = [];
  const seen = new Set<string>();
  for (const d of resolvedList) {
    if (!d || seen.has(d)) continue;
    seen.add(d);
    doms.push(d);
    if (doms.length >= 4) break;
  }

  const shieldCtx = await resolveShieldContext(c);
  return cachedOrDirectJson(c, false, 180, 1800, async () => {
    const snapCompare = await queryCompareFromSnapshot(c.env, doms, shieldCtx);
    if (snapCompare) return snapCompare;

    const db = c.env.DB;
    const globalShield = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    let shieldedCount = 0;
    const allowedDoms = shieldCtx.active
      ? doms.filter((d) => {
          if (isDomainInShieldSet(d, shieldCtx.policy, globalShield)) {
            shieldedCount++;
            return false;
          }
          return true;
        })
      : doms;

    if (!allowedDoms.length) {
      return {
        ok: true as const,
        stations: [],
        models: [],
        matrix: {},
        priceShield: buildPublicShieldMeta(shieldCtx, {
          shieldedCount,
          floorBasis: shieldCtx.policy.marketFloorEnabled ? "market_median" : "none",
        }),
      };
    }
    const ph = allowedDoms.map(() => "?").join(",");
    const [stRes, mdlRes, qRes, evidenceStations] = await Promise.all([
      db
        .prepare(
          `SELECT domain, name, grade, score, uptime_30d, median_ms, traffic_rank, domain_age_days,
                  stability_score, off_pct, verif_level, has_free, has_web_chat, has_caveat_groups,
                  model_count, group_count
           FROM stations WHERE domain IN (${ph})`,
        )
        .bind(...allowedDoms)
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
        .bind(...allowedDoms)
        .all<{
          station_domain: string;
          model_slug: string;
          monthly_cny: number | null;
          input_cny: number | null;
          output_cny: number | null;
          savings_pct: number | null;
        }>(),
      loadEvidenceStations(c.env),
    ]);

    const tokenByDom = new Map<string, string>();
    await Promise.all(
      allowedDoms.map(async (d) => {
        tokenByDom.set(d, await encodeSiteToken(d, c.env));
      }),
    );

    const byDom = new Map((stRes.results ?? []).map((s: Record<string, unknown>) => [String(s.domain), s]));
    const orderedStations = allowedDoms
      .map((d) => {
        const s = byDom.get(d);
        if (!s) return null;
        const siteToken = tokenByDom.get(d)!;
        const evSt = evidenceStations.byDomain.get(d.trim().toLowerCase()) ?? null;
        const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), d);
        const topupRaw = typeof s.topup_price === "number" ? s.topup_price : null;
        const passport = sanitizePassportForPublic(
          evaluateStationPassport({
            verifLevel: String(s.verif_level || "L0"),
            hasModelListing: Number(s.model_count || 0) > 0,
            uptime30d: typeof s.uptime_30d === "number" ? s.uptime_30d : null,
            medianMs: typeof s.median_ms === "number" ? s.median_ms : null,
            hbStrip: typeof s.hb_strip === "string" ? s.hb_strip : "............",
            hasFree: Number(s.has_free || 0) === 1,
            topupPrice: resolveCorrectedTopupScale(topupRaw, evSt).effectiveTopupPrice,
            evidenceStation: evSt,
          }),
        );
        return {
          ...s,
          domain: maskDomain(d),
          siteToken,
          channelTags: dossier?.channelTags ?? [],
          dossier,
          passport,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const matrix: Record<string, Record<string, unknown>> = {};
    for (const r of qRes.results ?? []) {
      if (!tokenByDom.has(r.station_domain)) continue;
      if (!matrix[r.model_slug]) matrix[r.model_slug] = {};
      const key = tokenByDom.get(r.station_domain)!;
      matrix[r.model_slug]![key] = {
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
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        floorBasis: shieldCtx.policy.marketFloorEnabled ? "market_median" : "none",
      }),
    };
  });
});
