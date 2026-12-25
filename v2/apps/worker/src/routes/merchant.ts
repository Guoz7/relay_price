import { Hono, type Context } from "hono";
import { isPrivateHost, type Env } from "../env.js";
import { deliverOutboxItem, submitStationTicket } from "../lib/intake.js";
import { getAuthenticatedUsername, hashClientIp } from "../lib/shield.js";

export const merchantRoutes = new Hono<{ Bindings: Env }>();

const SUBMIT_HOURLY_IP_LIMIT = 10;
const MERCHANT_INIT_CLAIM_HOURLY_IP_LIMIT = 5;
const MERCHANT_VERIFY_CLAIM_HOURLY_IP_LIMIT = 10;
const MERCHANT_NOTICE_HOURLY_IP_LIMIT = 10;
const MERCHANT_CLAIM_PROCESSING_STALE_MS = 30_000;
const isolateHourlyRateCounts = new Map<string, number>();

export function resetMerchantRateLimitsForTests(): void {
  isolateHourlyRateCounts.clear();
}

async function ensureMerchantClaimChallengesTable(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS merchant_claim_challenges (
         claim_id TEXT PRIMARY KEY,
         domain TEXT NOT NULL,
         claim_version INTEGER NOT NULL DEFAULT 1,
         method TEXT NOT NULL,
         code TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'pending',
         lock_token TEXT,
         manage_token_sha256 TEXT,
         staged_merchant_json TEXT,
         expires_at_ms INTEGER NOT NULL,
         result_json TEXT,
         created_at_ms INTEGER NOT NULL,
         updated_at_ms INTEGER NOT NULL
       )`,
    ),
    db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_claim_domain_code
       ON merchant_claim_challenges(domain, code)`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS merchant_active_claims (
         domain TEXT PRIMARY KEY,
         active_claim_id TEXT NOT NULL,
         active_version INTEGER NOT NULL,
         kv_key TEXT NOT NULL,
         updated_at_ms INTEGER NOT NULL
       )`,
    ),
  ]);
  for (const colSql of [
    "ALTER TABLE merchant_claim_challenges ADD COLUMN claim_version INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE merchant_claim_challenges ADD COLUMN lock_token TEXT",
    "ALTER TABLE merchant_claim_challenges ADD COLUMN manage_token_sha256 TEXT",
    "ALTER TABLE merchant_claim_challenges ADD COLUMN staged_merchant_json TEXT",
  ]) {
    try {
      await db.prepare(colSql).run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      if (!/duplicate column/i.test(msg)) throw err;
    }
  }
}

interface MerchantClaimChallengeRow {
  claim_id: string;
  domain: string;
  claim_version: number;
  method: string;
  code: string;
  status: string;
  lock_token: string | null;
  manage_token_sha256: string | null;
  staged_merchant_json: string | null;
  expires_at_ms: number;
  result_json: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface MerchantActiveClaimRow {
  domain: string;
  active_claim_id: string;
  active_version: number;
  kv_key: string;
  updated_at_ms: number;
}

interface SavedClaimReceipt {
  status: "verified" | "pending_review";
  kv_saved: boolean;
  claim: ReturnType<typeof sanitizeMerchantPublic>;
  cli_archive_cmd: string;
}

async function consumeHourlyIpQuota(
  env: Env,
  scope: string,
  ipHash: string,
  limit: number,
  nowMs = Date.now(),
): Promise<{ allowed: boolean; used: number; retryAfterSec: number }> {
  const hourStartMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const retryAfterSec = Math.max(1, Math.ceil((hourStartMs + 3_600_000 - nowMs) / 1000));
  const hourBucket = new Date(hourStartMs).toISOString().slice(0, 13);
  const key = `rl:${scope}:${ipHash || "anon"}:${hourBucket}`;
  let used = isolateHourlyRateCounts.get(key) ?? 0;
  if (env.AUTH_KV) {
    try {
      const raw = await env.AUTH_KV.get(key);
      const kvUsed = raw ? Math.max(0, Number.parseInt(raw, 10) || 0) : 0;
      used = Math.max(used, kvUsed);
    } catch {
      // fall back to isolate counter
    }
  }
  if (used >= limit) {
    return { allowed: false, used, retryAfterSec };
  }
  const next = used + 1;
  if (isolateHourlyRateCounts.size > 4000) {
    isolateHourlyRateCounts.clear();
  }
  isolateHourlyRateCounts.set(key, next);
  if (env.AUTH_KV) {
    try {
      await env.AUTH_KV.put(key, String(next), { expirationTtl: 7200 });
    } catch {
      // non-fatal KV write error
    }
  }
  return { allowed: true, used: next, retryAfterSec };
}

const PROOF_METHODS = ["well_known_txt", "dns_txt", "status_notice"] as const;
type ProofMethod = (typeof PROOF_METHODS)[number];

const USAGE_TIERS = new Set(["lt_1m", "1m_50m", "50m_500m", "gt_500m"]);
const NOTICE_KINDS = new Set(["promo", "free", "charity", "maintenance"]);

const MAX_ACTIVE_NOTICES = 2;
const MAX_NOTICE_DAYS = 30;
const MAX_BODY_BYTES = 16_384;
const MAX_UPSTREAM_BYTES = 32_768;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SECRET_LEAK_RE = /sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/;
const MISLEADING_RE =
  /(?:唯一官方|唯一正版|官方授权|全网第一|全网最低|100%\s*保真|绝对不降智|稳赚|代刷|破解)/i;
const PROMO_NEG_RE =
  /暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路|恢复原价|倍率翻倍|价格翻倍|停止.{0,6}优惠|优惠.{0,6}结束|discount.{0,18}end|resume.{0,18}original\s+price/i;

// Preserved from V1 public risk-suspended registry
const STATIC_SUSPENDED_DOMAINS = new Set([
  "302.ai",
  "88api.ai",
  "9527.codes",
  "ai.soisp.xyz",
  "ai.xingqingyi.cn",
  "aimoniker.top",
  "aipipe.pro",
  "api.cheapdirectapi.asia",
  "api.nekocloud.vip",
  "api.nyxos.shop",
  "apibox.cc",
  "arcaiapi.com",
  "cloud.yiyongai.cn",
  "darkin.ai",
  "directapi.cn",
  "dunduntoken.com",
  "jiji.cc",
  "lbwcxknb.ccwu.cc",
  "memeapi.top",
  "openqiao.com",
  "origin.modelflare.dev",
  "qfgapi.com",
  "starlinkaisite.com",
  "tokendos.com",
  "weipangai.com",
  "zen-ai.top",
  "zerouter.ai",
]);

interface OwnershipProof {
  method: ProofMethod;
  evidence_url: string;
  token_sha256: string;
  http_status: number;
  verified_at: string;
  reason: string;
}

interface MerchantRecord {
  domain: string;
  brand_name: string;
  status: "verified" | "pending_review" | "suspended" | "revoked";
  tier: "claimed" | "probe_partner" | "verified_sponsor";
  official_url: string;
  daily_usage_tier: string;
  public_status_url: string;
  public_contact: { qq_group?: string; telegram?: string };
  ownership_proof: OwnershipProof;
  sla: {
    no_tamper_pledge: boolean;
    open_readonly_pricing: boolean;
    probe_key_submitted: boolean;
    pledge_accepted_at: string;
  };
  suspend_reason?: string;
  manage_token_sha256?: string;
}

interface MerchantNoticeRecord {
  id: string;
  domain: string;
  kind: string;
  title: string;
  summary: string;
  cta_url: string;
  starts_at: string;
  expires_at: string;
  days: number;
  status: "pending_review" | "approved" | "rejected";
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeClaimDomain(raw: unknown): string | null {
  let s = String(raw || "")
    .trim()
    .toLowerCase();
  if (!s || s.length > 253 || /\s/.test(s)) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" || u.username || u.password) return null;
      if (u.port && u.port !== "443") return null;
      s = u.hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    s = s.split(/[/?#]/)[0] || "";
    if (s.includes(":") || s.includes("@")) return null;
  }
  s = s.replace(/\.$/, "");
  if (!s || !s.includes(".") || isPrivateHost(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !LABEL_RE.test(l))) return null;
  return s;
}

function isSameDomainOrSubdomain(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

function isSafeNoticeCta(rawUrl: unknown, claimedDomain: string): string | null {
  const s = String(rawUrl || "").trim();
  if (!s) return `/site/${encodeURIComponent(claimedDomain)}`;
  if (s.startsWith("/")) return s.startsWith("//") ? null : s.slice(0, 200);
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (u.port && u.port !== "443") return null;
    const h = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!h || isPrivateHost(h) || !isSameDomainOrSubdomain(h, claimedDomain)) return null;
    return u.toString().slice(0, 300);
  } catch {
    return null;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomCode(byteLen = 12): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function expectedMarker(domain: string, code: string): string {
  return `agentied-verify=${domain}:${code}`;
}

async function safeHttpsFetchText(
  url: string,
  accept: string,
): Promise<{ status: number; text: string; error?: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { status: 0, text: "", error: "invalid_url" };
  }
  if (u.protocol !== "https:" || isPrivateHost(u.hostname)) {
    return { status: 0, text: "", error: "blocked_host" };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const resp = await fetch(u.toString(), {
      method: "GET",
      redirect: "manual",
      signal: ac.signal,
      headers: {
        Accept: accept,
        "User-Agent": "Mozilla/5.0 (compatible; RelayPriceBot/1.0; +https://agentied.work/about/)",
      },
    });
    if (resp.status >= 300 && resp.status < 400) {
      return { status: resp.status, text: "", error: "redirect_not_allowed" };
    }
    const text = (await resp.text()).slice(0, MAX_UPSTREAM_BYTES);
    return { status: resp.status, text };
  } catch (err) {
    return {
      status: 0,
      text: "",
      error: err instanceof Error && err.name === "AbortError" ? "timeout" : "fetch_error",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyOwnershipProof(
  domain: string,
  method: ProofMethod,
  code: string,
): Promise<{ ok: boolean; proof: OwnershipProof }> {
  const nowIso = new Date().toISOString();
  const cleanCode = String(code || "").trim();
  const tokenSha = await sha256Hex(cleanCode);
  if (!cleanCode || cleanCode.length < 8 || cleanCode.length > 96 || /\s/.test(cleanCode)) {
    return {
      ok: false,
      proof: {
        method,
        evidence_url: "",
        token_sha256: tokenSha,
        http_status: 0,
        verified_at: "",
        reason: "invalid_challenge_code",
      },
    };
  }
  const marker = expectedMarker(domain, cleanCode);

  if (method === "well_known_txt") {
    const evUrl = `https://${domain}/.well-known/agentied-verify.txt`;
    const r = await safeHttpsFetchText(evUrl, "text/plain,*/*");
    const matched = r.status === 200 && r.text.includes(marker);
    return {
      ok: matched,
      proof: {
        method,
        evidence_url: evUrl,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : r.error || `marker_not_found_http_${r.status}`,
      },
    };
  }

  if (method === "dns_txt") {
    const qUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(`_agentied-verify.${domain}`)}&type=TXT`;
    const r = await safeHttpsFetchText(qUrl, "application/dns-json");
    let matched = false;
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text) as { Answer?: Array<{ type?: number; data?: string }> };
        for (const ans of Array.isArray(j.Answer) ? j.Answer : []) {
          if (ans?.type === 16 && String(ans.data || "").replace(/"/g, "").includes(marker)) {
            matched = true;
            break;
          }
        }
      } catch {
        // invalid json
      }
    }
    return {
      ok: matched,
      proof: {
        method,
        evidence_url: `dns://_agentied-verify.${domain}`,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : r.error || "dns_txt_marker_not_found",
      },
    };
  }

  for (const path of ["/api/status", "/api/v1/settings/public"]) {
    const evUrl = `https://${domain}${path}`;
    const r = await safeHttpsFetchText(evUrl, "application/json");
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text) as Record<string, unknown>;
        const d = (j && typeof j.data === "object" && j.data ? j.data : j) as Record<string, unknown>;
        if (d && typeof d === "object") {
          const hay = [
            "notice",
            "announcement",
            "footer_html",
            "site_subtitle",
            "system_name",
            "site_name",
            "custom_footer",
          ]
            .map((k) => String(d[k] || ""))
            .join("\n");
          if (hay.includes(marker)) {
            return {
              ok: true,
              proof: {
                method,
                evidence_url: evUrl,
                token_sha256: tokenSha,
                http_status: r.status,
                verified_at: nowIso,
                reason: "matched",
              },
            };
          }
        }
      } catch {
        // continue
      }
    }
  }

  return {
    ok: false,
    proof: {
      method,
      evidence_url: `https://${domain}/api/status`,
      token_sha256: tokenSha,
      http_status: 0,
      verified_at: "",
      reason: "status_notice_marker_not_found",
    },
  };
}

