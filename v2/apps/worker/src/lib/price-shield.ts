import type { Context } from "hono";
import type { Env } from "../env.js";
import { getAuthenticatedUsername } from "./shield.js";
import { loadCoreSnapshot, loadMarketQuotesSnapshot, loadStationsSnapshot } from "./snapshot.js";

/**
 * `aggregate` shows only the count of hard-shielded (blacklisted) stations; `masked_rows` additionally
 * shows up to 3 anonymised preview rows. Any retired legacy mode value found in stored KV (e.g. the old
 * fully-silent filter) is mapped to `aggregate` on load.
 */
export type PriceShieldMode = "aggregate" | "masked_rows";

export interface BusinessContactConfig {
  headline: string;
  subline: string;
  enterpriseLabel: string;
  businessLabel: string;
  email: string;
  qqGroup: string;
  wechat: string;
  telegram: string;
  enterpriseNote: string;
}

export interface PriceShieldPolicy {
  enabled: boolean;
  mode: PriceShieldMode;
  showShieldedCount: boolean;
  /** Public, identity-neutral market-median floor. Flags (never hides) quotes far below the median. */
  marketFloorEnabled: boolean;
  marketMedianRatio: number;
  whitelistDomains: string[];
  /** Explicit safety / fraud blacklist: the ONLY hard-shield rule. */
  blacklistDomains: string[];
  businessContact: BusinessContactConfig;
  updatedAt: string;
}

export interface PublicPriceShieldMeta {
  enabled: boolean;
  active: boolean;
  mode: PriceShieldMode;
  showShieldedCount: boolean;
  /** Hard-shielded (blacklist) station count. */
  shieldedCount: number;
  /** Stations flagged by the public market-floor rule; they remain visible/expandable to everyone. */
  lowPriceWatchCount: number;
  floorBasis: "market_median" | "none";
  effectiveFloorCny: number | null;
  /** Logged-in users all get the former "member" capabilities for free. */
  isMember: boolean;
  businessContact: BusinessContactConfig;
}

export interface ShieldRequestContext {
  policy: PriceShieldPolicy;
  username: string | null;
  /** Logged in: full Vault alerts, signed shot links, webhook etc. are free for every logged-in user. */
  isMember: boolean;
  /** Legacy paid-record flag (KV `sub:user:v1:*`); only used for the legacy history tier. */
  isSubscriber: boolean;
  subscriptionExpiresAt: string | null;
  active: boolean;
}

export interface UserSubscriptionRecord {
  username: string;
  plan: "pro";
  status: "active" | "revoked";
  activatedAt: string;
  expiresAt: string;
  source: "code" | "admin";
  codeUsed?: string;
  note?: string;
}

export interface ActivationCodeRecord {
  code: string;
  plan: "pro";
  durationDays: number;
  note: string;
  createdAt: string;
  createdBy: string;
  redeemedBy: string | null;
  redeemedAt: string | null;
}

/** Kinds accepted for NEW submissions. */
export type InquiryKind = "enterprise" | "business" | "whitelist";
/** Historical KV records may still carry the retired `"subscription"` kind; they stay readable. */
export type StoredInquiryKind = InquiryKind | "subscription";

export function isValidInquiryKind(v: unknown): v is InquiryKind {
  return v === "enterprise" || v === "business" || v === "whitelist";
}

export interface BusinessInquiryRecord {
  id: string;
  kind: StoredInquiryKind;
  contact: string;
  organization: string;
  domain: string;
  budget?: string;
  invoiceType?: string;
  /** Page the visitor submitted from (path only), for lead attribution. */
  sourcePage?: string;
  message: string;
  username: string | null;
  status: "new" | "contacted" | "closed";
  createdAt: string;
  updatedAt: string;
}

export const PRICE_SHIELD_KV_KEY = "policy:price_shield:v1";
export const INQUIRIES_KV_KEY = "inq:list:v1";
export const INQUIRY_ITEM_PREFIX = "inq:item:v1:";
export const SUBSCRIPTION_USER_PREFIX = "sub:user:v1:";
export const ACTIVATION_CODE_PREFIX = "sub:code:v1:";
const INQUIRY_RATE_PREFIX = "inq_ip:";
const REDEEM_RATE_PREFIX = "sub_redeem_ip:";
const POLICY_CACHE_TTL_MS = 20_000;
const MAX_INQUIRIES_STORED = 200;
export const ULTRA_LOW_PER_CALL_FLOOR_CNY = 0.05;

