import { Hono } from "hono";
import { type Env, timingSafeEqual } from "../env.js";
import { buildBrandKeySql } from "./market.js";

export const adminRoutes = new Hono<{ Bindings: Env }>();

const VALID_STATUSES = new Set(["active", "gateway", "hidden", "closed", "unreachable"]);
const VALID_VERIF_LEVELS = new Set(["L0", "L2+", "L2!", "L4+"]);

async function bumpDataVersion(db: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  const ver = nowIso.replace(/[-:.]/g, "").slice(0, 17) + "Z";
  await db
    .prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('data_version', ?, ?)")
    .bind(ver, nowIso)
    .run();
}

adminRoutes.use("/admin/*", async (c, next) => {
  const secret = (c.env.ADMIN_SECRET || c.env.INGEST_SECRET || "").trim();
  if (!secret) {
    return c.json({ ok: false, error: "admin_secret_not_configured" }, 503);
  }
  const authHeader = c.req.header("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m?.[1] || !(await timingSafeEqual(m[1].trim(), secret))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  c.header("Cache-Control", "no-store");
  await next();
});

adminRoutes.get("/admin/overview", async (c) => {
  const db = c.env.DB;
  const [stRow, mdlRow, anomRow, govRow, metaRes] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_indexed,
           SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND (claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL) THEN 1 ELSE 0 END) AS priced_active,
           SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND claude_mon IS NULL AND gpt_mon IS NULL AND ds_mon IS NULL THEN 1 ELSE 0 END) AS gateway_only,
           SUM(CASE WHEN status NOT IN ('active', 'gateway') THEN 1 ELSE 0 END) AS closed_or_hidden,
           SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_count,
           SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_count
         FROM stations`,
      )
      .first<{
        total_indexed: number;
        priced_active: number;
        gateway_only: number;
        closed_or_hidden: number;
        flagged_count: number;
        verified_count: number;
      }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM models WHERE station_count > 0").first<{ cnt: number }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM quotes WHERE is_anomaly = 1").first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS governance_overrides,
           SUM(CASE WHEN brand_cluster = '__UNBOUND__' THEN 1 ELSE 0 END) AS unbound_mirrors
         FROM station_governance`,
      )
      .first<{ governance_overrides: number; unbound_mirrors: number }>()
      .catch(() => ({ governance_overrides: 0, unbound_mirrors: 0 })),
    db
      .prepare("SELECT key, value FROM meta WHERE key IN ('last_ingest_at', 'data_version')")
      .all<{ key: string; value: string }>(),
  ]);

  const metaMap = new Map((metaRes.results ?? []).map((r) => [r.key, r.value]));
  return c.json({
    ok: true as const,
    counts: {
      totalIndexed: stRow?.total_indexed ?? 0,
      pricedActive: stRow?.priced_active ?? 0,
      gatewayOnly: stRow?.gateway_only ?? 0,
      closedOrHidden: stRow?.closed_or_hidden ?? 0,
      flaggedCount: stRow?.flagged_count ?? 0,
      verifiedCount: stRow?.verified_count ?? 0,
      totalModels: mdlRow?.cnt ?? 0,
      anomalyQuotes: anomRow?.cnt ?? 0,
      governanceOverrides: govRow?.governance_overrides ?? 0,
      unboundMirrors: govRow?.unbound_mirrors ?? 0,
    },
    lastIngestAt: metaMap.get("last_ingest_at") ?? null,
    dataVersion: metaMap.get("data_version") ?? null,
  });
});