async function isDomainSuspended(env: Env, domain: string): Promise<boolean> {
  if (STATIC_SUSPENDED_DOMAINS.has(domain)) return true;
  try {
    const row = await env.DB.prepare("SELECT is_flagged FROM stations WHERE domain = ? LIMIT 1")
      .bind(domain)
      .first<{ is_flagged: number }>();
    if (row?.is_flagged === 1) return true;
  } catch {
    // ignore read error
  }
  return false;
}

type ActiveMerchantReadResult =
  | { ok: true; record: MerchantRecord | null }
  | { ok: false; error: string };

type ActiveMerchantListResult =
  | { ok: true; records: MerchantRecord[] }
  | { ok: false; error: string };

/**
 * Reads the authoritative active merchant record for `domain`:
 * - When `env.DB` is bound, D1 `merchant_active_claims` is the source of truth.
 * - If D1 pointer lookup fails (non-missing-table error) or KV snapshot read fails,
 *   fail closed (`ok: false` -> HTTP 503) instead of falling back to legacy `merchant:<domain>`.
 * - Only fall back to legacy `merchant:<domain>` when D1 CONFIRMS no pointer row exists (or table absent).
 */
async function readActiveMerchantRecord(env: Env, domain: string): Promise<ActiveMerchantReadResult> {
  const kv = env.AUTH_KV;
  if (!kv) return { ok: true, record: null };

  if (env.DB) {
    let ptr: { kv_key: string } | null = null;
    try {
      ptr = await env.DB.prepare(
        "SELECT kv_key FROM merchant_active_claims WHERE domain = ? LIMIT 1",
      )
        .bind(domain)
        .first<{ kv_key: string }>();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      if (!/no such table/i.test(msg)) {
        console.error("merchant_active_ptr_read_error:", msg);
        return { ok: false, error: "认领生效状态查询暂时不可用，请稍后重试" };
      }
      // Legacy schema without `merchant_active_claims` table: fall through to legacy key below.
    }

    if (ptr?.kv_key) {
      try {
        const snap = await kv.get<MerchantRecord>(ptr.kv_key, "json");
        // Known active pointer exists: even if snapshot is temporarily absent (null), NEVER fall back to legacy!
        return { ok: true, record: snap ?? null };
      } catch (err) {
        console.error("merchant_active_snap_read_error:", err instanceof Error ? err.message : String(err));
        return { ok: false, error: "商户认领档案读取暂时不可用，请稍后重试" };
      }
    }
  }

  try {
    const legacy = await kv.get<MerchantRecord>(`merchant:${domain}`, "json");
    return { ok: true, record: legacy ?? null };
  } catch (err) {
    console.error("merchant_legacy_read_error:", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "商户档案读取暂时不可用，请稍后重试" };
  }
}