export const DEFAULT_BUSINESS_CONTACT: BusinessContactConfig = {
  headline: "公开透明比价 · 企业采购与认证入驻",
  subline:
    "RelayPrice 公开中立比价：所有价格区间（含低价风险观察区）对所有人透明可查，仅对存在明确安全或欺诈记录的站点实施屏蔽。企业团队可洽谈按量采购并按三流一致规范开具发票；站点方可申请认证入驻，或对收录结果提交申诉复核。",
  enterpriseLabel: "企业采购（按量洽谈 / 规范开票）",
  businessLabel: "认证入驻 / 申诉复核",
  email: "submit@agentied.work",
  qqGroup: "132871458",
  wechat: "",
  telegram: "",
  enterpriseNote: "面向研发团队与外包公司：统一对账、按量采购洽谈，并按「三流一致」规范开具发票（以书面采购协议核定）",
};

export const DEFAULT_PRICE_SHIELD_POLICY: PriceShieldPolicy = {
  enabled: true,
  mode: "aggregate",
  showShieldedCount: true,
  marketFloorEnabled: false,
  marketMedianRatio: 0.4,
  // Identity-neutral: no domain is exempt by default; only explicit blacklists are hard-shielded.
  whitelistDomains: [],
  blacklistDomains: [],
  businessContact: { ...DEFAULT_BUSINESS_CONTACT },
  updatedAt: "default-v3",
};

let cachedPolicy: { value: PriceShieldPolicy; fetchedAt: number; kvRef?: KVNamespace } | null = null;
let cachedGlobalShield: {
  key: string;
  assetsRef?: Fetcher;
  domains: Set<string>;
  reasons: Map<string, string>;
  watch: Set<string>;
} | null = null;

export function invalidatePriceShieldCache(): void {
  cachedPolicy = null;
  cachedGlobalShield = null;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * 1000) / 1000;
}

export function normalizeDomainToken(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/^\.+|\.+$/g, "");
  if (!s || s.length > 160 || !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(s)) return "";
  return s;
}

function normalizeDomainList(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const d = normalizeDomainToken(item);
    if (d && !seen.has(d)) {
      seen.add(d);
      out.push(d);
      if (out.length >= 500) break;
    }
  }
  return out;
}

function cleanText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim().slice(0, maxLen);
  return s;
}

/** Legacy paid-membership / unverifiable-entity copy that may still live in stored KV policies (matched via escapes on purpose). */
const LEGACY_COPY_RE = /\u00a5\s*199|199\s*\/\s*\u5e74|\u4f1a\u5458|\u5408\u4f5c\u6b63\u89c4\u4f01\u4e1a\u4e3b\u4f53/;

function cleanContactText(raw: unknown, fallback: string, maxLen: number, defaultText: string): string {
  if (typeof raw === "string" && LEGACY_COPY_RE.test(raw)) return defaultText;
  return cleanText(raw, fallback, maxLen) || defaultText;
}

/**
 * Normalises a stored/admin-submitted policy. Hard guarantees regardless of what an old KV blob holds:
 *  - legacy benchmark / subscriber-bypass fields are ignored (never read, never re-emitted);
 *  - any retired mode value (the old fully-silent filter) is mapped to `aggregate`;
 *  - stored business copy containing retired paid-membership wording falls back to the neutral default.
 */
export function normalizePriceShieldPolicy(raw: unknown, base: PriceShieldPolicy = DEFAULT_PRICE_SHIELD_POLICY): PriceShieldPolicy {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawMode = typeof obj.mode === "string" ? obj.mode.trim() : base.mode;
  const mode: PriceShieldMode =
    typeof obj.mode !== "string" ? base.mode : rawMode === "masked_rows" ? "masked_rows" : "aggregate";

  const bcRaw =
    obj.businessContact && typeof obj.businessContact === "object"
      ? (obj.businessContact as Record<string, unknown>)
      : {};

  const businessContact: BusinessContactConfig = {
    headline: cleanContactText(bcRaw.headline, base.businessContact.headline, 120, DEFAULT_BUSINESS_CONTACT.headline),
    subline: cleanContactText(bcRaw.subline, base.businessContact.subline, 360, DEFAULT_BUSINESS_CONTACT.subline),
    enterpriseLabel: cleanContactText(
      bcRaw.enterpriseLabel,
      base.businessContact.enterpriseLabel,
      40,
      DEFAULT_BUSINESS_CONTACT.enterpriseLabel,
    ),
    businessLabel: cleanContactText(
      bcRaw.businessLabel,
      base.businessContact.businessLabel,
      40,
      DEFAULT_BUSINESS_CONTACT.businessLabel,
    ),
    email: cleanText(bcRaw.email, base.businessContact.email, 120),
    qqGroup: cleanText(bcRaw.qqGroup, base.businessContact.qqGroup, 40),
    wechat: cleanText(bcRaw.wechat, base.businessContact.wechat, 60),
    telegram: cleanText(bcRaw.telegram, base.businessContact.telegram, 80),
    enterpriseNote: cleanContactText(
      bcRaw.enterpriseNote,
      base.businessContact.enterpriseNote,
      240,
      DEFAULT_BUSINESS_CONTACT.enterpriseNote,
    ),
  };

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : base.enabled,
    mode,
    showShieldedCount:
      typeof obj.showShieldedCount === "boolean" ? obj.showShieldedCount : base.showShieldedCount,
    marketFloorEnabled:
      typeof obj.marketFloorEnabled === "boolean" ? obj.marketFloorEnabled : base.marketFloorEnabled,
    marketMedianRatio: clampNum(obj.marketMedianRatio, 0.05, 0.95, base.marketMedianRatio),
    whitelistDomains:
      "whitelistDomains" in obj ? normalizeDomainList(obj.whitelistDomains, []) : [...base.whitelistDomains],
    blacklistDomains:
      "blacklistDomains" in obj ? normalizeDomainList(obj.blacklistDomains, []) : [...base.blacklistDomains],
    businessContact,
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt.trim() ? obj.updatedAt : base.updatedAt,
  };
}