adminRoutes.get("/admin/stations", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const tier = (c.req.query("tier") || "all").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(c.req.query("pageSize") || 30) || 30));
  const offset = (page - 1) * pageSize;

  const where: string[] = [];
  const params: unknown[] = [];

  if (tier === "priced") {
    where.push(
      "s.status = 'active'",
      "s.is_flagged = 0",
      "(s.claude_mon IS NOT NULL OR s.gpt_mon IS NOT NULL OR s.ds_mon IS NOT NULL)",
    );
  } else if (tier === "gateway") {
    where.push(
      "s.status IN ('active', 'gateway')",
      "s.is_flagged = 0",
      "s.claude_mon IS NULL",
      "s.gpt_mon IS NULL",
      "s.ds_mon IS NULL",
    );
  } else if (tier === "closed") {
    where.push("s.status NOT IN ('active', 'gateway')");
  } else if (tier === "flagged") {
    where.push("s.is_flagged = 1");
  } else if (tier === "overridden") {
    where.push("g.domain IS NOT NULL");
  } else if (tier === "unbound") {
    where.push("g.brand_cluster = '__UNBOUND__'");
  }

  if (q) {
    const like = `%${q}%`;
    where.push(
      "(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ? OR LOWER(COALESCE(g.brand_cluster, '')) LIKE ? OR LOWER(COALESCE(g.admin_note, '')) LIKE ?)",
    );
    params.push(like, like, like, like);
  }

  const wSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const orderSql =
    tier === "overridden" || tier === "unbound"
      ? "g.updated_at DESC, s.domain ASC"
      : "s.score DESC, s.model_count DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC";

  const [cntRow, rowsRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM stations s LEFT JOIN station_governance g ON g.domain = s.domain ${wSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           s.domain, s.name, s.status, s.grade, s.score, s.is_flagged, s.flag_reason,
           s.verif_level, s.topup_price, s.model_count, s.group_count, s.uptime_30d,
           s.median_ms, s.claude_mon, s.gpt_mon, s.ds_mon,
           g.override_status, g.override_flagged, g.override_flag_reason,
           g.override_topup_price, g.override_verif_level, g.brand_cluster,
           g.admin_note, g.updated_at AS gov_updated_at
         FROM stations s
         LEFT JOIN station_governance g ON g.domain = s.domain
         ${wSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all(),
  ]);

  const total = cntRow?.cnt ?? 0;
  return c.json({
    ok: true as const,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: rowsRes.results ?? [],
  });
});

interface GovRow {
  domain: string;
  override_status: string | null;
  override_flagged: number | null;
  override_flag_reason: string | null;
  override_topup_price: number | null;
  override_verif_level: string | null;
  brand_cluster: string | null;
  admin_note: string | null;
}