async function listActiveMerchants(
  env: Env,
  opts?: { limit?: number; offset?: number },
): Promise<ActiveMerchantListResult> {
  const kv = env.AUTH_KV;
  if (!kv) return { ok: true, records: [] };

  const pageLimit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 200)));
  const pageOffset = Math.max(0, Math.trunc(opts?.offset ?? 0));
  const byDomain = new Map<string, MerchantRecord>();
  const pointerManagedDomains = new Set<string>();
  let hasActiveClaimsTable = false;

  if (env.DB) {
    let ptrRows: Array<{ domain: string; kv_key: string }> = [];
    try {
      const ptrRes = await env.DB.prepare(
        "SELECT domain, kv_key FROM merchant_active_claims ORDER BY updated_at_ms DESC LIMIT ? OFFSET ?",
      )
        .bind(pageLimit, pageOffset)
        .all<{ domain: string; kv_key: string }>();
      ptrRows = ptrRes.results ?? [];
      hasActiveClaimsTable = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      if (!/no such table/i.test(msg)) {
        console.error("merchant_active_list_error:", msg);
        return { ok: false, error: "商户目录读取暂时不可用，请稍后重试" };
      }
    }

    if (hasActiveClaimsTable && ptrRows.length > 0) {
      for (const p of ptrRows) {
        pointerManagedDomains.add(p.domain);
      }
      let activeItems: Array<MerchantRecord | null>;
      try {
        activeItems = await Promise.all(
          ptrRows.map((p) => kv.get<MerchantRecord>(p.kv_key, "json")),
        );
      } catch (err) {
        console.error("merchant_active_list_kv_error:", err instanceof Error ? err.message : String(err));
        return { ok: false, error: "商户目录快照读取暂时不可用，请稍后重试" };
      }
      for (let i = 0; i < ptrRows.length; i++) {
        const rec = activeItems[i];
        const dom = ptrRows[i]!.domain;
        // If snapshot is missing (null) while pointer exists, omit it; NEVER substitute legacy data!
        if (rec && rec.domain) {
          byDomain.set(dom, rec);
        }
      }
    }
  }

  // Only include legacy `merchant:<domain>` records on page 0 for domains CONFIRMED to have NO pointer in D1.
  if (pageOffset === 0) {
    let legacyKeys: Array<{ name: string }> = [];
    try {
      const list = await kv.list({ prefix: "merchant:", limit: 100 });
      legacyKeys = list.keys;
    } catch (err) {
      console.error("merchant_legacy_list_error:", err instanceof Error ? err.message : String(err));
      return { ok: false, error: "商户目录读取暂时不可用，请稍后重试" };
    }

    const candidateDomains: string[] = [];
    for (const k of legacyKeys) {
      const dom = k.name.slice("merchant:".length);
      if (dom && !pointerManagedDomains.has(dom)) {
        candidateDomains.push(dom);
      }
    }

    // Batch-confirm against D1 that candidate legacy domains do NOT have a pointer anywhere (even past pageLimit!)
    if (hasActiveClaimsTable && env.DB && candidateDomains.length > 0) {
      try {
        for (let i = 0; i < candidateDomains.length; i += 50) {
          const chunk = candidateDomains.slice(i, i + 50);
          const placeholders = chunk.map(() => "?").join(", ");
          const existingPtrs = await env.DB.prepare(
            `SELECT domain FROM merchant_active_claims WHERE domain IN (${placeholders})`,
          )
            .bind(...chunk)
            .all<{ domain: string }>();
          for (const row of existingPtrs.results ?? []) {
            pointerManagedDomains.add(row.domain);
          }
        }
      } catch (err) {
        console.error("merchant_legacy_ptr_check_error:", err instanceof Error ? err.message : String(err));
        return { ok: false, error: "商户目录状态校验暂时不可用，请稍后重试" };
      }
    }

    const allowedLegacyDomains = candidateDomains.filter((d) => !pointerManagedDomains.has(d));
    if (allowedLegacyDomains.length > 0) {
      try {
        const legacyItems = await Promise.all(
          allowedLegacyDomains.map((d) => kv.get<MerchantRecord>(`merchant:${d}`, "json")),
        );
        for (const m of legacyItems) {
          if (m && m.domain && !pointerManagedDomains.has(m.domain)) {
            byDomain.set(m.domain, m);
          }
        }
      } catch (err) {
        console.error("merchant_legacy_items_read_error:", err instanceof Error ? err.message : String(err));
        return { ok: false, error: "商户目录读取暂时不可用，请稍后重试" };
      }
    }
  }

  return { ok: true, records: Array.from(byDomain.values()) };
}

async function listKvNotices(kv: KVNamespace | undefined, domain?: string): Promise<MerchantNoticeRecord[]> {
  if (!kv) return [];
  try {
    const prefix = domain ? `notice_queue:${domain}:` : "notice_queue:";
    const list = await kv.list({ prefix, limit: 100 });
    const items = await Promise.all(
      list.keys.map((k) => kv.get<MerchantNoticeRecord>(k.name, "json").catch(() => null)),
    );
    return items.filter((n): n is MerchantNoticeRecord => Boolean(n && n.domain));
  } catch {
    return [];
  }
}

function sanitizeMerchantPublic(m: MerchantRecord) {
  return {
    domain: m.domain,
    brand_name: m.brand_name,
    status: m.status,
    tier: m.tier,
    method: m.ownership_proof?.method || "",
    verified_at: m.ownership_proof?.verified_at || "",
    sla: m.sla,
    suspend_reason: m.suspend_reason || "",
  };
}

/**
 * POST /api/v1/submit (and /api/submit alias)
 * Unified D1 intake for station inclusion, correction, sponsor inquiry, probe-key onboarding, or takedown.
 * Fail-closed on D1 write error (HTTP 503, accepted=false, receiptState="failed", no fake ticketId).
 */