export async function loadPriceShieldPolicy(env: Env): Promise<PriceShieldPolicy> {
  const now = Date.now();
  if (cachedPolicy && cachedPolicy.kvRef === env.AUTH_KV && now - cachedPolicy.fetchedAt < POLICY_CACHE_TTL_MS) {
    return cachedPolicy.value;
  }

  let policy = DEFAULT_PRICE_SHIELD_POLICY;
  if (env.AUTH_KV) {
    try {
      const stored = await env.AUTH_KV.get<unknown>(PRICE_SHIELD_KV_KEY, "json");
      if (stored && typeof stored === "object") {
        policy = normalizePriceShieldPolicy(stored, DEFAULT_PRICE_SHIELD_POLICY);
      }
    } catch {
      // fall back cleanly to defaults
    }
  }
  cachedPolicy = { value: policy, fetchedAt: now, kvRef: env.AUTH_KV };
  return policy;
}

export async function savePriceShieldPolicy(env: Env, patch: unknown): Promise<PriceShieldPolicy> {
  const current = await loadPriceShieldPolicy(env);
  const next = normalizePriceShieldPolicy(patch, current);
  next.updatedAt = new Date().toISOString();
  if (env.AUTH_KV) {
    await env.AUTH_KV.put(PRICE_SHIELD_KV_KEY, JSON.stringify(next));
  }
  invalidatePriceShieldCache();
  cachedPolicy = { value: next, fetchedAt: Date.now(), kvRef: env.AUTH_KV };
  return next;
}

export function matchesDomainList(domain: string | null | undefined, list: string[]): boolean {
  if (!domain || list.length === 0) return false;
  const clean = domain.trim().toLowerCase();
  if (!clean) return false;
  for (const entry of list) {
    if (clean === entry || clean.endsWith(`.${entry}`)) return true;
  }
  return false;
}

export async function getUserSubscription(
  env: Env,
  username: string | null | undefined,
): Promise<UserSubscriptionRecord | null> {
  if (!env.AUTH_KV || !username) return null;
  const clean = username.trim().toLowerCase();
  if (!clean) return null;
  try {
    const rec = await env.AUTH_KV.get<UserSubscriptionRecord>(`${SUBSCRIPTION_USER_PREFIX}${clean}`, "json");
    if (!rec || rec.status !== "active") return null;
    const expMs = Date.parse(rec.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) return null;
    return rec;
  } catch {
    return null;
  }
}

export async function resolveShieldContext(
  c: Context<{ Bindings: Env }>,
  policyOverride?: PriceShieldPolicy,
): Promise<ShieldRequestContext> {
  const policy = policyOverride ?? (await loadPriceShieldPolicy(c.env));
  const username = await getAuthenticatedUsername(c);
  // Legacy paid records (if any) only keep the legacy history tier; NO username allow-list, NO bypass.
  const subRec = username ? await getUserSubscription(c.env, username) : null;
  return {
    policy,
    username,
    isMember: Boolean(username),
    isSubscriber: Boolean(subRec),
    subscriptionExpiresAt: subRec?.expiresAt ?? null,
    active: Boolean(policy.enabled),
  };
}

export interface ModelFloorResult {
  effectiveFloorCny: number;
  marketFloorCny: number;
  basis: "market_median" | "none";
}

/**
 * Public, identity-neutral floor: only the market-median ratio rule (when enabled) contributes.
 * Nothing here may depend on any single operator's own prices.
 */
export function computeModelFloor(policy: PriceShieldPolicy, marketMedianCny: number | null): ModelFloorResult {
  const marketFloorCny =
    policy.marketFloorEnabled && marketMedianCny != null && marketMedianCny > 0
      ? Math.round(marketMedianCny * policy.marketMedianRatio * 10000) / 10000
      : 0;
  return {
    effectiveFloorCny: marketFloorCny,
    marketFloorCny,
    basis: marketFloorCny > 0 ? "market_median" : "none",
  };
}

