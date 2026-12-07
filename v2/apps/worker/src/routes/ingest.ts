import { Hono } from "hono";
import { type Env, timingSafeEqual } from "../env.js";

export const ingestRoutes = new Hono<{ Bindings: Env }>();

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

  if (body.kind === "models" && Array.isArray(body.rows)) {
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
    for (const r of (body.stations as unknown[][]) || []) stmts.push(stQ.bind(...r));
    const detQ = db.prepare(
      `INSERT OR REPLACE INTO station_details (
        domain, topup_note, endpoints_json, tags_json, groups_json, dims_json, contacts_json, server_address, docs_url
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of (body.stationDetails as unknown[][]) || []) stmts.push(detQ.bind(...r));
    const delQ = db.prepare("DELETE FROM quotes WHERE station_domain = ?");
    for (const dom of (body.changedDomains as string[]) || []) stmts.push(delQ.bind(dom));
    const insQ = db.prepare(
      `INSERT OR REPLACE INTO quotes (
        station_domain, model_slug, lane, group_name, group_ratio, kind,
        input_cny, output_cny, cache_cny, call_cny, monthly_cny, savings_pct,
        is_free, is_anomaly
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of (body.quotes as unknown[][]) || []) stmts.push(insQ.bind(...r));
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
    stmts.push(db.prepare("DELETE FROM price_changes"));
    const chQ = db.prepare(
      `INSERT INTO price_changes (
        station_domain, station_name, model_slug, model_name, change_type,
        old_in_cny, new_in_cny, pct_delta, occurred_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of (body.changes as unknown[][]) || []) stmts.push(chQ.bind(...r));
    stmts.push(db.prepare("DELETE FROM verifications"));
    const vrQ = db.prepare(
      `INSERT INTO verifications (
        station_domain, model_slug, tier, verdict, uptime_24h, ttft_ms, tps,
        cache_hit_rate, tool_pass_rate, iq_passed, iq_total,
        source_name, summary, proof_url, verified_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of (body.verifications as unknown[][]) || []) stmts.push(vrQ.bind(...r));
    stmts.push(
      db.prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('data_version', ?, ?)").bind(ver, nowIso),
      db.prepare("INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES ('last_ingest_at', ?, ?)").bind(nowIso, nowIso),
    );
  } else {
    return c.json({ ok: false, error: "unsupported_kind" }, 400);
  }

  // Chunk D1 batches safely at 200 statements
  for (let i = 0; i < stmts.length; i += 200) {
    await db.batch(stmts.slice(i, i + 200));
  }

  return c.json({ ok: true, kind: body.kind, executed: stmts.length });
});