merchantRoutes.post("/submit", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawText = await c.req.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return c.json({ ok: false, accepted: false, receiptState: "rejected", storedInKv: false, error: "请求体过大" }, 413);
  }
  let body: {
    kind?: string;
    domain?: string;
    pricing?: string;
    ratio?: string;
    contact?: string;
    note?: string;
    idempotencyKey?: string;
  };
  try {
    body = JSON.parse(rawText || "{}");
  } catch {
    return c.json({ ok: false, accepted: false, receiptState: "rejected", storedInKv: false, error: "JSON 格式无效" }, 400);
  }

  const idempotencyKey =
    (c.req.header("Idempotency-Key") || c.req.header("X-Idempotency-Key") || body.idempotencyKey || "").trim() ||
    undefined;

  const [submitterUsername, ipHash] = await Promise.all([
    getAuthenticatedUsername(c).catch(() => null),
    hashClientIp(c, c.env).catch(() => ""),
  ]);

  // Enforce hourly per-IP soft quota directly from D1 `intake_items` (0 KV writes; globally consistent across PoPs).
  // Allow idempotent retries for an already-recorded ticket from the same submitter before applying the new-ticket cap.
  if (ipHash && c.env.DB) {
    let isExistingIdempotentRetry = false;
    if (idempotencyKey) {
      const cleanIdem = idempotencyKey.replace(/[^\w.:-]/g, "").slice(0, 80);
      if (cleanIdem) {
        try {
          const dupRow = await c.env.DB.prepare(
            "SELECT id FROM intake_items WHERE source = 'submit' AND idempotency_key = ? AND ip_hash = ? LIMIT 1",
          )
            .bind(cleanIdem, ipHash)
            .first<{ id: string }>();
          isExistingIdempotentRetry = Boolean(dupRow?.id);
        } catch {
          // Let submitStationTicket handle storage errors
        }
      }
    }

    if (!isExistingIdempotentRetry) {
      let recentSubmits = 0;
      let retryAfterSec = 3600;
      try {
        const nowMs = Date.now();
        const oneHourAgoIso = new Date(nowMs - 3_600_000).toISOString();
        const cntRow = await c.env.DB.prepare(
          "SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest_at FROM intake_items WHERE source = 'submit' AND ip_hash = ? AND created_at >= ?",
        )
          .bind(ipHash, oneHourAgoIso)
          .first<{ cnt: number; oldest_at: string | null }>();
        recentSubmits = Number(cntRow?.cnt ?? 0);
        if (cntRow?.oldest_at) {
          const oldestMs = Date.parse(cntRow.oldest_at);
          if (Number.isFinite(oldestMs)) {
            retryAfterSec = Math.max(1, Math.min(3600, Math.ceil((oldestMs + 3_600_000 - nowMs) / 1000)));
          }
        }
      } catch {
        // If D1 is unavailable or table not yet created, let submitStationTicket handle fail-closed storage errors
      }
      if (recentSubmits >= SUBMIT_HOURLY_IP_LIMIT) {
        c.header("Retry-After", String(retryAfterSec));
        return c.json(
          {
            ok: false as const,
            accepted: false as const,
            receiptState: "rejected" as const,
            storedInKv: false as const,
            code: "rate_limited",
            error: "提交过于频繁，请稍后再试",
          },
          429,
        );
      }
    }
  }

  const res = await submitStationTicket(c.env, {
    kind: body.kind,
    domain: body.domain,
    pricing: body.pricing,
    ratio: body.ratio,
    contact: body.contact,
    note: body.note,
    idempotencyKey,
    submitterUsername,
    ipHash,
  });

  if (!res.ok) {
    return c.json(
      {
        ok: false as const,
        accepted: false as const,
        receiptState: res.receiptState ?? ("failed" as const),
        storedInKv: false as const,
        code: res.code,
        error: res.error,
      },
      res.status,
    );
  }

  if (!res.deduped && res.outboxId) {
    const deliver = deliverOutboxItem(c.env, res.outboxId).catch(() => null);
    try {
      c.executionCtx.waitUntil(deliver);
    } catch {
      // No ExecutionContext in unit tests
    }
  }

  return c.json(
    {
      ok: true as const,
      accepted: true as const,
      receiptState: "queued_d1" as const,
      storedInKv: false as const,
      deduped: Boolean(res.deduped),
      ticketId: res.item.externalId,
      itemId: res.item.id,
      kind: res.item.kind,
      domain: res.item.domain,
      receivedAt: res.item.createdAt,
      message: res.deduped
        ? `检测到重复提交，已复用原工单 ${res.item.externalId}（已入队等待人工复核）。`
        : `已入队工单 ${res.item.externalId}，将在后台收件箱按序人工复核；如需补充材料可通过邮箱关联此编号。`,
    },
    200,
  );
});

async function handleMerchantGet(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  const kv = c.env.AUTH_KV;
  const rawDom = c.req.query("domain") || c.req.query("host");

  if (rawDom) {
    const dom = normalizeClaimDomain(rawDom);
    if (!dom) return c.json({ ok: false, error: "无效或受限域名" }, 400);
    const activeRead = await readActiveMerchantRecord(c.env, dom);
    if (!activeRead.ok) {
      return c.json({ ok: false, error: activeRead.error }, 503);
    }
    const m = activeRead.record;
    const domNotices = await listKvNotices(kv, dom);
    return c.json({
      ok: true as const,
      enabled: Boolean(kv),
      kv_enabled: Boolean(kv),
      domain: dom,
      merchant: m ? sanitizeMerchantPublic(m) : null,
      notices: domNotices,
    });
  }

  const rawLimit = Number(c.req.query("limit") || 200);
  const rawOffset = Number(c.req.query("offset") || 0);
  const [merchantsRes, notices] = await Promise.all([
    listActiveMerchants(c.env, {
      limit: Number.isFinite(rawLimit) ? rawLimit : 200,
      offset: Number.isFinite(rawOffset) ? rawOffset : 0,
    }),
    listKvNotices(kv),
  ]);
  if (!merchantsRes.ok) {
    return c.json({ ok: false, error: merchantsRes.error }, 503);
  }
  const verified = merchantsRes.records.filter((m) => m.status === "verified").map(sanitizeMerchantPublic);
  const suspended = Array.from(STATIC_SUSPENDED_DOMAINS).sort();

  return c.json({
    ok: true as const,
    enabled: Boolean(kv),
    kv_enabled: Boolean(kv),
    verified_count: verified.length,
    notice_count: notices.filter((n) => n.status === "approved").length,
    pending_notice_count: notices.filter((n) => n.status === "pending_review").length,
    suspended_count: suspended.length,
    merchants: verified,
    suspended,
  });
}