export interface QuoteShieldVerdict {
  /** Hard shield: ONLY explicit safety/fraud blacklist entries. */
  shielded: boolean;
  /** Low-price risk observation zone: still visible and expandable for everyone. */
  watch: boolean;
  reason: "blacklist" | "below_market_floor" | null;
}

export function evaluateQuoteShield(
  policy: PriceShieldPolicy,
  domain: string,
  monthlyCny: number | null,
  isFree: boolean,
  floor: ModelFloorResult,
  callCny?: number | null,
): QuoteShieldVerdict {
  const none: QuoteShieldVerdict = { shielded: false, watch: false, reason: null };
  if (!policy.enabled) return none;
  // Blacklist wins over everything (no identity is exempt from an explicit safety/fraud entry).
  if (matchesDomainList(domain, policy.blacklistDomains)) {
    return { shielded: true, watch: false, reason: "blacklist" };
  }
  // Low-price risk observation (`watch`) is a pure data label: whitelistDomains NEVER exempts any domain.
  if (isFree) return none;
  if (monthlyCny != null && monthlyCny > 0 && floor.effectiveFloorCny > 0 && monthlyCny < floor.effectiveFloorCny) {
    return { shielded: false, watch: true, reason: "below_market_floor" };
  }
  if (
    (monthlyCny == null || monthlyCny <= 0) &&
    callCny != null &&
    callCny > 0 &&
    callCny < ULTRA_LOW_PER_CALL_FLOOR_CNY &&
    floor.effectiveFloorCny > 0
  ) {
    return { shielded: false, watch: true, reason: "below_market_floor" };
  }
  return none;
}

export function isDomainInShieldSet(
  domain: string | null | undefined,
  policy: PriceShieldPolicy,
  globalShield: { domains: Set<string>; reasons?: Map<string, string> },
): boolean {
  if (!policy.enabled || !domain) return false;
  const clean = domain.trim().toLowerCase();
  if (!clean) return false;
  if (matchesDomainList(clean, policy.blacklistDomains)) return true;
  return globalShield.domains.has(clean);
}

/** True when the domain is in the public low-price risk observation zone (visible to everyone). */
export function isDomainInWatchSet(
  domain: string | null | undefined,
  policy: PriceShieldPolicy,
  globalShield: { watch?: Set<string> },
): boolean {
  if (!policy.enabled || !domain) return false;
  const clean = domain.trim().toLowerCase();
  if (!clean) return false;
  return Boolean(globalShield.watch?.has(clean));
}

const SHIELD_REASON_PRIORITY: Record<string, number> = {
  below_market_floor: 1,
  blacklist: 3,
};

export interface GlobalShieldSets {
  /** Hard-shielded domains: explicit safety/fraud blacklist ONLY. */
  domains: Set<string>;
  reasons: Map<string, string>;
  /** Low-price risk observation zone: public market-floor rule hits. Still visible to everyone. */
  watch: Set<string>;
}

/**
 * Computes the global domain sets used across all public API routes.
 *
 *  - `domains` (hard shield): ONLY `blacklistDomains` (explicit safety / fraud entries).
 *  - `watch` (low-price risk observation zone): when `marketFloorEnabled`, any paid flagship quote or
 *    3-column summary quote below the PUBLIC market-median floor, or an overall `offPct` below
 *    `median offPct * marketMedianRatio`. These stations are flagged, never hidden or locked.
 *
 * No operator's own prices or domain participate in either rule.
 */
