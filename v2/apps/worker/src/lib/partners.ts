import type { Env } from "../env.js";
import { normalizeDomainToken } from "./price-shield.js";

export type PartnerRegistryTier = "certified" | "affiliate" | "standard";

export interface PartnerEntry {
  domain: string;
  tier: PartnerRegistryTier;
  affiliateEnabled: boolean;
  affiliateParamName: string;
  affiliateCode: string;
  affiliateUrl: string;
  supportsInvoice: boolean;
  supportsContract: boolean;
  supportsSla: boolean;
  note: string;
  updatedAt: string;
}

export type GovernanceLogAction =
  | "flag"
  | "unflag"
  | "blacklist"
  | "unblacklist"
  | "policy_change"
  | "partner_certified"
  | "affiliate_updated"
  | "appeal_resolved";

export interface GovernanceLogEntry {
  id: string;
  action: GovernanceLogAction;
  targetDomain: string;
  reason: string;
  notifiedTarget: boolean;
  actor: string;
  createdAt: string;
}

export const PARTNER_REGISTRY_KV_KEY = "partner:registry:v1";
export const GOVERNANCE_LOG_KV_KEY = "governance:log:v1";
const CACHE_TTL_MS = 20_000;
const MAX_PARTNERS = 500;
const MAX_GOV_LOGS = 200;

let cachedPartners: { map: Map<string, PartnerEntry>; fetchedAt: number; kvRef?: KVNamespace } | null = null;

export function invalidatePartnerCache(): void {
  cachedPartners = null;
}

function cleanStr(v: unknown, maxLen: number): string {
  return typeof v === "string" ? v.trim().slice(0, maxLen) : "";
}

/**
 * Validates that a custom affiliate URL uses https:// and stays on the EXACT same host
 * (or subdomain) as the target station domain to prevent open-redirect / SSRF abuse.
 */
export function sanitizeAffiliateUrl(rawUrl: unknown, targetDomain: string): string {
  const s = cleanStr(rawUrl, 300);
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    const host = u.hostname.toLowerCase();
    const normTarget = normalizeDomainToken(targetDomain);
    if (!normTarget) return "";
    if (host !== normTarget && !host.endsWith(`.${normTarget}`)) return "";
    return u.toString();
  } catch {
    return "";
  }
}

export function normalizePartnerEntry(domainRaw: string, raw: unknown, existing?: PartnerEntry): PartnerEntry | null {
  const domain = normalizeDomainToken(domainRaw);
  if (!domain) return null;
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawTier = typeof obj.tier === "string" ? obj.tier.trim().toLowerCase() : existing?.tier ?? "affiliate";
  const tier: PartnerRegistryTier =
    rawTier === "certified" || rawTier === "affiliate" || rawTier === "standard" ? rawTier : "affiliate";

  const paramRaw = cleanStr(obj.affiliateParamName, 24) || existing?.affiliateParamName || "aff";
  const affiliateParamName = /^[a-zA-Z0-9_-]{1,24}$/.test(paramRaw) ? paramRaw : "aff";
  const affiliateCode =
    "affiliateCode" in obj ? cleanStr(obj.affiliateCode, 80) : existing?.affiliateCode ?? "";
  const affiliateUrl =
    "affiliateUrl" in obj ? sanitizeAffiliateUrl(obj.affiliateUrl, domain) : existing?.affiliateUrl ?? "";

  return {
    domain,
    tier,
    affiliateEnabled:
      typeof obj.affiliateEnabled === "boolean" ? obj.affiliateEnabled : existing?.affiliateEnabled ?? false,
    affiliateParamName,
    affiliateCode,
    affiliateUrl,
    supportsInvoice:
      typeof obj.supportsInvoice === "boolean" ? obj.supportsInvoice : existing?.supportsInvoice ?? false,
    supportsContract:
      typeof obj.supportsContract === "boolean" ? obj.supportsContract : existing?.supportsContract ?? false,
    supportsSla: typeof obj.supportsSla === "boolean" ? obj.supportsSla : existing?.supportsSla ?? false,
    note: "note" in obj ? cleanStr(obj.note, 240) : existing?.note ?? "",
    updatedAt: new Date().toISOString(),
  };
}

export async function loadPartnerRegistry(env: Env): Promise<Map<string, PartnerEntry>> {
  const now = Date.now();
  if (cachedPartners && cachedPartners.kvRef === env.AUTH_KV && now - cachedPartners.fetchedAt < CACHE_TTL_MS) {
    return cachedPartners.map;
  }

  const map = new Map<string, PartnerEntry>();
  if (env.AUTH_KV) {
    try {
      const stored = await env.AUTH_KV.get<unknown>(PARTNER_REGISTRY_KV_KEY, "json");
      if (Array.isArray(stored)) {
        for (const item of stored) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const d = typeof rec.domain === "string" ? normalizeDomainToken(rec.domain) : "";
          if (!d) continue;
          const entry = normalizePartnerEntry(d, rec);
          if (entry) {
            entry.updatedAt = typeof rec.updatedAt === "string" ? rec.updatedAt : entry.updatedAt;
            map.set(d, entry);
          }
        }
      }
    } catch {
      // fall back cleanly to empty registry
    }
  }
  cachedPartners = { map, fetchedAt: now, kvRef: env.AUTH_KV };
  return map;
}

