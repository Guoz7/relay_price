import { Hono } from "hono";
import type { Env } from "../env.js";
import {
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  loadPriceShieldPolicy,
} from "../lib/price-shield.js";
import {
  listRateAuditRecords,
  normalizePaymentCodes,
  parseMinTopupToCny,
  parseTopupActualToCny,
} from "../lib/rate-overrides.js";
import { cachedOrDirectJson, encodeSiteToken, maskDomain } from "../lib/shield.js";
import { isD1QuotaError, loadCoreSnapshot, loadStationsSnapshot } from "../lib/snapshot.js";
import { dedupeAndFilterPriceChanges, type PriceChangeRow } from "./signals.js";

/**
 * Community "实测广场" feed.
 *
 * Hard rules (UGC hardening):
 *  - Never returns unreviewed free text (`notes`, wallet text, remarks) or screenshots / dataUrls.
 *  - Every `title` is produced from a server-side template out of structured, validated fields.
 *  - Blacklisted / price-shielded stations never appear.
 *  - At most ONE D1 query per cache window (only the user-intel table, and only when the requested
 *    `type` needs it). Everything else comes from the internal snapshot or KV.
 */
export const communityRoutes = new Hono<{ Bindings: Env }>();

export type CommunityEventType = "price_change" | "model_verified" | "risk_flag" | "rate_audit" | "intel_report";
export type CommunityEvidenceLevel = "E1" | "E2" | "E3";

export interface CommunityEvent {
  id: string;
  ts: string;
  type: CommunityEventType;
  /** Masked public domain (same masking as every other public endpoint). */
  domain: string;
  siteToken?: string;
  model?: string;
  /** Actual top-up exchange rate, CNY per 1 USD of credit. */
  rate?: number;
  payment?: string[];
  minTopup?: number;
  evidenceLevel: CommunityEvidenceLevel;
  title: string;
  price?: { oldInCny: number | null; newInCny: number | null; pctDelta: number | null };
  perf?: { ttftMs: number | null; tps: number | null };
  actor?: string;
  grade?: string;
}

const EVENT_TYPES: readonly CommunityEventType[] = [
  "price_change",
  "model_verified",
  "risk_flag",
  "rate_audit",
  "intel_report",
];

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const POOL_CAP = 100;
const INTEL_FETCH_ROWS = 150;
const FLAGGED_STATION_CAP = 30;
const CACHE_TTL_SEC = 120;
const CACHE_SWR_SEC = 600;

const EVIDENCE_LEGEND = {
  E1: "机器/模型级实测或官方公告",
  E2: "管理员审核或多源互证",
  E3: "单个用户上报，未审核",
} as const;

const RISK_VERDICT_LABEL: Record<string, string> = {
  fake: "疑似假模型",
  suspect: "疑似掺水",
  downgraded: "疑似降级",
};

const DISQUALIFIED_VERDICTS = new Set(["", "fail", "failed", "fake", "error", "suspect", "downgraded"]);

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Model slugs come from scraped data: keep a conservative token alphabet and length. */
function cleanToken(raw: unknown, max = 64): string {
  return String(raw ?? "")
    .replace(/[^A-Za-z0-9._\-/:+@ ]/g, "")
    .trim()
    .slice(0, max);
}

function normalizeTs(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  let iso = s;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(iso)) iso = iso.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(iso)) iso += "Z";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

function fmtNum(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "-";
  return String(Number(n.toFixed(digits)));
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseType(raw: string | undefined): CommunityEventType | "all" | null {
  const t = (raw || "all").trim().toLowerCase();
  if (!t || t === "all") return "all";
  return (EVENT_TYPES as readonly string[]).includes(t) ? (t as CommunityEventType) : null;
}

function parseLimit(raw: string | undefined): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, n);
}