export async function getGlobalShieldedDomains(env: Env, policy: PriceShieldPolicy): Promise<GlobalShieldSets> {
  if (!policy.enabled) {
    return { domains: new Set(), reasons: new Map(), watch: new Set() };
  }

  const core = await loadCoreSnapshot(env);
  const cacheKey = [
    core?.dataVersion ?? "none",
    policy.updatedAt,
    policy.marketFloorEnabled,
    policy.marketMedianRatio,
    policy.whitelistDomains.join(","),
    policy.blacklistDomains.join(","),
  ].join("|");

  if (cachedGlobalShield && cachedGlobalShield.assetsRef === env.ASSETS && cachedGlobalShield.key === cacheKey) {
    return {
      domains: cachedGlobalShield.domains,
      reasons: cachedGlobalShield.reasons,
      watch: cachedGlobalShield.watch,
    };
  }

  const domains = new Set<string>();
  const reasons = new Map<string, string>();
  const watch = new Set<string>();
  const markShielded = (domLower: string) => {
    if (!domLower) return;
    domains.add(domLower);
    const prev = reasons.get(domLower);
    if (!prev || (SHIELD_REASON_PRIORITY.blacklist ?? 0) > (SHIELD_REASON_PRIORITY[prev] ?? 0)) {
      reasons.set(domLower, "blacklist");
    }
  };
  const markWatch = (domLower: string) => {
    if (!domLower) return;
    // A hard-shielded domain is not re-listed in the observation zone.
    if (matchesDomainList(domLower, policy.blacklistDomains)) return;
    // Pure data label: whitelistDomains never exempts a domain from the observation zone.
    watch.add(domLower);
  };

  for (const bl of policy.blacklistDomains) {
    markShielded(bl.trim().toLowerCase());
  }

  const stationsSnap = await loadStationsSnapshot(env);

  if (core && stationsSnap) {
    if (policy.marketFloorEnabled) {
      const flagshipSnaps = await Promise.all(
        core.flagships.map(async (flagship) => ({
          flagship,
          mSnap: await loadMarketQuotesSnapshot(env, flagship.slug),
        })),
      );

      const floorsBySlug = new Map<string, ModelFloorResult>();

      // 1) Scan EVERY flagship model's market quotes (all flagships & per-call ultra-low pricing)
      for (const { flagship, mSnap } of flagshipSnaps) {
        const floor = computeModelFloor(policy, flagship.medianMonthlyCny);
        floorsBySlug.set(flagship.slug, floor);
        if (!mSnap) continue;

        for (const q of mSnap.rows) {
          const st = stationsSnap.list[q[0]];
          if (!st) continue;
          const isFree = q[11] === 1;
          if (isFree) continue;

          const kind = q[4]; // 0=token, 1=call
          const callCny = q[8];
          const monthlyCny = q[9];

          if (monthlyCny != null && monthlyCny > 0 && floor.effectiveFloorCny > 0 && monthlyCny < floor.effectiveFloorCny) {
            markWatch(st.domainLower);
          } else if (
            kind === 1 &&
            callCny != null &&
            callCny > 0 &&
            callCny < ULTRA_LOW_PER_CALL_FLOOR_CNY &&
            floor.effectiveFloorCny > 0
          ) {
            markWatch(st.domainLower);
          }
        }
      }

      // 2) 3-column floors (st.gptMon tracks gpt-6.1-sol first when present, falling back to gpt-6-astra)
      const dsFloor = floorsBySlug.get("deepseek-v4.1-flash") ?? computeModelFloor(policy, null);
      const claudeFloor = floorsBySlug.get("claude-sonnet-5-5") ?? computeModelFloor(policy, null);
      const gptSummarySlug = floorsBySlug.has("gpt-6.1-sol") ? "gpt-6.1-sol" : "gpt-6-astra";
      const gptFloor = floorsBySlug.get(gptSummarySlug) ?? computeModelFloor(policy, null);

      // 3) Market median offPct across active non-flagged priced stations (identity-neutral)
      const offPctValues: number[] = [];
      for (const st of stationsSnap.list) {
        if (st.status === "active" && !st.isFlagged && st.offPct != null && Number.isFinite(st.offPct) && st.offPct > 0) {
          offPctValues.push(st.offPct);
        }
      }
      offPctValues.sort((a, b) => a - b);
      const medianOffPct =
        offPctValues.length > 0
          ? offPctValues.length % 2 === 1
            ? offPctValues[(offPctValues.length - 1) / 2]!
            : (offPctValues[offPctValues.length / 2 - 1]! + offPctValues[offPctValues.length / 2]!) / 2
          : 0;

      // 4) Scan all stations for 3-column undercut or overall offPct undercut
      for (const st of stationsSnap.list) {
        if (matchesDomainList(st.domainLower, policy.blacklistDomains)) continue;

        const checks: Array<{ val: number | null; floor: ModelFloorResult }> = [
          { val: st.dsMon, floor: dsFloor },
          { val: st.claudeMon, floor: claudeFloor },
          { val: st.gptMon, floor: gptFloor },
        ];

        for (const item of checks) {
          if (item.val == null || item.val <= 0) continue;
          if (item.floor.effectiveFloorCny > 0 && item.val < item.floor.effectiveFloorCny) {
            markWatch(st.domainLower);
          }
        }

        if (st.offPct != null && Number.isFinite(st.offPct) && st.offPct > 0) {
          if (medianOffPct > 0 && st.offPct < medianOffPct * policy.marketMedianRatio) {
            markWatch(st.domainLower);
          }
        }
      }
    }

    if (policy.blacklistDomains.length > 0) {
      // Blacklisted domains present in the snapshot are mapped to their exact snapshot spelling.
      for (const st of stationsSnap.list) {
        if (matchesDomainList(st.domainLower, policy.blacklistDomains)) {
          markShielded(st.domainLower);
        }
      }
    }
  }

  cachedGlobalShield = { key: cacheKey, assetsRef: env.ASSETS, domains, reasons, watch };
  return { domains, reasons, watch };
}

