import type { Context } from "hono";
import type { Env } from "../env.js";
import { getAuthenticatedUsername } from "./shield.js";
import { loadCoreSnapshot, loadMarketQuotesSnapshot, loadStationsSnapshot } from "./snapshot.js";

export type PriceShieldMode = "aggregate" | "masked_rows" | "silent";

export interface BusinessContactConfig {
  headline: string;
  subline: string;
  subscriptionLabel: string;
  enterpriseLabel: string;
  businessLabel: string;
  email: string;
  qqGroup: string;
  wechat: string;
  telegram: string;
  subscriptionNote: string;
  enterpriseNote: string;
}

export interface PriceShieldPolicy {
  enabled: boolean;
  mode: PriceShieldMode;
  showShieldedCount: boolean;
  marketFloorEnabled: boolean;
  marketMedianRatio: number;
  benchmarkEnabled: boolean;
  benchmarkDomain: string;
  benchmarkRatio: number;
  whitelistDomains: string[];
  blacklistDomains: string[];
  subscriberBypassEnabled: boolean;
  subscriberUsernames: string[];
  businessContact: BusinessContactConfig;
  updatedAt: string;
}

export interface PublicPriceShieldMeta {
  enabled: boolean;
  active: boolean;
  mode: PriceShieldMode;
  showShieldedCount: boolean;
  shieldedCount: number;
  floorBasis: "benchmark" | "market_median" | "mixed" | "none";
  effectiveFloorCny: number | null;
  benchmarkDomain: string | null;
  isSubscriber: boolean;
  unfilteredActive: boolean;
  businessContact: BusinessContactConfig;
}

export interface ShieldRequestContext {
  policy: PriceShieldPolicy;
  username: string | null;
  isSubscriber: boolean;
  unfilteredActive: boolean;
  active: boolean;
}

export type InquiryKind = "subscription" | "enterprise" | "business" | "whitelist";

export interface BusinessInquiryRecord {
  id: string;
  kind: InquiryKind;
  contact: string;
  organization: string;
  domain: string;
  budget?: string;
  invoiceType?: string;
  message: string;
  username: string | null;
  status: "new" | "contacted" | "closed";
  createdAt: string;
  updatedAt: string;
}

export const PRICE_SHIELD_KV_KEY = "policy:price_shield:v1";
export const INQUIRIES_KV_KEY = "inq:list:v1";
const INQUIRY_RATE_PREFIX = "inq_ip:";
const POLICY_CACHE_TTL_MS = 20_000;
const MAX_INQUIRIES_STORED = 200;

export const DEFAULT_BUSINESS_CONTACT: BusinessContactConfig = {
  headline: "维护健康市场秩序 · 异常超低价渠道已保护性遮蔽",
  subline:
    "为避免异常超低价扰乱正常市场价盘或暴露敏感私有渠道，显著低于市场合理区间与平台基准线的站点已自动隐匿域名与直达入口。个人与团队可开通专业订阅，企业客户支持合规主体采购与对公开票，渠道白名单与广告合作请联系商务。",
  subscriptionLabel: "开通专业订阅",
  enterpriseLabel: "企业采购 / 对公开票",
  businessLabel: "商务合作 / 品牌白名单",
  email: "submit@agentied.work",
  qqGroup: "132871458",
  wechat: "",
  telegram: "",
  subscriptionNote: "专业订阅支持查看完整未遮蔽行情、超低价异动实时监控与企业级选站情报",
  enterpriseNote: "支持国内合规主体签约、对公转账、开具增值税专票/普票，提供多模型高稳通道直采与专属账单对账",
};

export const DEFAULT_PRICE_SHIELD_POLICY: PriceShieldPolicy = {
  enabled: true,
  mode: "aggregate",
  showShieldedCount: true,
  marketFloorEnabled: true,
  marketMedianRatio: 0.4,
  benchmarkEnabled: true,
  benchmarkDomain: "agentied.top",
  benchmarkRatio: 0.9,
  whitelistDomains: ["agentied.top", "api.odys.work", "odys.work", "free.agentied.top"],
  blacklistDomains: [],
  subscriberBypassEnabled: true,
  subscriberUsernames: ["admin@agentied.work"],
  businessContact: { ...DEFAULT_BUSINESS_CONTACT },
  updatedAt: "default-v1",
};