function safeJsonArray(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

type DomainGuard = (domain: string) => boolean;

async function buildDomainGuard(env: Env): Promise<DomainGuard> {
  const policy = await loadPriceShieldPolicy(env);
  const globalShield = await getGlobalShieldedDomains(env, policy);
  return (domain) => isDomainInShieldSet(domain, policy, globalShield);
}

async function publicRef(env: Env, domain: string): Promise<{ domain: string; siteToken: string }> {
  return { domain: maskDomain(domain), siteToken: await encodeSiteToken(domain, env) };
}

async function collectPriceChanges(
  env: Env,
  core: NonNullable<Awaited<ReturnType<typeof loadCoreSnapshot>>>,
  hidden: DomainGuard,
): Promise<CommunityEvent[]> {
  const rows: PriceChangeRow[] = [];
  for (const c of core.changes ?? []) {
    if (hidden(c[1])) continue;
    rows.push({
      id: c[0],
      station_domain: c[1],
      station_name: c[2],
      model_slug: c[3],
      model_name: c[4],
      change_type: c[5],
      old_in_cny: c[6],
      new_in_cny: c[7],
      pct_delta: c[8],
      occurred_at: c[9],
    });
  }
  const merged = dedupeAndFilterPriceChanges(rows)
    .map((r) => ({ r, ts: normalizeTs(r.occurred_at) }))
    .filter((x) => x.ts)
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
    .slice(0, POOL_CAP);

  const out: CommunityEvent[] = [];
  for (const { r, ts } of merged) {
    const model = cleanToken(r.model_slug);
    const oldIn = finiteOrNull(r.old_in_cny);
    const newIn = finiteOrNull(r.new_in_cny);
    const pct = finiteOrNull(r.pct_delta);
    let title: string;
    if (r.change_type === "new") {
      title = `${model || "模型"} 新上架，输入 ¥${fmtNum(newIn)}/M`;
    } else {
      const verb = r.change_type === "down" ? "降价" : "涨价";
      const pctText = pct != null ? `（${fmtNum(Math.abs(pct), 1)}%）` : "";
      title = `${model || "模型"} ${verb}，输入 ¥${fmtNum(oldIn)}→¥${fmtNum(newIn)}/M${pctText}`;
    }
    out.push({
      id: `pc-${r.id}`,
      ts,
      type: "price_change",
      ...(await publicRef(env, r.station_domain)),
      ...(model ? { model } : {}),
      evidenceLevel: "E1",
      title,
      price: { oldInCny: oldIn, newInCny: newIn, pctDelta: pct },
    });
  }
  return out;
}

async function collectVerifications(
  env: Env,
  core: NonNullable<Awaited<ReturnType<typeof loadCoreSnapshot>>>,
  hidden: DomainGuard,
  want: { verified: boolean; risk: boolean },
): Promise<CommunityEvent[]> {
  type Cand = {
    domain: string;
    model: string;
    ts: string;
    verdict: string;
    ttft: number | null;
    tps: number | null;
  };
  const latest = new Map<string, Cand>();
  for (const [domain, tuples] of Object.entries(core.verifications ?? {})) {
    if (!Array.isArray(tuples) || hidden(domain)) continue;
    for (const v of tuples) {
      const model = cleanToken(v[2]);
      if (!model || model.toLowerCase() === "unknown") continue; // station-level pings are NOT model verification
      const ts = normalizeTs(v[12]);
      if (!ts) continue;
      const verdict = String(v[1] || "").trim().toLowerCase();
      const key = `${domain.toLowerCase()}\0${model.toLowerCase()}`;
      const prev = latest.get(key);
      if (prev && prev.ts >= ts) continue;
      latest.set(key, { domain, model, ts, verdict, ttft: finiteOrNull(v[4]), tps: finiteOrNull(v[5]) });
    }
  }

  const verified: Cand[] = [];
  const risky: Cand[] = [];
  for (const cand of latest.values()) {
    if (RISK_VERDICT_LABEL[cand.verdict]) risky.push(cand);
    else if (!DISQUALIFIED_VERDICTS.has(cand.verdict)) verified.push(cand);
  }
  const byTsDesc = (a: Cand, b: Cand) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0);
  const out: CommunityEvent[] = [];

  if (want.verified) {
    for (const c of verified.sort(byTsDesc).slice(0, POOL_CAP)) {
      const parts = [`${c.model} 模型级实测通过`];
      if (c.ttft != null) parts.push(`首字 ${Math.round(c.ttft)}ms`);
      if (c.tps != null) parts.push(`${fmtNum(c.tps, 1)} tok/s`);
      out.push({
        id: `mv-${fnv1a(`${c.domain}|${c.model}|${c.ts}`)}`,
        ts: c.ts,
        type: "model_verified",
        ...(await publicRef(env, c.domain)),
        model: c.model,
        evidenceLevel: "E1",
        title: parts.join(" · "),
        perf: { ttftMs: c.ttft, tps: c.tps },
      });
    }
  }
  if (want.risk) {
    for (const c of risky.sort(byTsDesc).slice(0, POOL_CAP)) {
      out.push({
        id: `rv-${fnv1a(`${c.domain}|${c.model}|${c.ts}`)}`,
        ts: c.ts,
        type: "risk_flag",
        ...(await publicRef(env, c.domain)),
        model: c.model,
        evidenceLevel: "E1",
        title: `${c.model} 实测异常：${RISK_VERDICT_LABEL[c.verdict]}`,
      });
    }
  }
  return out;
}

