import type { Env } from "../env.js";
import type { EvidenceStationRecord } from "./curation.js";
import { getClientIp, getShieldSecret } from "./shield.js";

export const DEMAND_TICKET_PREFIX = "eq:demand:v1:";
export const DEMAND_INDEX_KEY = "eq:index:v1";
export const DEMAND_TICKET_TTL_SEC = 172_800; // 48 hours

const DEDUP_WINDOW_MS = 2 * 3_600_000; // 2 hours
const ROLLING_24H_MS = 24 * 3_600_000; // 24 hours
const MAX_REQUESTERS = 20;
const MAX_EVENTS_24H = 200;
const MAX_INDEX_DOMAINS = 400;
const URGENT_DISTINCT_THRESHOLD = 3;

export const ALLOWED_ENRICH_FIELDS = [
  "rate",
  "min_topup",
  "iframe",
  "support",
  "notice",
  "groups",
  "shot",
] as const;

export type EnrichField = (typeof ALLOWED_ENRICH_FIELDS)[number];

const ALLOWED_ENRICH_FIELD_SET = new Set<string>(ALLOWED_ENRICH_FIELDS);

export type DemandTier = "demand" | "demand_explicit" | "urgent";

const TIER_WEIGHT: Record<DemandTier, number> = {
  urgent: 3,
  demand_explicit: 2,
  demand: 1,
};

export interface DemandTicket {
  domain: string;
  tier: DemandTier;
  fieldsNeeded: string[];
  requestCount24h: number;
  requesters: string[];
  firstRequestedAt: string;
  lastRequestedAt: string;
}

interface StoredDemandTicket extends DemandTicket {
  requesterSeenAt?: Record<string, number>;
  eventTimestampsMs?: number[];
  hadExplicit?: boolean;
}

export interface EnqueueDemandEnrichOptions {
  strictRead?: boolean;
  domain: string;
  explicit: boolean;
  fieldsNeeded?: string[];
  requesterHash: string;
  nowMs?: number;
}

export interface EnqueueDemandEnrichResult {
  ok: true;
  queued: boolean;
  alreadyQueued: boolean;
  tier: DemandTier;
  requestCount24h: number;
  fieldsNeeded: string[];
  reason?: "kv_unconfigured" | "invalid_domain";
  ticket?: DemandTicket;
}

export function sanitizeEnrichFields(raw: unknown): EnrichField[] {
  if (!Array.isArray(raw)) return [];
  const out: EnrichField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().toLowerCase();
    if (clean && ALLOWED_ENRICH_FIELD_SET.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean as EnrichField);
    }
  }
  return out;
}