async function handleMerchantPost(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  const rawText = await c.req.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return c.json({ ok: false, error: "请求体过大" }, 413);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawText || "{}") as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "JSON 格式无效" }, 400);
  }

  const action = String(body.action || "").trim();
  const dom = normalizeClaimDomain(body.domain);
  if (!dom) {
    return c.json({ ok: false, error: "请填写真实公网域名（拒绝内网/IP）" }, 400);
  }

  if (await isDomainSuspended(c.env, dom)) {
    return c.json(
      { ok: false, error: `${dom} 曾触发防造假/风控熔断，当前禁止自助认领或发布活动` },
      403,
    );
  }

  const kv = c.env.AUTH_KV;
  const ipHash = await hashClientIp(c, c.env).catch(() => "");

  if (action === "init_claim") {
    const quota = await consumeHourlyIpQuota(
      c.env,
      "mclaim_init",
      ipHash,
      MERCHANT_INIT_CLAIM_HOURLY_IP_LIMIT,
    );
    if (!quota.allowed) {
      c.header("Retry-After", String(quota.retryAfterSec));
      return c.json({ ok: false, error: "认领初始化过于频繁，请稍后再试" }, 429);
    }
    const rawMethod = String(body.method || "well_known_txt");
    const method: ProofMethod = (PROOF_METHODS as readonly string[]).includes(rawMethod)
      ? (rawMethod as ProofMethod)
      : "well_known_txt";
    const claimId = `mcl_${randomCode(12)}`;
    const code = randomCode(12);
    const marker = expectedMarker(dom, code);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + 1_800_000;
    // Mint the one-time management token upfront at init_claim and bind ONLY its SHA-256 digest to this claim.
    // The token stays inactive until ownership verification succeeds and activates this claim; delivering it once
    // at init_claim ensures retries after a 503 storage hiccup never leave the verified owner without their token.
    const issuedManageToken = kv ? `agm_${randomCode(16)}` : null;
    const manageTokenSha256 = issuedManageToken ? await sha256Hex(issuedManageToken) : null;
    let claimVersion = 1;

    if (c.env.DB) {
      try {
        await ensureMerchantClaimChallengesTable(c.env.DB);
        const initBatch = await c.env.DB.batch([
          c.env.DB.prepare(
            `INSERT INTO merchant_claim_challenges (
               claim_id, domain, claim_version, method, code, status, manage_token_sha256,
               expires_at_ms, created_at_ms, updated_at_ms
             ) VALUES (
               ?, ?,
               COALESCE((SELECT MAX(claim_version) FROM merchant_claim_challenges WHERE domain = ?), 0) + 1,
               ?, ?, 'pending', ?, ?, ?, ?
             )`,
          ).bind(claimId, dom, dom, method, code, manageTokenSha256, expiresAtMs, nowMs, nowMs),
          c.env.DB.prepare("SELECT claim_version FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1").bind(
            claimId,
          ),
        ]);
        const vRow = initBatch[1]?.results?.[0] as { claim_version?: number } | undefined;
        claimVersion = Math.max(1, Math.trunc(Number(vRow?.claim_version) || 1));
      } catch (err) {
        console.error("merchant_init_claim_db_error:", err instanceof Error ? err.message : String(err));
        return c.json({ ok: false, error: "认领挑战初始化失败，请稍后重试" }, 503);
      }
    } else if (kv) {
      await kv.put(
        `challenge:${dom}:${code}`,
        JSON.stringify({
          claim_id: claimId,
          claim_version: claimVersion,
          domain: dom,
          method,
          manage_token_sha256: manageTokenSha256,
          created_at: nowMs,
          expires_at_ms: expiresAtMs,
        }),
        { expirationTtl: 1800 },
      );
    }
    const instructionsMap: Record<ProofMethod, string> = {
      well_known_txt: `在 https://${dom}/.well-known/agentied-verify.txt 放置纯文本：${marker}`,
      dns_txt: `添加 DNS TXT 记录 _agentied-verify.${dom} 值为：${marker}`,
      status_notice: `将标记 ${marker} 临时写入站点公开公告（/api/status notice 或 settings/public）`,
    };
    const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --no-tamper-pledge --approve`;
    return c.json({
      ok: true as const,
      action,
      claim_id: claimId,
      claim_version: claimVersion,
      domain: dom,
      method,
      code,
      marker,
      manage_token: issuedManageToken,
      kv_enabled: Boolean(kv),
      instructions: instructionsMap[method],
      cli_preview: cli,
    });
  }

  if (action === "verify_claim") {
    const quota = await consumeHourlyIpQuota(
      c.env,
      "mclaim_verify",
      ipHash,
      MERCHANT_VERIFY_CLAIM_HOURLY_IP_LIMIT,
    );
    if (!quota.allowed) {
      c.header("Retry-After", String(quota.retryAfterSec));
      return c.json({ ok: false, error: "核验尝试过于频繁，请稍后再试" }, 429);
    }
    const rawMethod = String(body.method || "well_known_txt");
    const method: ProofMethod = (PROOF_METHODS as readonly string[]).includes(rawMethod)
      ? (rawMethod as ProofMethod)
      : "well_known_txt";
    const code = String(body.code || "").trim();
    if (!body.no_tamper_pledge) {
      return c.json({ ok: false, error: "必须勾选承诺不造假、不混池且接受客观独立打分" }, 400);
    }

    const db = c.env.DB;
    const challengeKey = `challenge:${dom}:${code}`;
    const formatCompletedReceipt = async (
      claimId: string | null,
      claimVersion: number | null,
      saved: SavedClaimReceipt,
    ) => {
      let activeClaimId: string | null = null;
      if (db && saved.kv_saved) {
        try {
          const ptr = await db
            .prepare("SELECT active_claim_id FROM merchant_active_claims WHERE domain = ? LIMIT 1")
            .bind(dom)
            .first<{ active_claim_id: string }>();
          activeClaimId = ptr?.active_claim_id ?? null;
        } catch (err) {
          console.error("merchant_completed_ptr_read_error:", err instanceof Error ? err.message : String(err));
          return c.json(
            {
              ok: false,
              action,
              claim_id: claimId,
              domain: dom,
              verified: false,
              error: "认领生效版本确认暂时不可用，请稍后重试",
            },
            503,
          );
        }
      } else if (kv && saved.kv_saved) {
        activeClaimId = claimId;
      }
      return c.json({
        ok: true as const,
        action,
        claim_id: claimId,
        claim_version: claimVersion,
        domain: dom,
        verified: saved.status === "verified",
        status: saved.status,
        proof_verified: true,
        already_completed: true,
        superseded: Boolean(saved.kv_saved && claimId && activeClaimId && activeClaimId !== claimId),
        active_claim_id: activeClaimId,
        kv_saved: saved.kv_saved,
        manage_token: null,
        claim: saved.claim,
        cli_archive_cmd: saved.cli_archive_cmd,
      });
    };

    const finalizePersistingClaim = async (
      claimDb: D1Database,
      claimId: string,
      claimVersion: number,
      lockToken: string,
      stagedMerchantJson: string | null,
      saved: SavedClaimReceipt,
      isRetryResume: boolean,
    ): Promise<Response> => {
      const claimKvKey = `merchant_claim:${dom}:${claimId}`;
      const releasePersistingLock = async () => {
        await claimDb
          .prepare(
            "UPDATE merchant_claim_challenges SET lock_token = NULL, updated_at_ms = ? WHERE claim_id = ? AND status = 'persisting' AND lock_token = ?",
          )
          .bind(Date.now(), claimId, lockToken)
          .run()
          .catch(() => undefined);
      };

      // Fail closed if this staged claim requires KV persistence (`saved.kv_saved`) but KV binding or staged snapshot is missing:
      // NEVER complete the claim or advance `merchant_active_claims` to an unwritten KV key!
      if (saved.kv_saved && (!kv || !stagedMerchantJson)) {
        await releasePersistingLock();
        return c.json(
          {
            ok: false,
            action,
            claim_id: claimId,
            domain: dom,
            verified: false,
            error: "认领快照存储暂不可用，原待同步状态已保留，请稍后重试",
          },
          503,
        );
      }

      // Write immutable per-claim KV snapshot (`merchant_claim:<domain>:<claimId>`) so older claims
      // can NEVER overwrite a newer claim's snapshot for the same domain.
      if (kv && stagedMerchantJson) {
        try {
          await kv.put(claimKvKey, stagedMerchantJson);
        } catch (err) {
          await releasePersistingLock();
          console.error("merchant_verify_claim_kv_write_error:", err instanceof Error ? err.message : String(err));
          return c.json(
            {
              ok: false,
              action,
              claim_id: claimId,
              domain: dom,
              verified: false,
              error: "认领结果保存失败，原申请状态已保留，请稍后重试完成同步",
            },
            503,
          );
        }
      }

      // Single D1 transaction: mark claim completed AND advance domain active pointer ONLY if claim_version is strictly newer!
      let completedChanges = 0;
      let activePtr: MerchantActiveClaimRow | undefined;
      let completeErr: unknown = null;
      const doneNowMs = Date.now();
      try {
        const batchRes = await claimDb.batch([
          claimDb
            .prepare(
              `UPDATE merchant_claim_challenges
               SET status = 'completed',
                   staged_merchant_json = NULL,
                   lock_token = NULL,
                   updated_at_ms = ?
               WHERE claim_id = ?
                 AND status = 'persisting'
                 AND lock_token = ?`,
            )
            .bind(doneNowMs, claimId, lockToken),
          claimDb
            .prepare(
              `INSERT OR IGNORE INTO merchant_active_claims (
                 domain, active_claim_id, active_version, kv_key, updated_at_ms
               )
               SELECT ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM merchant_claim_challenges WHERE claim_id = ? AND status = 'completed'
               )`,
            )
            .bind(dom, claimId, claimVersion, claimKvKey, doneNowMs, claimId),
          claimDb
            .prepare(
              `UPDATE merchant_active_claims
               SET active_claim_id = ?,
                   active_version = ?,
                   kv_key = ?,
                   updated_at_ms = ?
               WHERE domain = ?
                 AND active_version < ?
                 AND EXISTS (
                   SELECT 1 FROM merchant_claim_challenges WHERE claim_id = ? AND status = 'completed'
                 )`,
            )
            .bind(claimId, claimVersion, claimKvKey, doneNowMs, dom, claimVersion, claimId),
          claimDb
            .prepare(
              "SELECT domain, active_claim_id, active_version, kv_key, updated_at_ms FROM merchant_active_claims WHERE domain = ? LIMIT 1",
            )
            .bind(dom),
        ]);
        completedChanges = Number(batchRes[0]?.meta?.changes ?? 0);
        activePtr = batchRes[3]?.results?.[0] as MerchantActiveClaimRow | undefined;
      } catch (err) {
        completeErr = err;
      }

      if (completeErr || completedChanges !== 1) {
        if (completeErr) {
          console.error(
            "merchant_verify_claim_complete_d1_error:",
            completeErr instanceof Error ? completeErr.message : String(completeErr),
          );
        }
        try {
          const confirmed = await claimDb
            .prepare("SELECT status, result_json FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1")
            .bind(claimId)
            .first<{ status: string; result_json: string | null }>();
          if (confirmed?.status === "completed" && confirmed.result_json) {
            const parsedSaved = JSON.parse(confirmed.result_json) as SavedClaimReceipt;
            return formatCompletedReceipt(claimId, claimVersion, parsedSaved);
          }
        } catch {
          // Unable to confirm D1 completion — fall through to retryable 503
        }
        await releasePersistingLock();
        return c.json(
          {
            ok: false,
            action,
            claim_id: claimId,
            domain: dom,
            verified: false,
            error: "认领完成状态尚未确认持久化，请稍后重试同步",
          },
          503,
        );
      }

      if (kv) {
        await kv.delete(challengeKey).catch(() => undefined);
      }

      const activeClaimId = activePtr?.active_claim_id ?? (kv ? claimId : null);
      return c.json({
        ok: true as const,
        action,
        claim_id: claimId,
        claim_version: claimVersion,
        domain: dom,
        verified: saved.status === "verified",
        status: saved.status,
        proof_verified: true,
        already_completed: isRetryResume,
        superseded: Boolean(kv && activeClaimId && activeClaimId !== claimId),
        active_claim_id: activeClaimId,
        kv_saved: saved.kv_saved,
        manage_token: null,
        claim: saved.claim,
        cli_archive_cmd: saved.cli_archive_cmd,
      });
    };

    let lockedClaimId: string | null = null;
    let lockedClaimVersion = 1;
    let lockedToken: string | null = null;
    let boundManageTokenSha256: string | null = null;

    if (db) {
      const nowMs = Date.now();
      let row: MerchantClaimChallengeRow | null = null;
      try {
        await ensureMerchantClaimChallengesTable(db);
        row = await db
          .prepare("SELECT * FROM merchant_claim_challenges WHERE domain = ? AND code = ? LIMIT 1")
          .bind(dom, code)
          .first<MerchantClaimChallengeRow>();
      } catch (err) {
        console.error("merchant_verify_claim_db_read_error:", err instanceof Error ? err.message : String(err));
        return c.json(
          { ok: false, action, domain: dom, verified: false, error: "认领存储暂时不可用，请稍后重试" },
          503,
        );
      }

      if (!row) {
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            error: "核验挑战码不存在或已过期，请先重新生成挑战码",
          },
          422,
        );
      }
      if (row.method !== method) {
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            error: "核验方式与初始化挑战码不一致，请使用原核验方式或重新生成挑战码",
          },
          422,
        );
      }
      const rowVersion = Math.max(1, Math.trunc(Number(row.claim_version) || 1));
      if (row.status === "completed" && row.result_json) {
        try {
          const saved = JSON.parse(row.result_json) as SavedClaimReceipt;
          return formatCompletedReceipt(row.claim_id, rowVersion, saved);
        } catch {
          return c.json(
            { ok: false, action, domain: dom, verified: false, error: "该挑战码已完成认领，请重新初始化" },
            409,
          );
        }
      }

      if (kv && !row.manage_token_sha256) {
        return c.json(
          {
            ok: false,
            action,
            claim_id: row.claim_id,
            domain: dom,
            verified: false,
            error: "该历史认领申请未绑定初始管理凭据，请重新初始化挑战码并保存凭据后再核验",
          },
          422,
        );
      }

      const staleBeforeMs = nowMs - MERCHANT_CLAIM_PROCESSING_STALE_MS;

      // Resume previously staged `persisting` claim idempotently WITHOUT regenerating manage_token or altering newer active domain records!
      if (row.status === "persisting" && row.result_json) {
        let saved: SavedClaimReceipt;
        try {
          saved = JSON.parse(row.result_json) as SavedClaimReceipt;
        } catch {
          return c.json(
            { ok: false, action, domain: dom, verified: false, error: "认领待同步数据损坏，请重新初始化" },
            503,
          );
        }
        const resumeLockToken = randomCode(16);
        const resumeLockRes = await db
          .prepare(
            `UPDATE merchant_claim_challenges
             SET lock_token = ?, updated_at_ms = ?
             WHERE claim_id = ?
               AND status = 'persisting'
               AND (lock_token IS NULL OR updated_at_ms <= ?)`,
          )
          .bind(resumeLockToken, nowMs, row.claim_id, staleBeforeMs)
          .run();
        if (Number(resumeLockRes.meta?.changes ?? 0) !== 1) {
          const latest = await db
            .prepare("SELECT status, result_json FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1")
            .bind(row.claim_id)
            .first<{ status: string; result_json: string | null }>();
          if (latest?.status === "completed" && latest.result_json) {
            return formatCompletedReceipt(row.claim_id, rowVersion, JSON.parse(latest.result_json) as SavedClaimReceipt);
          }
          return c.json(
            {
              ok: false,
              action,
              domain: dom,
              verified: false,
              error: "该认领结果正在同步保存中，请稍候刷新查看结果",
            },
            409,
          );
        }
        return finalizePersistingClaim(
          db,
          row.claim_id,
          rowVersion,
          resumeLockToken,
          row.staged_merchant_json,
          saved,
          true,
        );
      }

      if (Number(row.expires_at_ms) <= nowMs) {
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            error: "核验挑战码已过期，请重新生成挑战码",
          },
          422,
        );
      }

      // Fenced CAS lock: assign a unique `lock_token` per processing attempt so stale workers can NEVER interfere with a newer takeover.
      const attemptLockToken = randomCode(16);
      const lockRes = await db
        .prepare(
          `UPDATE merchant_claim_challenges
           SET status = 'processing', lock_token = ?, updated_at_ms = ?
           WHERE claim_id = ?
             AND expires_at_ms > ?
             AND (status = 'pending' OR (status = 'processing' AND updated_at_ms <= ?))`,
        )
        .bind(attemptLockToken, nowMs, row.claim_id, nowMs, staleBeforeMs)
        .run();

      if (Number(lockRes.meta?.changes ?? 0) !== 1) {
        const latest = await db
          .prepare("SELECT status, result_json, expires_at_ms FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1")
          .bind(row.claim_id)
          .first<{ status: string; result_json: string | null; expires_at_ms: number }>();
        if (latest?.status === "completed" && latest.result_json) {
          const saved = JSON.parse(latest.result_json) as SavedClaimReceipt;
          return formatCompletedReceipt(row.claim_id, rowVersion, saved);
        }
        if (latest?.status === "processing" || latest?.status === "persisting") {
          return c.json(
            {
              ok: false,
              action,
              domain: dom,
              verified: false,
              error: "该认领核验正在处理中，请稍候刷新查看结果",
            },
            409,
          );
        }
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            error: "核验挑战码已过期，请重新生成挑战码",
          },
          422,
        );
      }
      lockedClaimId = row.claim_id;
      lockedClaimVersion = rowVersion;
      lockedToken = attemptLockToken;
      boundManageTokenSha256 = row.manage_token_sha256;
    } else if (kv) {
      let existingChallenge: string | null = null;
      try {
        existingChallenge = await kv.get(challengeKey);
      } catch (err) {
        console.error("merchant_verify_claim_kv_read_error:", err instanceof Error ? err.message : String(err));
        return c.json(
          { ok: false, action, domain: dom, verified: false, error: "认领存储暂时不可用，请稍后重试" },
          503,
        );
      }
      if (!existingChallenge) {
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            error: "核验挑战码不存在或已过期，请先重新生成挑战码",
          },
          422,
        );
      }
      try {
        const parsed = JSON.parse(existingChallenge) as {
          domain?: string;
          method?: string;
          manage_token_sha256?: string;
        };
        if (parsed.domain !== dom || parsed.method !== method) {
          return c.json(
            {
              ok: false,
              action,
              domain: dom,
              verified: false,
              error: "核验方式或域名与初始化挑战码不一致，请重新核对",
            },
            422,
          );
        }
        if (!parsed.manage_token_sha256) {
          return c.json(
            {
              ok: false,
              action,
              domain: dom,
              verified: false,
              error: "该历史认领申请未绑定初始管理凭据，请重新生成挑战码后再核验",
            },
            422,
          );
        }
        boundManageTokenSha256 = parsed.manage_token_sha256;
      } catch {
        return c.json(
          { ok: false, action, domain: dom, verified: false, error: "核验挑战码状态异常，请重新生成" },
          422,
        );
      }
    }

    const releaseProcessingLock = async () => {
      if (db && lockedClaimId && lockedToken) {
        await db
          .prepare(
            "UPDATE merchant_claim_challenges SET status = 'pending', lock_token = NULL, updated_at_ms = ? WHERE claim_id = ? AND status = 'processing' AND lock_token = ?",
          )
          .bind(Date.now(), lockedClaimId, lockedToken)
          .run()
          .catch(() => undefined);
      }
    };

    let stageCommitted = false;
    try {
      const res = await verifyOwnershipProof(dom, method, code);
      if (!res.ok) {
        return c.json(
          {
            ok: false,
            action,
            domain: dom,
            verified: false,
            proof: res.proof,
            error: `所有权核验未通过：${res.proof.reason}`,
          },
          422,
        );
      }

      const brand = cleanText(body.brand_name || dom, 40) || dom;
      const qq = cleanText(body.qq_group || "", 32);
      const tg = cleanText(body.telegram || "", 60);
      const usageTier = USAGE_TIERS.has(String(body.daily_usage_tier || "")) ? String(body.daily_usage_tier) : "";
      const rawStatusUrl = String(body.public_status_url || "").trim();
      const safeStatusUrl = rawStatusUrl ? isSafeNoticeCta(rawStatusUrl, dom) : "";
      const pubStatusUrl = safeStatusUrl && safeStatusUrl.startsWith("https://") ? safeStatusUrl : "";

      const claimStatus: "verified" | "pending_review" = kv ? "verified" : "pending_review";
      const claimRec: MerchantRecord = {
        domain: dom,
        brand_name: brand,
        status: claimStatus,
        tier: "claimed",
        official_url: `https://${dom}/`,
        daily_usage_tier: usageTier,
        public_status_url: pubStatusUrl,
        public_contact: { ...(qq ? { qq_group: qq } : {}), ...(tg ? { telegram: tg } : {}) },
        ownership_proof: res.proof,
        sla: {
          no_tamper_pledge: true,
          open_readonly_pricing: Boolean(body.open_pricing),
          probe_key_submitted: Boolean(body.probe_key),
          pledge_accepted_at: res.proof.verified_at,
        },
      };

      const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --brand "${brand}" --no-tamper-pledge --approve`;
      const publicClaim = sanitizeMerchantPublic(claimRec);
      const savedReceipt: SavedClaimReceipt = {
        status: claimStatus,
        kv_saved: Boolean(kv),
        claim: publicClaim,
        cli_archive_cmd: cli,
      };

      if (kv && boundManageTokenSha256) {
        claimRec.manage_token_sha256 = boundManageTokenSha256;
      }
      const stagedMerchantJson = kv ? JSON.stringify(claimRec) : null;

      if (db && lockedClaimId && lockedToken) {
        if (kv) {
          // Freeze the unique merchant payload (using the digest bound at init_claim) + public receipt in D1
          // BEFORE touching KV, fenced by `lock_token` so stale displaced workers can NEVER write KV or alter state.
          const stageRes = await db
            .prepare(
              `UPDATE merchant_claim_challenges
               SET status = 'persisting',
                   staged_merchant_json = ?,
                   result_json = ?,
                   updated_at_ms = ?
               WHERE claim_id = ?
                 AND status = 'processing'
                 AND lock_token = ?`,
            )
            .bind(stagedMerchantJson, JSON.stringify(savedReceipt), Date.now(), lockedClaimId, lockedToken)
            .run();

          if (Number(stageRes.meta?.changes ?? 0) !== 1) {
            stageCommitted = true;
            const latest = await db
              .prepare("SELECT status, result_json FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1")
              .bind(lockedClaimId)
              .first<{ status: string; result_json: string | null }>()
              .catch(() => null);
            if (latest?.status === "completed" && latest.result_json) {
              return formatCompletedReceipt(
                lockedClaimId,
                lockedClaimVersion,
                JSON.parse(latest.result_json) as SavedClaimReceipt,
              );
            }
            return c.json(
              {
                ok: false,
                action,
                claim_id: lockedClaimId,
                domain: dom,
                verified: false,
                error: "该认领核验已被更新请求接手，请刷新查看最新状态",
              },
              409,
            );
          }

          stageCommitted = true;
          return finalizePersistingClaim(
            db,
            lockedClaimId,
            lockedClaimVersion,
            lockedToken,
            stagedMerchantJson,
            savedReceipt,
            false,
          );
        }

        // No-KV deployment: transition `processing` -> `completed` atomically with strict lock_token + changes === 1 check
        let noKvChanges = 0;
        let noKvErr: unknown = null;
        try {
          const doneRes = await db
            .prepare(
              `UPDATE merchant_claim_challenges
               SET status = 'completed',
                   result_json = ?,
                   lock_token = NULL,
                   updated_at_ms = ?
               WHERE claim_id = ?
                 AND status = 'processing'
                 AND lock_token = ?`,
            )
            .bind(JSON.stringify(savedReceipt), Date.now(), lockedClaimId, lockedToken)
            .run();
          noKvChanges = Number(doneRes.meta?.changes ?? 0);
        } catch (err) {
          noKvErr = err;
        }
        if (noKvErr || noKvChanges !== 1) {
          const latest = await db
            .prepare("SELECT status, result_json FROM merchant_claim_challenges WHERE claim_id = ? LIMIT 1")
            .bind(lockedClaimId)
            .first<{ status: string; result_json: string | null }>()
            .catch(() => null);
          if (latest?.status === "completed" && latest.result_json) {
            stageCommitted = true;
            return formatCompletedReceipt(
              lockedClaimId,
              lockedClaimVersion,
              JSON.parse(latest.result_json) as SavedClaimReceipt,
            );
          }
          return c.json(
            {
              ok: false,
              action,
              claim_id: lockedClaimId,
              domain: dom,
              verified: false,
              error: noKvErr ? "认领结果持久化失败，请稍后重试" : "该认领核验已被更新请求接手，请刷新查看状态",
            },
            noKvErr ? 503 : 409,
          );
        }
        stageCommitted = true;
        return c.json({
          ok: true as const,
          action,
          claim_id: lockedClaimId,
          claim_version: lockedClaimVersion,
          domain: dom,
          verified: false,
          status: "pending_review" as const,
          proof_verified: true,
          kv_saved: false,
          manage_token: null,
          claim: publicClaim,
          cli_archive_cmd: cli,
        });
      }

      // KV-only fallback (no D1 binding)
      if (kv && stagedMerchantJson) {
        try {
          await kv.put(`merchant:${dom}`, stagedMerchantJson);
        } catch (err) {
          console.error("merchant_verify_claim_kv_write_error:", err instanceof Error ? err.message : String(err));
          return c.json(
            {
              ok: false,
              action,
              domain: dom,
              verified: false,
              error: "认领结果保存失败，原挑战码仍有效，请稍后重试",
            },
            503,
          );
        }
        await kv.delete(challengeKey).catch(() => undefined);
      }

      return c.json({
        ok: true as const,
        action,
        claim_id: lockedClaimId,
        claim_version: lockedClaimVersion,
        domain: dom,
        verified: claimStatus === "verified",
        status: claimStatus,
        proof_verified: true,
        kv_saved: Boolean(kv),
        manage_token: null,
        claim: publicClaim,
        cli_archive_cmd: cli,
      });
    } finally {
      if (!stageCommitted) {
        await releaseProcessingLock();
      }
    }
  }

  if (action === "publish_notice") {
    const quota = await consumeHourlyIpQuota(
      c.env,
      "mclaim_notice",
      ipHash,
      MERCHANT_NOTICE_HOURLY_IP_LIMIT,
    );
    if (!quota.allowed) {
      c.header("Retry-After", String(quota.retryAfterSec));
      return c.json({ ok: false, error: "活动提交过于频繁，请稍后再试" }, 429);
    }
    const activeRead = await readActiveMerchantRecord(c.env, dom);
    if (!activeRead.ok) {
      return c.json({ ok: false, error: activeRead.error }, 503);
    }
    const kvM = activeRead.record;
    if (!kvM || kvM.status !== "verified") {
      return c.json({ ok: false, error: "请先完成域名所有权核验认领后再提交活动" }, 403);
    }
    const authHdr = String(c.req.header("Authorization") || "");
    const tok = authHdr.replace(/^Bearer\s+/i, "").trim();
    if (!tok || (await sha256Hex(tok)) !== kvM.manage_token_sha256) {
      return c.json({ ok: false, error: "缺少有效商家认领令牌（Authorization: Bearer agm_...）" }, 401);
    }

    const kind = String(body.kind || "").trim().toLowerCase();
    if (!NOTICE_KINDS.has(kind)) {
      return c.json({ ok: false, error: `无效的通知类型：${kind}` }, 400);
    }
    const rawTitle = String(body.title || "");
    const rawSummary = String(body.summary || "");
    if (SECRET_LEAK_RE.test(rawTitle) || SECRET_LEAK_RE.test(rawSummary)) {
      return c.json({ ok: false, error: "禁止在活动文案中包含密钥或敏感令牌" }, 400);
    }
    if (MISLEADING_RE.test(`${rawTitle} ${rawSummary}`)) {
      return c.json({ ok: false, error: "活动文案包含禁止的绝对化/夸大营销词（如唯一官方、100%保真等）" }, 400);
    }
    if (kind !== "maintenance" && PROMO_NEG_RE.test(`${rawTitle} ${rawSummary}`)) {
      return c.json({ ok: false, error: "停服/维护/涨价类文案请选用 maintenance 维护公告类型" }, 400);
    }

    const title = cleanText(rawTitle, 60);
    const summary = cleanText(rawSummary, 160);
    if (title.length < 4) return c.json({ ok: false, error: "活动标题至少 4 个字" }, 400);
    if (summary.length < 8) return c.json({ ok: false, error: "活动详情说明至少 8 个字" }, 400);

    const ctaUrl = isSafeNoticeCta(body.cta_url, dom);
    if (!ctaUrl) {
      return c.json({ ok: false, error: "跳转外链必须为已认领域名同域 HTTPS 地址（或留空默认站内档案页）" }, 400);
    }

    const days = Math.min(MAX_NOTICE_DAYS, Math.max(1, Math.floor(Number(body.days || 14) || 14)));
    const nowMs = Date.now();
    const existing = await listKvNotices(kv, dom);
    const activeCnt = existing.filter(
      (n) => (n.status === "approved" || n.status === "pending_review") && Date.parse(n.expires_at || "") > nowMs,
    ).length;
    if (activeCnt >= MAX_ACTIVE_NOTICES) {
      return c.json({ ok: false, error: `每站最多同时存在 ${MAX_ACTIVE_NOTICES} 条生效/待审活动` }, 400);
    }

    const noticeId = `mn_${(await sha256Hex(`${dom}:${title}:${nowMs}`)).slice(0, 10)}`;
    const savedNotice: MerchantNoticeRecord = {
      id: noticeId,
      domain: dom,
      kind,
      title,
      summary,
      cta_url: ctaUrl,
      starts_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + days * 86_400_000).toISOString(),
      days,
      status: "pending_review",
    };

    if (kv) {
      await kv.put(`notice_queue:${dom}:${noticeId}`, JSON.stringify(savedNotice), {
        expirationTtl: MAX_NOTICE_DAYS * 86_400,
      });
    }

    const cli = `python tools/merchants.py publish-notice --domain ${dom} --kind ${savedNotice.kind} --title "${savedNotice.title}" --summary "${savedNotice.summary}" --cta-url "${savedNotice.cta_url}" --days ${savedNotice.days} --approve`;
    return c.json({
      ok: true as const,
      action,
      domain: dom,
      kv_queued: Boolean(kv),
      notice: savedNotice,
      cli_archive_cmd: cli,
    });
  }

  return c.json({ ok: false, error: `未知 action: ${action}` }, 400);
}

merchantRoutes.get("/merchant", handleMerchantGet);
merchantRoutes.post("/merchant", handleMerchantPost);