async function collectFlaggedStations(env: Env, hidden: DomainGuard): Promise<CommunityEvent[]> {
  const stations = await loadStationsSnapshot(env);
  if (!stations) return [];
  const flagged = stations.list
    .filter((s) => s.isFlagged && !hidden(s.domainLower || s.domain))
    .map((s) => ({ s, ts: normalizeTs(s.updatedAt) }))
    .filter((x) => x.ts)
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
    .slice(0, FLAGGED_STATION_CAP);
  const out: CommunityEvent[] = [];
  for (const { s, ts } of flagged) {
    out.push({
      id: `rf-${fnv1a(`${s.domain}|${ts}`)}`,
      ts,
      type: "risk_flag",
      ...(await publicRef(env, s.domain)),
      evidenceLevel: "E2",
      // flagReason is deliberately NOT exposed: only a fixed template.
      title: "站点被风控标记，充值前请谨慎核验",
    });
  }
  return out;
}

async function collectRateAudit(env: Env, hidden: DomainGuard): Promise<CommunityEvent[]> {
  let records: Awaited<ReturnType<typeof listRateAuditRecords>> = [];
  try {
    records = await listRateAuditRecords(env, POOL_CAP);
  } catch {
    return [];
  }
  const out: CommunityEvent[] = [];
  for (const rec of records) {
    const domain = String(rec.domain ?? "").trim().toLowerCase();
    const ts = normalizeTs(rec.ts);
    if (!domain || !ts || hidden(domain)) continue;
    const rate = finiteOrNull(rec.rate);
    const grade = typeof rec.grade === "string" && /^L-[A-D]$/.test(rec.grade) ? rec.grade : undefined;
    let title: string;
    let actor: string;
    if (rec.action === "admin_delete") {
      title = "管理员撤销了该站汇率人工核验";
      actor = "管理员";
    } else if (rec.action === "consensus_promote") {
      title = `多位用户互证汇率${rate != null ? ` ¥${fmtNum(rate, 3)}=$1` : ""}，已升级核验`;
      actor = "社区共识";
    } else {
      title = `管理员核验汇率${rate != null ? ` ¥${fmtNum(rate, 3)}=$1` : ""}${grade ? `（${grade}）` : ""}`;
      actor = "管理员";
    }
    out.push({
      id: `ra-${fnv1a(String(rec.id ?? `${domain}|${ts}`))}`,
      ts,
      type: "rate_audit",
      ...(await publicRef(env, domain)),
      ...(rate != null && rec.action !== "admin_delete" ? { rate } : {}),
      evidenceLevel: "E2",
      title,
      actor,
      ...(grade ? { grade } : {}),
    });
  }
  return out;
}