adminRoutes.patch("/admin/stations/:domain", async (c) => {
  const domain = decodeURIComponent(c.req.param("domain")).trim().toLowerCase();
  if (!domain) return c.json({ ok: false, error: "invalid_domain" }, 400);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const st = await db
    .prepare("SELECT domain, status, is_flagged, flag_reason, topup_price, verif_level FROM stations WHERE domain = ? LIMIT 1")
    .bind(domain)
    .first<{
      domain: string;
      status: string;
      is_flagged: number;
      flag_reason: string | null;
      topup_price: number | null;
      verif_level: string;
    }>();
  if (!st) {
    return c.json({ ok: false, error: "station_not_found", domain }, 404);
  }

  const prevGov = await db
    .prepare(
      `SELECT domain, override_status, override_flagged, override_flag_reason,
              override_topup_price, override_verif_level, brand_cluster, admin_note
       FROM station_governance WHERE domain = ? LIMIT 1`,
    )
    .bind(domain)
    .first<GovRow>();

  let nextOvStatus = prevGov?.override_status ?? null;
  let nextOvFlagged = prevGov?.override_flagged ?? null;
  let nextOvReason = prevGov?.override_flag_reason ?? null;
  let nextOvTopup = prevGov?.override_topup_price ?? null;
  let nextOvVerif = prevGov?.override_verif_level ?? null;
  let nextCluster = prevGov?.brand_cluster ?? null;
  let nextNote = prevGov?.admin_note ?? null;

  let stStatus = st.status;
  let stFlagged = st.is_flagged;
  let stReason = st.flag_reason;
  let stTopup = st.topup_price;
  let stVerif = st.verif_level;

  if ("status" in body && body.status !== undefined) {
    if (body.status === null || body.status === "") {
      nextOvStatus = null;
    } else {
      const s = String(body.status).trim().toLowerCase();
      if (!VALID_STATUSES.has(s)) {
        return c.json({ ok: false, error: "invalid_status" }, 400);
      }
      nextOvStatus = s;
      stStatus = s;
    }
  }

  if ("isFlagged" in body && body.isFlagged !== undefined) {
    if (body.isFlagged === null) {
      nextOvFlagged = null;
    } else if (typeof body.isFlagged === "boolean") {
      nextOvFlagged = body.isFlagged ? 1 : 0;
      stFlagged = nextOvFlagged;
    } else {
      return c.json({ ok: false, error: "invalid_isFlagged" }, 400);
    }
  }

  if ("flagReason" in body && body.flagReason !== undefined) {
    if (body.flagReason === null || String(body.flagReason).trim() === "") {
      nextOvReason = null;
      stReason = null;
    } else {
      const r = String(body.flagReason).trim().slice(0, 200);
      nextOvReason = r;
      stReason = r;
    }
  }

  if ("topupPrice" in body && body.topupPrice !== undefined) {
    if (body.topupPrice === null || body.topupPrice === "") {
      nextOvTopup = null;
    } else {
      const n = Number(body.topupPrice);
      if (!Number.isFinite(n) || n <= 0 || n > 100) {
        return c.json({ ok: false, error: "invalid_topupPrice" }, 400);
      }
      const rounded = Math.round(n * 1000) / 1000;
      nextOvTopup = rounded;
      stTopup = rounded;
    }
  }

  if ("verifLevel" in body && body.verifLevel !== undefined) {
    if (body.verifLevel === null || String(body.verifLevel).trim() === "") {
      nextOvVerif = null;
    } else {
      const v = String(body.verifLevel).trim();
      if (!VALID_VERIF_LEVELS.has(v)) {
        return c.json({ ok: false, error: "invalid_verifLevel" }, 400);
      }
      nextOvVerif = v;
      stVerif = v;
    }
  }

  if ("brandCluster" in body && body.brandCluster !== undefined) {
    if (body.brandCluster === null || String(body.brandCluster).trim() === "") {
      nextCluster = null;
    } else {
      const bc = String(body.brandCluster).trim().slice(0, 64);
      nextCluster = bc === "__UNBOUND__" ? "__UNBOUND__" : bc;
    }
  }

  if ("adminNote" in body && body.adminNote !== undefined) {
    if (body.adminNote === null || String(body.adminNote).trim() === "") {
      nextNote = null;
    } else {
      nextNote = String(body.adminNote).trim().slice(0, 400);
    }
  }

  const nowIso = new Date().toISOString();
  const hasAnyOverride =
    nextOvStatus !== null ||
    nextOvFlagged !== null ||
    nextOvReason !== null ||
    nextOvTopup !== null ||
    nextOvVerif !== null ||
    nextCluster !== null ||
    nextNote !== null;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE stations
         SET status = ?, is_flagged = ?, flag_reason = ?, topup_price = ?, verif_level = ?, updated_at = ?
         WHERE domain = ?`,
      )
      .bind(stStatus, stFlagged, stReason, stTopup, stVerif, nowIso, domain),
  ];

  if (hasAnyOverride) {
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO station_governance (
             domain, override_status, override_flagged, override_flag_reason,
             override_topup_price, override_verif_level, brand_cluster, admin_note, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(domain, nextOvStatus, nextOvFlagged, nextOvReason, nextOvTopup, nextOvVerif, nextCluster, nextNote, nowIso),
    );
  } else {
    stmts.push(db.prepare("DELETE FROM station_governance WHERE domain = ?").bind(domain));
  }

  await db.batch(stmts);
  await bumpDataVersion(db);
  return c.json({ ok: true as const, domain });
});

adminRoutes.delete("/admin/stations/:domain/override", async (c) => {
  const domain = decodeURIComponent(c.req.param("domain")).trim().toLowerCase();
  if (!domain) return c.json({ ok: false, error: "invalid_domain" }, 400);
  await c.env.DB.prepare("DELETE FROM station_governance WHERE domain = ?").bind(domain).run();
  await bumpDataVersion(c.env.DB);
  return c.json({ ok: true as const, domain });
});

interface ClusterRowDb {
  domain: string;
  name: string;
  score: number;
  status: string;
  is_flagged: number;
  model_count: number;
  brand_cluster: string | null;
  cluster_key: string;
  cluster_size: number;
}

adminRoutes.get("/admin/clusters", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const brandKeySql = buildBrandKeySql("s", "g");

  const res = await db
    .prepare(
      `WITH clustered AS (
         SELECT
           s.domain, s.name, s.score, s.status, s.is_flagged, s.model_count,
           g.brand_cluster,
           ${brandKeySql} AS cluster_key
         FROM stations s
         LEFT JOIN station_governance g ON g.domain = s.domain
         WHERE s.status IN ('active', 'gateway') OR g.domain IS NOT NULL
       ),
       cluster_sizes AS (
         SELECT cluster_key, COUNT(*) AS cnt
         FROM clustered
         GROUP BY cluster_key
       )
       SELECT
         c.domain, c.name, c.score, c.status, c.is_flagged, c.model_count,
         c.brand_cluster, c.cluster_key, cs.cnt AS cluster_size
       FROM clustered c
       JOIN cluster_sizes cs ON cs.cluster_key = c.cluster_key
       WHERE cs.cnt >= 2 OR c.brand_cluster = '__UNBOUND__'
       ORDER BY
         CASE WHEN c.brand_cluster = '__UNBOUND__' THEN 1 ELSE 0 END ASC,
         cs.cnt DESC, c.cluster_key ASC, c.score DESC, c.domain ASC`,
    )
    .all<ClusterRowDb>();

  interface ClusterDomainItem {
    domain: string;
    name: string;
    score: number;
    status: string;
    isFlagged: boolean;
    modelCount: number;
    brandCluster: string | null;
  }

  const groupMap = new Map<
    string,
    {
      clusterKey: string;
      displayBrand: string;
      domains: ClusterDomainItem[];
    }
  >();
  const unboundDomains: ClusterDomainItem[] = [];

  for (const r of res.results ?? []) {
    const item: ClusterDomainItem = {
      domain: r.domain,
      name: r.name,
      score: r.score,
      status: r.status,
      isFlagged: r.is_flagged === 1,
      modelCount: r.model_count,
      brandCluster: r.brand_cluster,
    };
    if (r.brand_cluster === "__UNBOUND__") {
      unboundDomains.push(item);
      continue;
    }
    let grp = groupMap.get(r.cluster_key);
    if (!grp) {
      const displayBrand =
        r.brand_cluster && r.brand_cluster.trim()
          ? r.brand_cluster.trim()
          : r.name.trim() || r.cluster_key.replace(/^b:/, "");
      grp = { clusterKey: r.cluster_key, displayBrand, domains: [] };
      groupMap.set(r.cluster_key, grp);
    }
    grp.domains.push(item);
  }

  const clusters: Array<{
    clusterKey: string;
    displayBrand: string;
    count: number;
    domains: ClusterDomainItem[];
  }> = [];

  for (const grp of groupMap.values()) {
    if (grp.domains.length < 2) continue;
    if (q) {
      const matchesGroup =
        grp.displayBrand.toLowerCase().includes(q) ||
        grp.clusterKey.toLowerCase().includes(q) ||
        grp.domains.some((d) => d.domain.toLowerCase().includes(q) || d.name.toLowerCase().includes(q));
      if (!matchesGroup) continue;
    }
    clusters.push({
      clusterKey: grp.clusterKey,
      displayBrand: grp.displayBrand,
      count: grp.domains.length,
      domains: grp.domains,
    });
  }

  clusters.sort((a, b) => b.count - a.count || a.displayBrand.localeCompare(b.displayBrand));

  const filteredUnbound = q
    ? unboundDomains.filter(
        (d) => d.domain.toLowerCase().includes(q) || d.name.toLowerCase().includes(q) || "__unbound__".includes(q),
      )
    : unboundDomains;

  if (filteredUnbound.length > 0) {
    clusters.unshift({
      clusterKey: "__UNBOUND__",
      displayBrand: "已手动解绑（独立站点）",
      count: filteredUnbound.length,
      domains: filteredUnbound,
    });
  }

  return c.json({ ok: true as const, clusters: clusters.slice(0, 200) });
});

adminRoutes.get("/admin/anomalies", async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(c.req.query("pageSize") || 30) || 30));
  const offset = (page - 1) * pageSize;

  const where: string[] = ["q.is_anomaly = 1"];
  const params: unknown[] = [];
  if (q) {
    const like = `%${q}%`;
    where.push("(LOWER(q.station_domain) LIKE ? OR LOWER(COALESCE(s.name, '')) LIKE ? OR LOWER(q.model_slug) LIKE ?)");
    params.push(like, like, like);
  }
  const wSql = where.join(" AND ");

  const [cntRow, rowsRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM quotes q LEFT JOIN stations s ON s.domain = q.station_domain WHERE ${wSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT q.station_domain, COALESCE(s.name, q.station_domain) AS station_name,
                q.model_slug, q.group_name, q.lane, q.kind,
                q.input_cny, q.output_cny, q.monthly_cny, q.is_anomaly
         FROM quotes q
         LEFT JOIN stations s ON s.domain = q.station_domain
         WHERE ${wSql}
         ORDER BY q.station_domain ASC, q.model_slug ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, pageSize, offset)
      .all(),
  ]);

  const total = cntRow?.cnt ?? 0;
  return c.json({
    ok: true as const,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: rowsRes.results ?? [],
  });
});

adminRoutes.patch("/admin/quotes/anomaly", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    stationDomain?: string;
    modelSlug?: string;
    groupName?: string;
    lane?: string;
    isAnomaly?: boolean;
  } | null;

  if (
    !body ||
    !body.stationDomain ||
    !body.modelSlug ||
    !body.groupName ||
    !body.lane ||
    typeof body.isAnomaly !== "boolean"
  ) {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const res = await db
    .prepare(
      `UPDATE quotes
       SET is_anomaly = ?
       WHERE station_domain = ? AND model_slug = ? AND lane = ? AND group_name = ?`,
    )
    .bind(
      body.isAnomaly ? 1 : 0,
      String(body.stationDomain).trim().toLowerCase(),
      String(body.modelSlug).trim(),
      String(body.lane).trim(),
      String(body.groupName),
    )
    .run();

  if (!res.meta.changes) {
    return c.json({ ok: false, error: "quote_not_found" }, 404);
  }

  await bumpDataVersion(db);
  return c.json({ ok: true as const });
});