export async function isDomainGloballyShielded(
  env: Env,
  policy: PriceShieldPolicy,
  domain: string,
): Promise<{ shielded: boolean; reason: string | null; watch: boolean }> {
  if (!policy.enabled) return { shielded: false, reason: null, watch: false };
  const clean = domain.trim().toLowerCase();
  if (!clean) return { shielded: false, reason: null, watch: false };
  if (matchesDomainList(clean, policy.blacklistDomains)) {
    return { shielded: true, reason: "blacklist", watch: false };
  }
  const { domains, reasons, watch } = await getGlobalShieldedDomains(env, policy);
  if (domains.has(clean)) {
    return { shielded: true, reason: reasons.get(clean) ?? "blacklist", watch: false };
  }
  return { shielded: false, reason: null, watch: watch.has(clean) };
}

export function priceShieldedJson(c: Context<{ Bindings: Env }>, policy: PriceShieldPolicy) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      ok: false,
      code: "price_shielded",
      error: "该站点因明确的安全或欺诈记录已被屏蔽，不提供真实域名与直达入口。如有异议，可通过「申诉复核」联系我们。",
      businessContact: policy.businessContact,
    },
    403,
  );
}

export function buildPublicShieldMeta(
  ctx: ShieldRequestContext,
  opts: {
    shieldedCount: number;
    lowPriceWatchCount?: number;
    floorBasis?: PublicPriceShieldMeta["floorBasis"];
    effectiveFloorCny?: number | null;
  },
): PublicPriceShieldMeta {
  return {
    enabled: ctx.policy.enabled,
    active: ctx.active,
    mode: ctx.policy.mode,
    showShieldedCount: ctx.policy.showShieldedCount,
    shieldedCount: ctx.policy.showShieldedCount ? opts.shieldedCount : 0,
    lowPriceWatchCount: opts.lowPriceWatchCount ?? 0,
    floorBasis: opts.floorBasis ?? "none",
    effectiveFloorCny: opts.effectiveFloorCny ?? null,
    isMember: ctx.isMember,
    businessContact: ctx.policy.businessContact,
  };
}

export async function computeShieldImpactSummary(env: Env, policy: PriceShieldPolicy) {
  const core = await loadCoreSnapshot(env);
  const stationsSnap = await loadStationsSnapshot(env);
  const globalSet = await getGlobalShieldedDomains(env, policy);

  const models: Array<{
    slug: string;
    displayName: string;
    medianMonthlyCny: number | null;
    marketFloorCny: number;
    effectiveFloorCny: number;
    totalStations: number;
    /** Hard-shielded (blacklist) stations. */
    shieldedStations: number;
    /** Low-price risk observation zone stations (still visible). */
    watchStations: number;
  }> = [];

  if (core && stationsSnap) {
    for (const fm of core.flagships) {
      const mSnap = await loadMarketQuotesSnapshot(env, fm.slug);
      const floor = computeModelFloor(policy, fm.medianMonthlyCny);
      const seenTotal = new Set<string>();
      const seenShielded = new Set<string>();
      const seenWatch = new Set<string>();
      if (mSnap) {
        for (const q of mSnap.rows) {
          const st = stationsSnap.list[q[0]];
          if (!st || st.status !== "active" || st.isFlagged) continue;
          if (q[3] !== 0) continue; // standard lane only
          seenTotal.add(st.domainLower);
          const verdict = evaluateQuoteShield(policy, st.domainLower, q[9], q[11] === 1, floor, q[8]);
          if (verdict.shielded || isDomainInShieldSet(st.domainLower, policy, globalSet)) {
            seenShielded.add(st.domainLower);
          } else if (verdict.watch) {
            seenWatch.add(st.domainLower);
          }
        }
      }
      models.push({
        slug: fm.slug,
        displayName: fm.displayName,
        medianMonthlyCny: fm.medianMonthlyCny,
        marketFloorCny: floor.marketFloorCny,
        effectiveFloorCny: floor.effectiveFloorCny,
        totalStations: seenTotal.size,
        shieldedStations: seenShielded.size,
        watchStations: seenWatch.size,
      });
    }
  }

  return {
    globalShieldedCount: globalSet.domains.size,
    globalWatchCount: globalSet.watch.size,
    models,
  };
}
// --- Business & Subscription Inquiries (Per-item UUID KV keys, race-free, 0 D1 writes) ---