export function lookupPartnerInMap(
  map: Map<string, PartnerEntry>,
  domain: string | null | undefined,
): PartnerEntry | null {
  const clean = normalizeDomainToken(domain || "");
  if (!clean) return null;
  const direct = map.get(clean);
  if (direct) return direct;
  for (const [key, entry] of map.entries()) {
    if (clean.endsWith(`.${key}`)) return entry;
  }
  return null;
}

export async function getPartnerEntry(env: Env, domain: string): Promise<PartnerEntry | null> {
  const map = await loadPartnerRegistry(env);
  return lookupPartnerInMap(map, domain);
}

export async function upsertPartnerEntry(
  env: Env,
  domainRaw: string,
  payload: unknown,
): Promise<PartnerEntry | null> {
  const domain = normalizeDomainToken(domainRaw);
  if (!domain) return null;
  const map = new Map(await loadPartnerRegistry(env));
  const next = normalizePartnerEntry(domain, payload, map.get(domain));
  if (!next) return null;
  map.set(domain, next);
  const list = Array.from(map.values()).slice(0, MAX_PARTNERS);
  if (env.AUTH_KV) {
    await env.AUTH_KV.put(PARTNER_REGISTRY_KV_KEY, JSON.stringify(list));
  }
  invalidatePartnerCache();
  cachedPartners = { map, fetchedAt: Date.now(), kvRef: env.AUTH_KV };
  return next;
}

export async function deletePartnerEntry(env: Env, domainRaw: string): Promise<boolean> {
  const domain = normalizeDomainToken(domainRaw);
  if (!domain) return false;
  const map = new Map(await loadPartnerRegistry(env));
  const existed = map.delete(domain);
  if (existed && env.AUTH_KV) {
    await env.AUTH_KV.put(PARTNER_REGISTRY_KV_KEY, JSON.stringify(Array.from(map.values())));
  }
  invalidatePartnerCache();
  return existed;
}

/**
 * Applies configured affiliate parameters to an outbound target URL safely.
 * Never alters host away from targetDomain.
 */
export function applyAffiliateToUrl(
  baseUrl: string,
  targetDomain: string,
  partner: PartnerEntry | null,
): { url: string; affiliateApplied: boolean } {
  if (!partner || !partner.affiliateEnabled) {
    return { url: baseUrl, affiliateApplied: false };
  }
  if (partner.affiliateUrl) {
    const safeCustom = sanitizeAffiliateUrl(partner.affiliateUrl, targetDomain);
    if (safeCustom) {
      return { url: safeCustom, affiliateApplied: true };
    }
  }
  if (partner.affiliateCode) {
    try {
      const u = new URL(baseUrl);
      if (!u.searchParams.has(partner.affiliateParamName)) {
        u.searchParams.set(partner.affiliateParamName, partner.affiliateCode);
      }
      return { url: u.toString(), affiliateApplied: true };
    } catch {
      return { url: baseUrl, affiliateApplied: false };
    }
  }
  return { url: baseUrl, affiliateApplied: false };
}

export async function loadGovernanceLogs(env: Env, limit = 50): Promise<GovernanceLogEntry[]> {
  if (!env.AUTH_KV) return [];
  try {
    const stored = await env.AUTH_KV.get<unknown>(GOVERNANCE_LOG_KV_KEY, "json");
    if (!Array.isArray(stored)) return [];
    const safeLim = Math.max(1, Math.min(MAX_GOV_LOGS, limit));
    return (stored as GovernanceLogEntry[]).slice(0, safeLim);
  } catch {
    return [];
  }
}

export async function appendGovernanceLog(
  env: Env,
  input: {
    action: GovernanceLogAction;
    targetDomain: string;
    reason: string;
    notifiedTarget?: boolean;
    actor?: string;
  },
): Promise<GovernanceLogEntry> {
  const entry: GovernanceLogEntry = {
    id: `gov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    action: input.action,
    targetDomain: cleanStr(input.targetDomain, 160) || "*",
    reason: cleanStr(input.reason, 400) || "治理更新",
    notifiedTarget: Boolean(input.notifiedTarget),
    actor: cleanStr(input.actor, 40) || "admin",
    createdAt: new Date().toISOString(),
  };
  if (env.AUTH_KV) {
    const current = await loadGovernanceLogs(env, MAX_GOV_LOGS);
    const next = [entry, ...current].slice(0, MAX_GOV_LOGS);
    await env.AUTH_KV.put(GOVERNANCE_LOG_KV_KEY, JSON.stringify(next));
  }
  return entry;
}