let cachedPolicy: { value: PriceShieldPolicy; fetchedAt: number } | null = null;
let cachedGlobalShield: { key: string; domains: Set<string>; reasons: Map<string, string> } | null = null;
let cachedBenchMap: { key: string; prices: Map<string, number> } | null = null;

export function invalidatePriceShieldCache(): void {
  cachedPolicy = null;
  cachedGlobalShield = null;
  cachedBenchMap = null;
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

function normalizeUsernameList(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const u = item.trim().toLowerCase();
    if (u.length >= 3 && u.length <= 80 && !seen.has(u)) {
      seen.add(u);
      out.push(u);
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

export function normalizePriceShieldPolicy(raw: unknown, base: PriceShieldPolicy = DEFAULT_PRICE_SHIELD_POLICY): PriceShieldPolicy {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawMode = typeof obj.mode === "string" ? obj.mode.trim() : base.mode;
  const mode: PriceShieldMode =
    rawMode === "aggregate" || rawMode === "masked_rows" || rawMode === "silent" ? rawMode : base.mode;

  const benchDomain =
    typeof obj.benchmarkDomain === "string"
      ? normalizeDomainToken(obj.benchmarkDomain) || base.benchmarkDomain
      : base.benchmarkDomain;

  const bcRaw =
    obj.businessContact && typeof obj.businessContact === "object"
      ? (obj.businessContact as Record<string, unknown>)
      : {};

  const businessContact: BusinessContactConfig = {
    headline: cleanText(bcRaw.headline, base.businessContact.headline, 120) || DEFAULT_BUSINESS_CONTACT.headline,
    subline: cleanText(bcRaw.subline, base.businessContact.subline, 360) || DEFAULT_BUSINESS_CONTACT.subline,
    subscriptionLabel:
      cleanText(bcRaw.subscriptionLabel, base.businessContact.subscriptionLabel, 40) ||
      DEFAULT_BUSINESS_CONTACT.subscriptionLabel,
    enterpriseLabel:
      cleanText(bcRaw.enterpriseLabel, base.businessContact.enterpriseLabel, 40) ||
      DEFAULT_BUSINESS_CONTACT.enterpriseLabel,
    businessLabel:
      cleanText(bcRaw.businessLabel, base.businessContact.businessLabel, 40) || DEFAULT_BUSINESS_CONTACT.businessLabel,
    email: cleanText(bcRaw.email, base.businessContact.email, 120),
    qqGroup: cleanText(bcRaw.qqGroup, base.businessContact.qqGroup, 40),
    wechat: cleanText(bcRaw.wechat, base.businessContact.wechat, 60),
    telegram: cleanText(bcRaw.telegram, base.businessContact.telegram, 80),
    subscriptionNote:
      cleanText(bcRaw.subscriptionNote, base.businessContact.subscriptionNote, 200) ||
      DEFAULT_BUSINESS_CONTACT.subscriptionNote,
    enterpriseNote:
      cleanText(bcRaw.enterpriseNote, base.businessContact.enterpriseNote, 240) ||
      DEFAULT_BUSINESS_CONTACT.enterpriseNote,
  };

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : base.enabled,
    mode,
    showShieldedCount:
      typeof obj.showShieldedCount === "boolean" ? obj.showShieldedCount : base.showShieldedCount,
    marketFloorEnabled:
      typeof obj.marketFloorEnabled === "boolean" ? obj.marketFloorEnabled : base.marketFloorEnabled,
    marketMedianRatio: clampNum(obj.marketMedianRatio, 0.05, 0.95, base.marketMedianRatio),
    benchmarkEnabled:
      typeof obj.benchmarkEnabled === "boolean" ? obj.benchmarkEnabled : base.benchmarkEnabled,
    benchmarkDomain: benchDomain,
    benchmarkRatio: clampNum(obj.benchmarkRatio, 0.2, 1.5, base.benchmarkRatio),
    whitelistDomains:
      "whitelistDomains" in obj ? normalizeDomainList(obj.whitelistDomains, []) : [...base.whitelistDomains],
    blacklistDomains:
      "blacklistDomains" in obj ? normalizeDomainList(obj.blacklistDomains, []) : [...base.blacklistDomains],
    subscriberBypassEnabled:
      typeof obj.subscriberBypassEnabled === "boolean"
        ? obj.subscriberBypassEnabled
        : base.subscriberBypassEnabled,
    subscriberUsernames:
      "subscriberUsernames" in obj
        ? normalizeUsernameList(obj.subscriberUsernames, [])
        : [...base.subscriberUsernames],
    businessContact,
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt.trim() ? obj.updatedAt : base.updatedAt,
  };
}

export async function loadPriceShieldPolicy(env: Env): Promise<PriceShieldPolicy> {
  const now = Date.now();
  if (cachedPolicy && now - cachedPolicy.fetchedAt < POLICY_CACHE_TTL_MS) {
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
  cachedPolicy = { value: policy, fetchedAt: now };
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
  cachedPolicy = { value: next, fetchedAt: Date.now() };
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

export async function resolveShieldContext(
  c: Context<{ Bindings: Env }>,
  policyOverride?: PriceShieldPolicy,
): Promise<ShieldRequestContext> {
  const policy = policyOverride ?? (await loadPriceShieldPolicy(c.env));
  const username = await getAuthenticatedUsername(c);
  const isSubscriber = Boolean(
    username && policy.subscriberUsernames.some((u) => u === username.toLowerCase()),
  );
  const wantsUnfiltered =
    c.req.query("unfiltered") === "1" || c.req.header("x-rp-unfiltered") === "1";
  const unfilteredActive = Boolean(policy.subscriberBypassEnabled && isSubscriber && wantsUnfiltered);
  return {
    policy,
    username,
    isSubscriber,
    unfilteredActive,
    active: Boolean(policy.enabled && !unfilteredActive),
  };
}

export interface ModelFloorResult {
  effectiveFloorCny: number;
  marketFloorCny: number;
  benchmarkFloorCny: number;
  benchmarkMonthlyCny: number | null;
  basis: "benchmark" | "market_median" | "mixed" | "none";
}

export function computeModelFloor(
  policy: PriceShieldPolicy,
  marketMedianCny: number | null,
  benchmarkMonthlyCny: number | null,
): ModelFloorResult {
  const marketFloorCny =
    policy.marketFloorEnabled && marketMedianCny != null && marketMedianCny > 0
      ? Math.round(marketMedianCny * policy.marketMedianRatio * 10000) / 10000
      : 0;
  const benchmarkFloorCny =
    policy.benchmarkEnabled && benchmarkMonthlyCny != null && benchmarkMonthlyCny > 0
      ? Math.round(benchmarkMonthlyCny * policy.benchmarkRatio * 10000) / 10000
      : 0;
  const effectiveFloorCny = Math.max(marketFloorCny, benchmarkFloorCny);

  let basis: ModelFloorResult["basis"] = "none";
  if (effectiveFloorCny > 0) {
    if (benchmarkFloorCny > 0 && marketFloorCny > 0) {
      basis = benchmarkFloorCny >= marketFloorCny ? "benchmark" : "mixed";
    } else if (benchmarkFloorCny > 0) {
      basis = "benchmark";
    } else {
      basis = "market_median";
    }
  }

  return {
    effectiveFloorCny,
    marketFloorCny,
    benchmarkFloorCny,
    benchmarkMonthlyCny,
    basis,
  };
}

export function evaluateQuoteShield(
  policy: PriceShieldPolicy,
  domain: string,
  monthlyCny: number | null,
  isFree: boolean,
  floor: ModelFloorResult,
): { shielded: boolean; reason: "blacklist" | "below_benchmark" | "below_market_floor" | null } {
  if (!policy.enabled) return { shielded: false, reason: null };
  if (matchesDomainList(domain, policy.whitelistDomains)) {
    return { shielded: false, reason: null };
  }
  if (matchesDomainList(domain, policy.blacklistDomains)) {
    return { shielded: true, reason: "blacklist" };
  }
  if (isFree) return { shielded: false, reason: null };
  if (monthlyCny != null && monthlyCny > 0 && floor.effectiveFloorCny > 0 && monthlyCny < floor.effectiveFloorCny) {
    const reason =
      floor.benchmarkFloorCny > 0 && monthlyCny < floor.benchmarkFloorCny
        ? "below_benchmark"
        : "below_market_floor";
    return { shielded: true, reason };
  }
  return { shielded: false, reason: null };
}

/**
 * Resolves lowest paid monthly price of `policy.benchmarkDomain` for each flagship model
 * from internal zero-D1 snapshots (cached per isolate).
 */
export async function getBenchmarkPricesByModel(
  env: Env,
  policy: PriceShieldPolicy,
): Promise<Map<string, number>> {
  const core = await loadCoreSnapshot(env);
  const cacheKey = `${core?.dataVersion ?? "none"}|${policy.benchmarkDomain}`;
  if (cachedBenchMap && cachedBenchMap.key === cacheKey) {
    return cachedBenchMap.prices;
  }

  const prices = new Map<string, number>();
  if (!core || !policy.benchmarkDomain) {
    cachedBenchMap = { key: cacheKey, prices };
    return prices;
  }

  const stationsSnap = await loadStationsSnapshot(env);
  const benchDomainLower = policy.benchmarkDomain.trim().toLowerCase();

  for (const fm of core.flagships) {
    const mSnap = await loadMarketQuotesSnapshot(env, fm.slug);
    if (!mSnap || !stationsSnap) continue;
    let best: number | null = null;
    for (const q of mSnap.rows) {
      const st = stationsSnap.list[q[0]];
      if (!st) continue;
      if (st.domainLower !== benchDomainLower && !st.domainLower.endsWith(`.${benchDomainLower}`)) continue;
      const monCny = q[9];
      const isFree = q[11] === 1;
      if (isFree || monCny == null || monCny <= 0) continue;
      if (best == null || monCny < best) best = monCny;
    }
    if (best != null) {
      prices.set(fm.slug, best);
    }
  }

  cachedBenchMap = { key: cacheKey, prices };
  return prices;
}

/**
 * Computes the global domain shield set used by non-model-specific routes
 * (`/leaderboard`, `/search`, `/changes`, `/trust`, `/compare`, `/sites/*`, `/reveal`, `/probe-embed`).
 *
 * A non-whitelisted domain is globally shielded if:
 *  1. It matches `blacklistDomains`, OR
 *  2. Any of its flagship quotes is an extreme outlier below the market-median floor (`< marketMedian * ratio`), OR
 *  3. All of its available flagship prices are below their effective (market/benchmark) floors.
 */
export async function getGlobalShieldedDomains(
  env: Env,
  policy: PriceShieldPolicy,
): Promise<{ domains: Set<string>; reasons: Map<string, string> }> {
  if (!policy.enabled) {
    return { domains: new Set(), reasons: new Map() };
  }

  const core = await loadCoreSnapshot(env);
  const cacheKey = [
    core?.dataVersion ?? "none",
    policy.updatedAt,
    policy.marketFloorEnabled,
    policy.marketMedianRatio,
    policy.benchmarkEnabled,
    policy.benchmarkDomain,
    policy.benchmarkRatio,
    policy.whitelistDomains.join(","),
    policy.blacklistDomains.join(","),
  ].join("|");

  if (cachedGlobalShield && cachedGlobalShield.key === cacheKey) {
    return { domains: cachedGlobalShield.domains, reasons: cachedGlobalShield.reasons };
  }

  const domains = new Set<string>();
  const reasons = new Map<string, string>();
  const stationsSnap = await loadStationsSnapshot(env);

  if (core && stationsSnap) {
    const benchPrices = await getBenchmarkPricesByModel(env, policy);
    const flagshipMedians = new Map<string, number | null>(
      core.flagships.map((f) => [f.slug, f.medianMonthlyCny]),
    );

    const dsFloor = computeModelFloor(
      policy,
      flagshipMedians.get("deepseek-v4.1-flash") ?? null,
      benchPrices.get("deepseek-v4.1-flash") ?? null,
    );
    const claudeFloor = computeModelFloor(
      policy,
      flagshipMedians.get("claude-sonnet-5-5") ?? null,
      benchPrices.get("claude-sonnet-5-5") ?? null,
    );
    const gptFloor = computeModelFloor(
      policy,
      flagshipMedians.get("gpt-6-astra") ?? null,
      benchPrices.get("gpt-6-astra") ?? null,
    );

    for (const st of stationsSnap.list) {
      if (matchesDomainList(st.domainLower, policy.whitelistDomains)) continue;
      if (matchesDomainList(st.domainLower, policy.blacklistDomains)) {
        domains.add(st.domainLower);
        reasons.set(st.domainLower, "blacklist");
        continue;
      }

      const checks: Array<{ val: number | null; floor: ModelFloorResult }> = [
        { val: st.dsMon, floor: dsFloor },
        { val: st.claudeMon, floor: claudeFloor },
        { val: st.gptMon, floor: gptFloor },
      ];

      let extremeLow = false;
      let pricedCount = 0;
      let belowEffectiveCount = 0;
      let belowBenchHit = false;

      for (const item of checks) {
        if (item.val == null || item.val <= 0) continue;
        pricedCount += 1;
        if (item.floor.marketFloorCny > 0 && item.val < item.floor.marketFloorCny) {
          extremeLow = true;
        }
        if (item.floor.effectiveFloorCny > 0 && item.val < item.floor.effectiveFloorCny) {
          belowEffectiveCount += 1;
          if (item.floor.benchmarkFloorCny > 0 && item.val < item.floor.benchmarkFloorCny) {
            belowBenchHit = true;
          }
        }
      }

      if (extremeLow || (pricedCount > 0 && belowEffectiveCount === pricedCount)) {
        domains.add(st.domainLower);
        reasons.set(st.domainLower, belowBenchHit && !extremeLow ? "below_benchmark" : "below_market_floor");
      }
    }
  }

  cachedGlobalShield = { key: cacheKey, domains, reasons };
  return { domains, reasons };
}

export async function isDomainGloballyShielded(
  env: Env,
  policy: PriceShieldPolicy,
  domain: string,
): Promise<{ shielded: boolean; reason: string | null }> {
  if (!policy.enabled) return { shielded: false, reason: null };
  const clean = domain.trim().toLowerCase();
  if (!clean) return { shielded: false, reason: null };
  if (matchesDomainList(clean, policy.whitelistDomains)) {
    return { shielded: false, reason: null };
  }
  if (matchesDomainList(clean, policy.blacklistDomains)) {
    return { shielded: true, reason: "blacklist" };
  }
  const { domains, reasons } = await getGlobalShieldedDomains(env, policy);
  if (domains.has(clean)) {
    return { shielded: true, reason: reasons.get(clean) ?? "below_market_floor" };
  }
  return { shielded: false, reason: null };
}

export function priceShieldedJson(c: Context<{ Bindings: Env }>, policy: PriceShieldPolicy) {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      ok: false,
      code: "price_shielded",
      error:
        "该渠道属于受保护的异常低价或敏感通道，已按市场稳定策略隐藏真实域名与直达入口。如需完整行情请开通专业订阅，或联系商务合作申请白名单。",
      businessContact: policy.businessContact,
    },
    403,
  );
}

export function buildPublicShieldMeta(
  ctx: ShieldRequestContext,
  opts: {
    shieldedCount: number;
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
    floorBasis: opts.floorBasis ?? "none",
    effectiveFloorCny: opts.effectiveFloorCny ?? null,
    benchmarkDomain: ctx.policy.benchmarkEnabled ? ctx.policy.benchmarkDomain : null,
    isSubscriber: ctx.isSubscriber,
    unfilteredActive: ctx.unfilteredActive,
    businessContact: ctx.policy.businessContact,
  };
}

export async function computeShieldImpactSummary(env: Env, policy: PriceShieldPolicy) {
  const core = await loadCoreSnapshot(env);
  const stationsSnap = await loadStationsSnapshot(env);
  const benchPrices = await getBenchmarkPricesByModel(env, policy);
  const globalSet = await getGlobalShieldedDomains(env, policy);

  const models: Array<{
    slug: string;
    displayName: string;
    medianMonthlyCny: number | null;
    benchmarkMonthlyCny: number | null;
    marketFloorCny: number;
    benchmarkFloorCny: number;
    effectiveFloorCny: number;
    totalStations: number;
    shieldedStations: number;
  }> = [];

  if (core && stationsSnap) {
    for (const fm of core.flagships) {
      const mSnap = await loadMarketQuotesSnapshot(env, fm.slug);
      const benchPrice = benchPrices.get(fm.slug) ?? null;
      const floor = computeModelFloor(policy, fm.medianMonthlyCny, benchPrice);
      const seenTotal = new Set<string>();
      const seenShielded = new Set<string>();
      if (mSnap) {
        for (const q of mSnap.rows) {
          const st = stationsSnap.list[q[0]];
          if (!st || st.status !== "active" || st.isFlagged) continue;
          if (q[3] !== 0) continue; // standard lane only
          seenTotal.add(st.domainLower);
          const verdict = evaluateQuoteShield(policy, st.domainLower, q[9], q[11] === 1, floor);
          if (verdict.shielded) {
            seenShielded.add(st.domainLower);
          }
        }
      }
      models.push({
        slug: fm.slug,
        displayName: fm.displayName,
        medianMonthlyCny: fm.medianMonthlyCny,
        benchmarkMonthlyCny: benchPrice,
        marketFloorCny: floor.marketFloorCny,
        benchmarkFloorCny: floor.benchmarkFloorCny,
        effectiveFloorCny: floor.effectiveFloorCny,
        totalStations: seenTotal.size,
        shieldedStations: seenShielded.size,
      });
    }
  }

  return {
    globalShieldedCount: globalSet.domains.size,
    models,
  };
}

// --- Business & Subscription Inquiries (KV-backed, 0 D1 writes) ---

export async function listBusinessInquiries(env: Env): Promise<BusinessInquiryRecord[]> {
  if (!env.AUTH_KV) return [];
  try {
    const list = await env.AUTH_KV.get<BusinessInquiryRecord[]>(INQUIRIES_KV_KEY, "json");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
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

  if (contact.length < 4) {
    return { ok: false, code: "invalid_contact", error: "请填写有效的联系方式（邮箱 / 微信 / QQ / Telegram）", status: 400 };
  }
  if (message.length < 4) {
    return { ok: false, code: "invalid_message", error: "请简述您的采购、订阅或商务合作需求", status: 400 };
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
  const rand = crypto.randomUUID().slice(0, 8);
  const record: BusinessInquiryRecord = {
    id: `inq_${Date.now().toString(36)}_${rand}`,
    kind: input.kind,
    contact,
    organization,
    domain,
    ...(budget ? { budget } : {}),
    ...(invoiceType ? { invoiceType } : {}),
    message,
    username: input.username ?? null,
    status: "new",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const existing = await listBusinessInquiries(env);
  const next = [record, ...existing].slice(0, MAX_INQUIRIES_STORED);
  await env.AUTH_KV.put(INQUIRIES_KV_KEY, JSON.stringify(next));
  await env.AUTH_KV.put(rlKey, String(used + 1), { expirationTtl: 7200 });

  return { ok: true, record };
}

export async function updateBusinessInquiryStatus(
  env: Env,
  id: string,
  status: "new" | "contacted" | "closed",
): Promise<BusinessInquiryRecord | null> {
  if (!env.AUTH_KV) return null;
  const list = await listBusinessInquiries(env);
  const idx = list.findIndex((item) => item.id === id);
  if (idx < 0) return null;
  const target = list[idx]!;
  const updated: BusinessInquiryRecord = {
    ...target,
    status,
    updatedAt: new Date().toISOString(),
  };
  list[idx] = updated;
  await env.AUTH_KV.put(INQUIRIES_KV_KEY, JSON.stringify(list));
  return updated;
}