function mergeFields(existing: readonly string[] | undefined, incoming: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [existing ?? [], incoming]) {
    for (const f of list) {
      const clean = String(f || "").trim().toLowerCase();
      if (clean && ALLOWED_ENRICH_FIELD_SET.has(clean) && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

/**
 * Computes a deterministic 0..1 completeness score and canonical missing fields list
 * from a station's EvidenceStationRecord (zero D1 reads).
 */
export function computeCompletenessScore(ev: EvidenceStationRecord | null | undefined): {
  score: number;
  missingFields: EnrichField[];
} {
  const totalChecks = 6;
  let passed = 0;
  const missingSet = new Set<EnrichField>();

  const gate1Ok = Boolean(ev && ev.gate1Policy && ev.gate1Policy !== "UNKNOWN");
  if (gate1Ok) passed++;
  else missingSet.add("iframe");

  const rateOk = Boolean(ev && (ev.rateFlag === "VERIFIED" || ev.rateFlag === "MULTI_SOURCE"));
  if (rateOk) passed++;
  else missingSet.add("rate");

  const minTopupOk = Boolean(ev && ev.minTopupCny != null);
  if (minTopupOk) passed++;
  else missingSet.add("min_topup");

  const payMethodsOk = Boolean(ev && Array.isArray(ev.payMethods) && ev.payMethods.length > 0);
  if (payMethodsOk) passed++;
  else missingSet.add("min_topup");

  const supportOk = Boolean(ev && ev.supportGrade != null && ev.supportGrade !== "NONE");
  if (supportOk) passed++;
  else missingSet.add("support");

  const noticeOk = Boolean(ev && typeof ev.noticeExcerpt === "string" && ev.noticeExcerpt.trim().length > 0);
  if (noticeOk) passed++;
  else missingSet.add("notice");

  const score = Math.round((passed / totalChecks) * 1000) / 1000;
  return {
    score,
    missingFields: Array.from(missingSet),
  };
}

export function compareDemandTickets(a: DemandTicket, b: DemandTicket): number {
  const tierDiff = (TIER_WEIGHT[b.tier] ?? 0) - (TIER_WEIGHT[a.tier] ?? 0);
  if (tierDiff !== 0) return tierDiff;
  if (b.requestCount24h !== a.requestCount24h) return b.requestCount24h - a.requestCount24h;
  return b.lastRequestedAt.localeCompare(a.lastRequestedAt);
}

function toPublicTicket(t: StoredDemandTicket | DemandTicket): DemandTicket {
  return {
    domain: t.domain,
    tier: t.tier,
    fieldsNeeded: Array.isArray(t.fieldsNeeded) ? [...t.fieldsNeeded] : [],
    requestCount24h: Number.isFinite(t.requestCount24h) ? Math.max(0, Math.floor(t.requestCount24h)) : 0,
    requesters: Array.isArray(t.requesters) ? t.requesters.slice(0, MAX_REQUESTERS) : [],
    firstRequestedAt: t.firstRequestedAt,
    lastRequestedAt: t.lastRequestedAt,
  };
}

function isValidDemandTier(v: unknown): v is DemandTier {
  return v === "urgent" || v === "demand_explicit" || v === "demand";
}

// The index key is shared and its KV TTL restarts on every write.
function expired(ticket: DemandTicket, now = Date.now()): boolean {
  const requested = Date.parse(ticket.lastRequestedAt);
  return Number.isFinite(requested) && now - requested >= DEMAND_TICKET_TTL_SEC * 1000;
}

function normalizeTicketFromIndex(raw: unknown): DemandTicket | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const domain = typeof obj.domain === "string" ? obj.domain.trim().toLowerCase() : "";
  if (!domain || !isValidDemandTier(obj.tier)) return null;
  const firstRequestedAt = typeof obj.firstRequestedAt === "string" ? obj.firstRequestedAt : "";
  const lastRequestedAt = typeof obj.lastRequestedAt === "string" ? obj.lastRequestedAt : firstRequestedAt;
  const requesters = Array.isArray(obj.requesters)
    ? obj.requesters
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, MAX_REQUESTERS)
    : [];
  const requestCount24h =
    typeof obj.requestCount24h === "number" && Number.isFinite(obj.requestCount24h)
      ? Math.max(requesters.length, Math.floor(obj.requestCount24h))
      : requesters.length;
  return {
    domain,
    tier: obj.tier,
    fieldsNeeded: sanitizeEnrichFields(obj.fieldsNeeded),
    requestCount24h,
    requesters,
    firstRequestedAt,
    lastRequestedAt,
  };
}

/**
 * Produces a short, irreversible per-requester hash from client IP / auth token / session cookie
 * with zero D1 reads. Never stores raw IP or PII.
 */
export async function computeRequesterHash(req: Request, env: Env): Promise<string> {
  const ip = getClientIp(req);
  const authTok = (req.headers.get("x-rp-auth") || "").trim();
  const cookie = req.headers.get("cookie") || "";
  const rpMatch = /(?:^|;\s*)rp_s=([^;]+)/.exec(cookie);
  const sessionPart = authTok
    ? `auth:${authTok.slice(0, 24)}`
    : ip === "127.0.0.1" && rpMatch?.[1]
      ? `s:${rpMatch[1]}`
      : "";
  const secret = getShieldSecret(env);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${secret}|demand_req|${ip}|${sessionPart}`),
  );
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Enqueues a demand-driven enrichment ticket in AUTH_KV (0 D1 reads/writes).
 * Deduplicates same requesterHash within 2h, tracks rolling 24h distinct requesters (capped 20),
 * promotes tiers (`demand` -> `demand_explicit` -> `urgent` at >=3 distinct requesters),
 * stores per-domain ticket (48h TTL) and updates the compact sorted index at `eq:index:v1` (capped 400).
 */
export async function enqueueDemandEnrich(
  env: Env,
  opts: EnqueueDemandEnrichOptions,
): Promise<EnqueueDemandEnrichResult> {
  const domain = (opts.domain || "").trim().toLowerCase();
  const incomingFields = sanitizeEnrichFields(opts.fieldsNeeded);
  const fallbackTier: DemandTier = opts.explicit ? "demand_explicit" : "demand";

  if (!domain) {
    return {
      ok: true,
      queued: false,
      alreadyQueued: false,
      reason: "invalid_domain",
      tier: fallbackTier,
      requestCount24h: 0,
      fieldsNeeded: incomingFields,
    };
  }

  if (!env.AUTH_KV) {
    return {
      ok: true,
      queued: false,
      alreadyQueued: false,
      reason: "kv_unconfigured",
      tier: fallbackTier,
      requestCount24h: 0,
      fieldsNeeded: incomingFields,
    };
  }

  const kv = env.AUTH_KV;
  const nowMs = typeof opts.nowMs === "number" && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const requesterHash = (opts.requesterHash || "").trim().slice(0, 32) || "anon";
  const ticketKey = `${DEMAND_TICKET_PREFIX}${domain}`;

  const existing = await kv.get<StoredDemandTicket>(ticketKey, "json").catch(err => { if (opts.strictRead) throw err; return null; });

  // Reconstruct rolling 24h distinct requesters map
  const seenAt: Record<string, number> = {};
  let events24h: number[] = [];
  let hadExistingWithin24h = false;

  if (existing && typeof existing === "object") {
    const fallbackTs = Date.parse(existing.lastRequestedAt || "") || 0;
    if (existing.requesterSeenAt && typeof existing.requesterSeenAt === "object") {
      for (const [h, ts] of Object.entries(existing.requesterSeenAt)) {
        if (typeof ts === "number" && Number.isFinite(ts) && nowMs - ts <= ROLLING_24H_MS && ts <= nowMs + 60_000) {
          seenAt[h] = ts;
        }
      }
    } else if (Array.isArray(existing.requesters) && fallbackTs > 0 && nowMs - fallbackTs <= ROLLING_24H_MS) {
      for (const h of existing.requesters) {
        if (typeof h === "string" && h.trim()) {
          seenAt[h.trim()] = fallbackTs;
        }
      }
    }

    if (Array.isArray(existing.eventTimestampsMs)) {
      events24h = existing.eventTimestampsMs.filter(
        (ts) => typeof ts === "number" && Number.isFinite(ts) && nowMs - ts <= ROLLING_24H_MS && ts <= nowMs + 60_000,
      );
    } else if (Object.keys(seenAt).length > 0 && typeof existing.requestCount24h === "number") {
      const n = Math.min(MAX_EVENTS_24H, Math.max(Object.keys(seenAt).length, Math.floor(existing.requestCount24h)));
      events24h = Array.from({ length: n }, () => fallbackTs || nowMs);
    }

    hadExistingWithin24h = Object.keys(seenAt).length > 0;
  }

  const prevSeenMs = seenAt[requesterHash];
  const withinDedup = prevSeenMs != null && nowMs - prevSeenMs < DEDUP_WINDOW_MS;
  const existingHadExplicit = Boolean(
    hadExistingWithin24h &&
      existing &&
      (existing.hadExplicit === true || existing.tier === "demand_explicit"),
  );
  const existingRequesters = Object.entries(seenAt)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_REQUESTERS)
    .map(([h]) => h);
  const existingTier: DemandTier =
    existingRequesters.length >= URGENT_DISTINCT_THRESHOLD
      ? "urgent"
      : existingHadExplicit
        ? "demand_explicit"
        : "demand";

  // Deduplicate same requesterHash within 2h, unless upgrading a passive "demand" ticket via explicit click.
  const isPassiveToExplicitUpgrade = opts.explicit && existingTier === "demand";
  const duplicate = withinDedup && !isPassiveToExplicitUpgrade;
  if (duplicate && incomingFields.every(f => existing?.fieldsNeeded?.includes(f))) {
    // A prior ticket write may have succeeded while its index update failed.
    if (opts.strictRead && existing) await indexTicket(kv, toPublicTicket(existing), true);
    const existingCount = Math.max(existingRequesters.length, events24h.length);
    const existingFields = sanitizeEnrichFields(existing?.fieldsNeeded);
    return {
      ok: true,
      queued: false,
      alreadyQueued: true,
      tier: existingTier,
      requestCount24h: existingCount,
      fieldsNeeded: existingFields,
      ticket: existing ? toPublicTicket(existing) : undefined,
    };
  }

  // Record requester & event
  seenAt[requesterHash] = nowMs;
  if (!withinDedup) {
    events24h.push(nowMs);
    if (events24h.length > MAX_EVENTS_24H) {
      events24h = events24h.slice(-MAX_EVENTS_24H);
    }
  }

  // Cap distinct requesters at MAX_REQUESTERS (keep most recent 20)
  const sortedEntries = Object.entries(seenAt)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_REQUESTERS);
  const prunedSeenAt: Record<string, number> = {};
  const requesters: string[] = [];
  for (const [h, ts] of sortedEntries) {
    prunedSeenAt[h] = ts;
    requesters.push(h);
  }

  const hadExplicit = opts.explicit || existingHadExplicit;
  const tier: DemandTier =
    requesters.length >= URGENT_DISTINCT_THRESHOLD
      ? "urgent"
      : hadExplicit
        ? "demand_explicit"
        : "demand";

  const requestCount24h = Math.max(requesters.length, events24h.length);
  const mergedFields = hadExistingWithin24h
    ? mergeFields(existing?.fieldsNeeded, incomingFields)
    : [...incomingFields];
  const firstRequestedAt =
    hadExistingWithin24h && existing?.firstRequestedAt ? existing.firstRequestedAt : nowIso;

  const storedTicket: StoredDemandTicket = {
    domain,
    tier,
    fieldsNeeded: mergedFields,
    requestCount24h,
    requesters,
    firstRequestedAt,
    lastRequestedAt: nowIso,
    requesterSeenAt: prunedSeenAt,
    eventTimestampsMs: events24h,
    hadExplicit,
  };

  const publicTicket = toPublicTicket(storedTicket);

  // Persist per-domain ticket (48h TTL)
  await kv.put(ticketKey, JSON.stringify(storedTicket), { expirationTtl: DEMAND_TICKET_TTL_SEC });

  await indexTicket(kv, publicTicket, opts.strictRead);

  // Adding a missing field updates the existing ticket without counting a second request.
  return {
    ok: true,
    queued: !duplicate,
    alreadyQueued: duplicate,
    tier,
    requestCount24h,
    fieldsNeeded: mergedFields,
    ticket: publicTicket,
  };
}

/**
 * Lists prioritized demand enrichment tickets in a single KV read (`eq:index:v1`).
 */
export async function listDemandEnrichQueue(env: Env, limit = 200, strictRead = false): Promise<DemandTicket[]> {
  if (!env.AUTH_KV) return [];
  const safeLimit = Math.max(1, Math.min(MAX_INDEX_DOMAINS, Math.floor(Number(limit) || 200)));
  const rawIndex = await env.AUTH_KV.get<unknown>(DEMAND_INDEX_KEY, "json").catch(err => { if (strictRead) throw err; return null; });
  if (strictRead && rawIndex !== null && !Array.isArray(rawIndex)) throw new Error("invalid_index");
  if (!Array.isArray(rawIndex)) return [];

  const items: DemandTicket[] = [];
  const seen = new Set<string>();
  for (const item of rawIndex) {
    const norm = normalizeTicketFromIndex(item);
    if (norm && !expired(norm) && !seen.has(norm.domain)) {
      seen.add(norm.domain);
      items.push(norm);
    }
  }
  items.sort(compareDemandTickets);
  return items.slice(0, safeLimit);
}

/**
 * Acknowledges and clears completed domains from both `eq:index:v1` and per-domain keys.
 */
export async function ackDemandEnrichQueue(
  env: Env, domains: string[], iframeObserved?: Record<string,number>,
): Promise<{ cleared: number }> {
  if (!env.AUTH_KV || !domains.length) return { cleared: 0 };
  const targets = new Set(domains.map(d=>d.trim().toLowerCase()));
  const kv = env.AUTH_KV;
  const index = await kv.get<unknown>(DEMAND_INDEX_KEY, "json");
  if (index === null) return { cleared: 0 };
  if (!Array.isArray(index)) throw new Error("invalid_index");
  const remaining: DemandTicket[] = [];
  let cleared = 0, writes = 0;
  for (const item of index) {
    const ticket = normalizeTicketFromIndex(item);
    if (!ticket) throw new Error("invalid_ticket");
    if (expired(ticket)) continue;
    const {domain} = ticket;
    const stamp = iframeObserved?.[domain];
    if (!targets.has(domain) || writes>=40 || (iframeObserved && (
        !ticket.fieldsNeeded.includes("iframe") || typeof stamp!=="number" ||
        !(stamp>Date.parse(ticket.lastRequestedAt) && stamp<=Date.now())))) {
      remaining.push(ticket);
      continue;
    }
    const key = DEMAND_TICKET_PREFIX+domain;
    const current = await kv.get<StoredDemandTicket>(key,"json");
    if (current && current.lastRequestedAt!==ticket.lastRequestedAt) {
      remaining.push(toPublicTicket(current));
      continue;
    }
    const fields = iframeObserved ? (current??ticket).fieldsNeeded.filter(f=>f!=="iframe") : [];
    if (fields.length) {
      const next = {...(current??ticket),fieldsNeeded:fields};
      await kv.put(key,JSON.stringify(next),{expirationTtl:DEMAND_TICKET_TTL_SEC});
      remaining.push(toPublicTicket(next));
    } else {
      await kv.delete(key);
      cleared++;
    }
    writes++;
  }
  if (writes) {
    remaining.sort(compareDemandTickets);
    if (!remaining.length) await kv.delete(DEMAND_INDEX_KEY);
    else await kv.put(DEMAND_INDEX_KEY, JSON.stringify(remaining), {expirationTtl:DEMAND_TICKET_TTL_SEC});
  }
  return {cleared};
}

async function indexTicket(kv: NonNullable<Env["AUTH_KV"]>, publicTicket: DemandTicket, strictRead = false) {
  const {domain} = publicTicket;
  // Update compact sorted index at `eq:index:v1` (capped at 400 domains)
  const rawIndex = await kv.get<unknown>(DEMAND_INDEX_KEY, "json").catch(err => { if (strictRead) throw err; return null; });
  if (strictRead && rawIndex !== null && !Array.isArray(rawIndex)) throw new Error("invalid_index");
  const nextIndex: DemandTicket[] = [];
  if (Array.isArray(rawIndex)) {
    for (const item of rawIndex) {
      const norm = normalizeTicketFromIndex(item);
      if (norm && norm.domain !== domain && !expired(norm)) {
        nextIndex.push(norm);
      }
    }
  }
  if (strictRead && nextIndex.length >= MAX_INDEX_DOMAINS) throw new Error("queue_full");
  nextIndex.push(publicTicket);
  nextIndex.sort(compareDemandTickets);
  const cappedIndex = nextIndex.slice(0, MAX_INDEX_DOMAINS);
  await kv.put(DEMAND_INDEX_KEY, JSON.stringify(cappedIndex), { expirationTtl: DEMAND_TICKET_TTL_SEC });
}
