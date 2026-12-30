import { z } from "zod";
import { Hono } from "hono";
import { type Env, timingSafeEqual } from "../env.js";

export const ingestRoutes = new Hono<{ Bindings: Env }>();

// Wire tuples match tools/ingest_d1.py. The two JSON cells have closed schemas too.
const unsafe = /sk-|bearer\s+|access[_-]?token|refresh[_-]?token|api[_-]?key|password|cookie|@|\btoken\b\s*[:=]|eyJ[\w-]+\.[\w-]+\.|[a-z0-9_-]{48,}/i;
const label = z.string().trim().max(160).refine(s => !unsafe.test(s));
const required = label.refine(Boolean);
const domain = z.string().max(253).regex(/^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/);
const num = z.number().finite();
const metric = num.nullable();
const bit = z.union([z.literal(0), z.literal(1)]);
const timestamp = z.string().datetime({ offset: true }).transform(s => new Date(s).toISOString());
const eventLabel = z.union([num, label]);
const point = z.object({
  status: eventLabel, ts: eventLabel, time: eventLabel, timestamp: eventLabel, checked_at: eventLabel,
  latency_ms: num, ping_latency_ms: num, availability: num, availability_7d: num, availability_24h: num,
  primary_latency_ms: num, primary_ping_latency_ms: num, error_rate: num, cache_rate: num, uptime: num, samples: num,
}).partial().strict();

function jsonCell(schema: z.ZodTypeAny) {
  return z.string().max(100_000).transform((s, ctx) => {
    try {
      return JSON.stringify(schema.parse(JSON.parse(s)));
    } catch {
      ctx.addIssue({ code: "custom", message: "invalid public JSON" });
      return z.NEVER;
    }
  });
}

const observations = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("postlogin_l1"),
    rows: z.array(z.tuple([domain, required, z.literal("site_self_monitor"), metric, metric, bit.nullable(),
      jsonCell(z.array(label)), label.nullable(), timestamp])).default([]),
    monitors: z.array(z.tuple([domain, required, label.nullable(), required, metric, metric, metric, metric,
      jsonCell(z.array(z.union([num, point])).max(168)), timestamp, metric, label.nullable(), metric])).default([]),
  }).strict(),
  z.object({
    kind: z.literal("spot_verifications"),
    rows: z.array(z.tuple([domain, label, label, required, z.union([timestamp, z.literal("")]), z.literal("L3"), metric, metric,
      metric, metric, bit.nullable(), bit.nullable()])),
  }).strict(),
  z.object({
    kind: z.literal("procurement_ledger"),
    rows: z.array(z.tuple([required, domain, required, label, required, z.enum(["L0","L1","L2","L3","L4"]),
      bit, bit, metric, required, timestamp]).refine(r => r[5] !== "L4" || (r[6] === 1 && r[7] === 1))),
  }).strict(),
]);