/** The ONE D1 query of a cache window. Structured columns only: notes / screenshot_webp are never selected. */
async function collectIntelReports(env: Env, hidden: DomainGuard): Promise<CommunityEvent[]> {
  let rows: Array<{
    id: number;
    station_domain: string;
    topup_actual: string | null;
    min_topup: string | null;
    payments_json: string | null;
    created_at: string;
  }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT id, station_domain, topup_actual, min_topup, payments_json, created_at
       FROM station_intel_submissions
       ORDER BY created_at DESC
       LIMIT ?`,
    )
      .bind(INTEL_FETCH_ROWS)
      .all<(typeof rows)[number]>();
    rows = res.results ?? [];
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("no such table") || isD1QuotaError(e)) return [];
    return [];
  }

  const out: CommunityEvent[] = [];
  for (const r of rows) {
    const domain = String(r.station_domain || "").trim().toLowerCase();
    const ts = normalizeTs(r.created_at);
    if (!domain || !ts || hidden(domain)) continue;
    const rate = parseTopupActualToCny(r.topup_actual);
    const minTopup = parseMinTopupToCny(r.min_topup);
    const payment = normalizePaymentCodes(safeJsonArray(r.payments_json));
    if (rate == null && minTopup == null && payment.length === 0) continue; // nothing structured to show
    const bits: string[] = [];
    if (rate != null) bits.push(`充值汇率 ¥${fmtNum(rate, 3)}=$1`);
    if (minTopup != null) bits.push(`起充 ¥${fmtNum(minTopup, 2)}`);
    if (payment.length > 0) bits.push(`支付 ${payment.join("/")}`);
    out.push({
      id: `ir-${r.id}`,
      ts,
      type: "intel_report",
      ...(await publicRef(env, domain)),
      ...(rate != null ? { rate } : {}),
      ...(payment.length > 0 ? { payment } : {}),
      ...(minTopup != null ? { minTopup } : {}),
      evidenceLevel: "E3",
      title: `用户上报（未审核）：${bits.join("，")}`,
    });
    if (out.length >= POOL_CAP) break;
  }
  return out;
}

async function buildFeed(env: Env, type: CommunityEventType | "all", limit: number) {
  const need = (t: CommunityEventType) => type === "all" || type === t;
  const hidden = await buildDomainGuard(env);
  const core = need("price_change") || need("model_verified") || need("risk_flag") ? await loadCoreSnapshot(env) : null;

  const parts = await Promise.all([
    need("price_change") && core ? collectPriceChanges(env, core, hidden) : Promise.resolve([]),
    (need("model_verified") || need("risk_flag")) && core
      ? collectVerifications(env, core, hidden, { verified: need("model_verified"), risk: need("risk_flag") })
      : Promise.resolve([]),
    need("risk_flag") ? collectFlaggedStations(env, hidden) : Promise.resolve([]),
    need("rate_audit") ? collectRateAudit(env, hidden) : Promise.resolve([]),
    need("intel_report") ? collectIntelReports(env, hidden) : Promise.resolve([]),
  ]);

  const events = parts
    .flat()
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, limit);

  return {
    ok: true as const,
    type,
    limit,
    count: events.length,
    events,
    evidenceLegend: EVIDENCE_LEGEND,
  };
}

communityRoutes.get("/community/feed", async (c) => {
  const type = parseType(c.req.query("type"));
  if (!type) {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: false, error: "invalid_type", allowed: EVENT_TYPES }, 400);
  }
  const limit = parseLimit(c.req.query("limit"));
  // Feed content is identical for every visitor (no per-user data) -> safe for the shared edge cache.
  return cachedOrDirectJson(c, true, CACHE_TTL_SEC, CACHE_SWR_SEC, () => buildFeed(c.env, type, limit));
});