export async function listBusinessInquiries(env: Env): Promise<BusinessInquiryRecord[]> {
  if (!env.AUTH_KV) return [];
  const byId = new Map<string, BusinessInquiryRecord>();

  // 1) Read legacy list key for backward compatibility with inquiries written before per-item keys
  try {
    const legacy = await env.AUTH_KV.get<BusinessInquiryRecord[]>(INQUIRIES_KV_KEY, "json");
    if (Array.isArray(legacy)) {
      for (const item of legacy) {
        if (item && typeof item.id === "string") {
          byId.set(item.id, item);
        }
      }
    }
  } catch {
    // ignore legacy read failure
  }

  // 2) Read atomic per-item KV records (takes precedence over legacy list on same id)
  try {
    if (typeof env.AUTH_KV.list === "function") {
      const listed = await env.AUTH_KV.list({ prefix: INQUIRY_ITEM_PREFIX, limit: MAX_INQUIRIES_STORED });
      const fetched = await Promise.all(
        listed.keys.map((k) => env.AUTH_KV!.get<BusinessInquiryRecord>(k.name, "json").catch(() => null)),
      );
      for (const rec of fetched) {
        if (rec && typeof rec.id === "string") {
          byId.set(rec.id, rec);
        }
      }
    }
  } catch {
    // ignore list errors
  }

  return Array.from(byId.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_INQUIRIES_STORED);
}