// Identifiers come exclusively from the constants below. Replayed and older shards are no-ops.
function upsert(db: D1Database, table: string, columns: string, keyCount: number, stamp?: string) {
  const cols = columns.split(" ");
  const keys = cols.slice(0, keyCount).join(",");
  const updates = cols.slice(keyCount).map(k => `${k}=excluded.${k}`).join(",");
  const action = stamp ? `UPDATE SET ${updates} WHERE excluded.${stamp}>${table}.${stamp}` : "NOTHING";
  return db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})
    ON CONFLICT (${keys}) DO ${action}`);
}

async function authorizeIngest(authHeader: string | undefined, secret: string | undefined): Promise<boolean> {
  if (!secret || !authHeader) return false;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m?.[1]) return false;
  return timingSafeEqual(m[1], secret);
}

ingestRoutes.get("/internal/hashes", async (c) => {
  if (!(await authorizeIngest(c.req.header("authorization"), c.env.INGEST_SECRET))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  const res = await c.env.DB.prepare("SELECT domain, price_hash FROM stations WHERE price_hash != ''").all<{
    domain: string;
    price_hash: string;
  }>();
  const hashes: Record<string, string> = {};
  for (const r of res.results ?? []) hashes[r.domain] = r.price_hash;
  return c.json({ ok: true, count: Object.keys(hashes).length, hashes });
});

ingestRoutes.get("/internal/state", async (c) => {
  if (!(await authorizeIngest(c.req.header("authorization"), c.env.INGEST_SECRET))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  const [stRes, mdlRes] = await Promise.all([
    c.env.DB.prepare("SELECT domain, price_hash FROM stations").all<{
      domain: string;
      price_hash: string;
    }>(),
    c.env.DB.prepare("SELECT slug FROM models WHERE station_count > 0").all<{ slug: string }>(),
  ]);
  const hashes: Record<string, string> = {};
  const stations: string[] = [];
  for (const r of stRes.results ?? []) {
    stations.push(r.domain);
    if (r.price_hash) hashes[r.domain] = r.price_hash;
  }
  const modelsGt0 = (mdlRes.results ?? []).map((r) => r.slug);
  return c.json({ ok: true, hashes, stations, modelsGt0 });
});

ingestRoutes.post("/internal/ingest", async (c) => {
  if (!(await authorizeIngest(c.req.header("authorization"), c.env.INGEST_SECRET))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.kind !== "string") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [];

  if (["postlogin_l1", "spot_verifications", "procurement_ledger"].includes(body.kind)) {
    const parsed = observations.safeParse(body);
    if (!parsed.success || unsafe.test(JSON.stringify(body))) {
      return c.json({ ok: false, error: "invalid_observations" }, 400);
    }
    const data = parsed.data;
    if (data.kind === "postlogin_l1") {
      const station = upsert(db, "station_postlogin_l1",
        "domain auth_state source_type concurrency usd_to_cny_rate balance_visible logged_in_groups_json shard_id observed_at", 1, "observed_at");
      const monitor = upsert(db, "channel_monitors",
        "domain channel_name primary_model scope availability_24h availability_7d primary_latency_ms ping_latency_ms timeline_json observed_at uptime status cache_rate", 2, "observed_at");
      for (const row of data.rows) stmts.push(station.bind(...row));
      for (const row of data.monitors) stmts.push(monitor.bind(...row));
    } else if (data.kind === "spot_verifications") {
      const spot = upsert(db, "spot_verifications",
        "domain group_name model_slug source_kind observed_at tier iq_score authenticity_score reasoning_tokens ttft_ms ok passed", 5);
      for (const row of data.rows) stmts.push(spot.bind(...row));
    } else {
      const ledger = upsert(db, "procurement_ledger",
        "run_id domain model_slug group_name stage tier samples_20plus_ok receipt_tri_match_ok effective_cny_rate status updated_at", 4, "updated_at");
      for (const row of data.rows) stmts.push(ledger.bind(...row));
    }
    if (!stmts.length || stmts.length > 200) return c.json({ ok: false, error: "invalid_batch_size" }, 400);
  } else if (body.kind === "models" && Array.isArray(body.rows)) {
    const q = db.prepare(
      `INSERT OR REPLACE INTO models (
        slug, canonical, display_name, family, is_flagship, flagship_order,
        official_in_cny, official_out_cny, official_cache_cny,
        station_count, median_monthly_cny, cheapest_monthly_cny,
        cheapest_domain, recommended_domain, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of body.rows as unknown[][]) stmts.push(q.bind(...r));
  } else if (body.kind === "stations_delta") {
    const clearHashQ = db.prepare("UPDATE stations SET price_hash = '' WHERE domain = ?");
    const stQ = db.prepare(
      `INSERT OR REPLACE INTO stations (
        domain, name, score, grade, stage, status, is_flagged, flag_reason,
        uptime_30d, median_ms, p90_ms, hb_strip, traffic_rank, domain_age_days,
        stability_score, off_pct, cheaper_pct, topup_price,
        verif_level, verif_tps, verif_ttft_ms, verif_cache_rate,
        model_count, group_count, has_free, has_web_chat, has_caveat_groups,
        has_anthropic, cache_coverage, claude_mon, claude_in, claude_out, gpt_mon, gpt_in, gpt_out,
        ds_mon, ds_in, ds_out,
        dims_compact, price_hash, fetched_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const detQ = db.prepare(
      `INSERT OR REPLACE INTO station_details (
        domain, topup_note, endpoints_json, tags_json, groups_json, dims_json, contacts_json, server_address, docs_url
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    const delQ = db.prepare("DELETE FROM quotes WHERE station_domain = ?");
    const insQ = db.prepare(
      `INSERT OR REPLACE INTO quotes (
        station_domain, model_slug, lane, group_name, group_ratio, kind,
        input_cny, output_cny, cache_cny, call_cny, monthly_cny, savings_pct,
        is_free, is_anomaly
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );

    // Group per domain so quotes DELETE + INSERT + stations(price_hash) commit atomically per domain,
    // never splitting a normal domain across separate db.batch() calls; mega-domains clear price_hash
    // first and commit the new price_hash in the final statement so interrupted runs self-heal on retry.
    const stByDom = new Map<string, unknown[]>();
    for (const r of (body.stations as unknown[][]) || []) {
      const dom = String(r?.[0] || "");
      if (dom) stByDom.set(dom, r);
    }
    const detByDom = new Map<string, unknown[]>();
    for (const r of (body.stationDetails as unknown[][]) || []) {
      const dom = String(r?.[0] || "");
      if (dom) detByDom.set(dom, r);
    }
    const changedSet = new Set<string>(
      ((body.changedDomains as string[]) || []).filter((x): x is string => typeof x === "string" && x.length > 0),
    );
    const quotesByDom = new Map<string, unknown[][]>();
    for (const r of (body.quotes as unknown[][]) || []) {
      const dom = String(r?.[0] || "");
      if (!dom) continue;
      let list = quotesByDom.get(dom);
      if (!list) {
        list = [];
        quotesByDom.set(dom, list);
      }
      list.push(r);
    }

    const allDoms = new Set<string>([...stByDom.keys(), ...detByDom.keys(), ...changedSet, ...quotesByDom.keys()]);
    let executed = 0;
    let pending: D1PreparedStatement[] = [];
    const flushPending = async () => {
      if (pending.length === 0) return;
      await db.batch(pending);
      executed += pending.length;
      pending = [];
    };

    for (const dom of allDoms) {
      const domStmts: D1PreparedStatement[] = [];
      const hasQuoteSwap = changedSet.has(dom) || quotesByDom.has(dom);
      if (hasQuoteSwap) {
        domStmts.push(clearHashQ.bind(dom));
        domStmts.push(delQ.bind(dom));
        for (const qr of quotesByDom.get(dom) || []) domStmts.push(insQ.bind(...qr));
      }
      const stRow = stByDom.get(dom);
      if (stRow) domStmts.push(stQ.bind(...stRow));
      const detRow = detByDom.get(dom);
      if (detRow) domStmts.push(detQ.bind(...detRow));

      if (domStmts.length > 200) {
        await flushPending();
        for (let i = 0; i < domStmts.length; i += 200) {
          const chunk = domStmts.slice(i, i + 200);
          await db.batch(chunk);
          executed += chunk.length;
        }
      } else {
        if (pending.length > 0 && pending.length + domStmts.length > 200) {
          await flushPending();
        }
        pending.push(...domStmts);
      }
    }
    await flushPending();
    return c.json({ ok: true, kind: body.kind, executed });
  } else if (body.kind === "health" && Array.isArray(body.rows)) {
    const q = db.prepare(
      `INSERT OR REPLACE INTO station_daily_health (
        station_domain, day_utc, checks_ok, checks_total, p50_ms, p90_ms, ticks_json
      ) VALUES (?,?,?,?,?,?,?)`,
    );
    for (const r of body.rows as unknown[][]) stmts.push(q.bind(...r));
  } else if (body.kind === "price_history" && Array.isArray(body.rows)) {
    const q = db.prepare(
      `INSERT OR REPLACE INTO station_price_history (
        station_domain, model_slug, day_utc, input_cny, peer_avg_cny
      ) VALUES (?,?,?,?,?)`,
    );
    for (const r of body.rows as unknown[][]) stmts.push(q.bind(...r));
  } else if (body.kind === "signals") {
    const nowIso = String(body.generatedAt || new Date().toISOString());
    const ver = nowIso.replace(/[-:]/g, "").slice(0, 15) + "Z";
    const changes = (body.changes as unknown[][]) || [];
    const verifs = (body.verifications as unknown[][]) || [];

    // Zero-empty-window swap: capture current max IDs, insert all new rows first,
    // and only delete prior rows + advance meta in one final atomic batch after all inserts succeed.
    const [maxChRow, maxVrRow] = await Promise.all([
      db.prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM price_changes").first<{ max_id: number }>(),
      db.prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM verifications").first<{ max_id: number }>(),
    ]);
    const prevMaxCh = Number(maxChRow?.max_id ?? 0);
    const prevMaxVr = Number(maxVrRow?.max_id ?? 0);

    const chQ = db.prepare(
      `INSERT INTO price_changes (
        station_domain, station_name, model_slug, model_name, change_type,
        old_in_cny, new_in_cny, pct_delta, occurred_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    const vrQ = db.prepare(
      `INSERT INTO verifications (
        station_domain, model_slug, tier, verdict, uptime_24h, ttft_ms, tps,
        cache_hit_rate, tool_pass_rate, iq_passed, iq_total,
        source_name, summary, proof_url, verified_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );

    const insertStmts: D1PreparedStatement[] = [];
    for (const r of changes) insertStmts.push(chQ.bind(...r));
    for (const r of verifs) insertStmts.push(vrQ.bind(...r));

    const finalizeStmts: D1PreparedStatement[] = [
      db.prepare("DELETE FROM price_changes WHERE id <= ?").bind(prevMaxCh),
      db.prepare("DELETE FROM verifications WHERE id <= ?").bind(prevMaxVr),
      db.prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('data_version', ?, ?)").bind(ver, nowIso),
      db.prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('last_ingest_at', ?, ?)").bind(nowIso, nowIso),
    ];

    let executed = 0;
    if (insertStmts.length + finalizeStmts.length <= 200) {
      await db.batch([...insertStmts, ...finalizeStmts]);
      executed = insertStmts.length + finalizeStmts.length;
    } else {
      for (let i = 0; i < insertStmts.length; i += 200) {
        const chunk = insertStmts.slice(i, i + 200);
        await db.batch(chunk);
        executed += chunk.length;
      }
      await db.batch(finalizeStmts);
      executed += finalizeStmts.length;
    }
    return c.json({ ok: true, kind: body.kind, executed });
  } else if (body.kind === "reconcile") {
    const pruneDomains = Array.isArray(body.pruneDomains)
      ? (body.pruneDomains as unknown[]).filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 80)
      : [];
    const zeroModelSlugs = Array.isArray(body.zeroModelSlugs)
      ? (body.zeroModelSlugs as unknown[]).filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 80)
      : [];
    if (pruneDomains.length > 0) {
      const ph = pruneDomains.map(() => "?").join(",");
      stmts.push(
        db.prepare(`DELETE FROM quotes WHERE station_domain IN (${ph})`).bind(...pruneDomains),
        db
          .prepare(
            `UPDATE stations
             SET status = 'closed', model_count = 0, claude_mon = NULL, claude_in = NULL, claude_out = NULL,
                 gpt_mon = NULL, gpt_in = NULL, gpt_out = NULL, ds_mon = NULL, ds_in = NULL, ds_out = NULL, price_hash = ''
             WHERE domain IN (${ph}) AND domain IN (SELECT domain FROM station_governance)`,
          )
          .bind(...pruneDomains),
        db
          .prepare(
            `DELETE FROM station_details
             WHERE domain IN (${ph}) AND domain NOT IN (SELECT domain FROM station_governance)`,
          )
          .bind(...pruneDomains),
        db
          .prepare(
            `DELETE FROM stations
             WHERE domain IN (${ph}) AND domain NOT IN (SELECT domain FROM station_governance)`,
          )
          .bind(...pruneDomains),
      );
    }
    if (zeroModelSlugs.length > 0) {
      const ph = zeroModelSlugs.map(() => "?").join(",");
      stmts.push(
        db
          .prepare(
            `UPDATE models
             SET station_count = 0, median_monthly_cny = NULL, cheapest_monthly_cny = NULL,
                 cheapest_domain = NULL, recommended_domain = NULL
             WHERE slug IN (${ph})`,
          )
          .bind(...zeroModelSlugs),
      );
    }
  } else {
    return c.json({ ok: false, error: "unsupported_kind" }, 400);
  }

  // Chunk D1 batches safely at 200 statements
  for (let i = 0; i < stmts.length; i += 200) {
    await db.batch(stmts.slice(i, i + 200));
  }

  return c.json({ ok: true, kind: body.kind, executed: stmts.length });
});