export async function submitBusinessInquiry(
  env: Env,
  input: {
    kind: InquiryKind;
    contact: string;
    organization?: string;
    domain?: string;
    budget?: string;
    invoiceType?: string;
    sourcePage?: string;
    message: string;
    username?: string | null;
  },
  ipHash: string,
): Promise<{ ok: true; record: BusinessInquiryRecord } | { ok: false; code: string; error: string; status: 400 | 429 | 503 }> {
  const contact = input.contact.trim().slice(0, 120);
  const message = input.message.trim().slice(0, 600);
  const organization = (input.organization || "").trim().slice(0, 80);
  const domain = (input.domain || "").trim().slice(0, 120);
  const budget = (input.budget || "").trim().slice(0, 60);
  const invoiceType = (input.invoiceType || "").trim().slice(0, 60);
  const sourcePage = (input.sourcePage || "").trim().slice(0, 120);

  if (contact.length < 4) {
    return { ok: false, code: "invalid_contact", error: "请填写有效的联系方式（邮箱 / 微信 / QQ / Telegram）", status: 400 };
  }
  if (message.length < 4) {
    return { ok: false, code: "invalid_message", error: "请简述您的采购或商务合作需求", status: 400 };
  }
  if (!env.AUTH_KV) {
    return { ok: false, code: "storage_unavailable", error: "提交服务暂不可用，请直接通过邮箱或 QQ 群联系我们", status: 503 };
  }

  const hourBucket = new Date().toISOString().slice(0, 13);
  const rlKey = `${INQUIRY_RATE_PREFIX}${ipHash}:${hourBucket}`;
  const used = Number((await env.AUTH_KV.get(rlKey)) || "0") || 0;
  if (used >= 5) {
    return { ok: false, code: "rate_limited", error: "提交过于频繁，请稍后再试或直接发送邮件联系商务", status: 429 };
  }

  const nowIso = new Date().toISOString();
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const record: BusinessInquiryRecord = {
    id: `inq_${Date.now().toString(36)}_${rand}`,
    kind: input.kind,
    contact,
    organization,
    domain,
    ...(budget ? { budget } : {}),
    ...(invoiceType ? { invoiceType } : {}),
    ...(sourcePage ? { sourcePage } : {}),
    message,
    username: input.username ?? null,
    status: "new",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // Write to a dedicated per-inquiry KV key (zero read-modify-write race across concurrent submissions)
  await env.AUTH_KV.put(`${INQUIRY_ITEM_PREFIX}${record.id}`, JSON.stringify(record));
  await env.AUTH_KV.put(rlKey, String(used + 1), { expirationTtl: 7200 });

  return { ok: true, record };
}

export async function updateBusinessInquiryStatus(
  env: Env,
  id: string,
  status: "new" | "contacted" | "closed",
): Promise<BusinessInquiryRecord | null> {
  if (!env.AUTH_KV || !id) return null;
  const itemKey = `${INQUIRY_ITEM_PREFIX}${id}`;
  let target = await env.AUTH_KV.get<BusinessInquiryRecord>(itemKey, "json").catch(() => null);

  if (!target) {
    // Fallback lookup in legacy list key and promote updated record to per-item key
    const legacy = await env.AUTH_KV.get<BusinessInquiryRecord[]>(INQUIRIES_KV_KEY, "json").catch(() => null);
    if (Array.isArray(legacy)) {
      target = legacy.find((item) => item && item.id === id) ?? null;
    }
  }
  if (!target) return null;

  const updated: BusinessInquiryRecord = {
    ...target,
    status,
    updatedAt: new Date().toISOString(),
  };
  await env.AUTH_KV.put(itemKey, JSON.stringify(updated));
  return updated;
}

// --- Phase-1 One-Time UUID Pro Activation Codes (Zero 3rd-party card fees, atomic per-code KV keys) ---

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRandomActivationCode(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let chars = "";
  for (let i = 0; i < bytes.length; i++) {
    chars += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return `RP-PRO-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export async function createActivationCodes(
  env: Env,
  opts: { durationDays?: number; count?: number; note?: string; createdBy?: string },
): Promise<ActivationCodeRecord[]> {
  if (!env.AUTH_KV) return [];
  const durationDays = Math.min(730, Math.max(1, Math.floor(Number(opts.durationDays) || 30)));
  const count = Math.min(20, Math.max(1, Math.floor(Number(opts.count) || 1)));
  const note = (opts.note || "").trim().slice(0, 120);
  const createdBy = (opts.createdBy || "admin").trim().slice(0, 60);
  const nowIso = new Date().toISOString();

  const created: ActivationCodeRecord[] = [];
  for (let i = 0; i < count; i++) {
    const code = generateRandomActivationCode();
    const rec: ActivationCodeRecord = {
      code,
      plan: "pro",
      durationDays,
      note,
      createdAt: nowIso,
      createdBy,
      redeemedBy: null,
      redeemedAt: null,
    };
    await env.AUTH_KV.put(`${ACTIVATION_CODE_PREFIX}${code}`, JSON.stringify(rec));
    created.push(rec);
  }
  return created;
}

export async function listActivationCodes(env: Env, limit = 100): Promise<ActivationCodeRecord[]> {
  if (!env.AUTH_KV || typeof env.AUTH_KV.list !== "function") return [];
  try {
    const listed = await env.AUTH_KV.list({ prefix: ACTIVATION_CODE_PREFIX, limit });
    const rows = await Promise.all(
      listed.keys.map((k) => env.AUTH_KV!.get<ActivationCodeRecord>(k.name, "json").catch(() => null)),
    );
    return rows
      .filter((r): r is ActivationCodeRecord => Boolean(r && r.code))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function redeemActivationCode(
  env: Env,
  username: string,
  rawCode: string,
  ipHash: string,
): Promise<
  | { ok: true; subscription: UserSubscriptionRecord; durationDays: number }
  | { ok: false; code: string; error: string; status: 400 | 404 | 409 | 429 | 503 }
> {
  if (!env.AUTH_KV) {
    return { ok: false, code: "storage_unavailable", error: "激活服务暂不可用", status: 503 };
  }
  const cleanUser = username.trim().toLowerCase();
  const cleanCode = rawCode.trim().toUpperCase();
  if (!/^RP-PRO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(cleanCode)) {
    return { ok: false, code: "invalid_code_format", error: "激活码格式不正确（应为 RP-PRO-XXXX-XXXX-XXXX）", status: 400 };
  }

  const hourBucket = new Date().toISOString().slice(0, 13);
  const rlKey = `${REDEEM_RATE_PREFIX}${ipHash}:${hourBucket}`;
  const attempts = Number((await env.AUTH_KV.get(rlKey)) || "0") || 0;
  if (attempts >= 10) {
    return { ok: false, code: "rate_limited", error: "尝试次数过多，请 1 小时后再试", status: 429 };
  }

  const kvKey = `${ACTIVATION_CODE_PREFIX}${cleanCode}`;
  const rec = await env.AUTH_KV.get<ActivationCodeRecord>(kvKey, "json").catch(() => null);
  if (!rec) {
    await env.AUTH_KV.put(rlKey, String(attempts + 1), { expirationTtl: 3600 });
    return { ok: false, code: "code_not_found", error: "激活码无效或不存在", status: 404 };
  }
  if (rec.redeemedBy) {
    await env.AUTH_KV.put(rlKey, String(attempts + 1), { expirationTtl: 3600 });
    return { ok: false, code: "code_already_used", error: "该激活码已被使用，每个激活码仅限核销一次", status: 409 };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existingSub = await getUserSubscription(env, cleanUser);
  const baseMs = existingSub ? Math.max(nowMs, Date.parse(existingSub.expiresAt)) : nowMs;
  const expiresIso = new Date(baseMs + rec.durationDays * 86_400_000).toISOString();

  const updatedCode: ActivationCodeRecord = {
    ...rec,
    redeemedBy: cleanUser,
    redeemedAt: nowIso,
  };
  const nextSub: UserSubscriptionRecord = {
    username: cleanUser,
    plan: "pro",
    status: "active",
    activatedAt: existingSub?.activatedAt ?? nowIso,
    expiresAt: expiresIso,
    source: "code",
    codeUsed: cleanCode,
    note: rec.note || undefined,
  };

  await Promise.all([
    env.AUTH_KV.put(kvKey, JSON.stringify(updatedCode)),
    env.AUTH_KV.put(`${SUBSCRIPTION_USER_PREFIX}${cleanUser}`, JSON.stringify(nextSub)),
  ]);

  return { ok: true, subscription: nextSub, durationDays: rec.durationDays };
}
