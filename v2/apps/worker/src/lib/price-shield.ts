import type { Context } from "hono";
import type { Env } from "../env.js";
import { MEMBERSHIP_PLAN } from "@relay/shared";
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
  subscriptionExpiresAt: string | null;
  unfilteredActive: boolean;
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
export const INQUIRY_ITEM_PREFIX = "inq:item:v1:";
export const SUBSCRIPTION_USER_PREFIX = "sub:user:v1:";
export const ACTIVATION_CODE_PREFIX = "sub:code:v1:";
const INQUIRY_RATE_PREFIX = "inq_ip:";
const REDEEM_RATE_PREFIX = "sub_redeem_ip:";
const POLICY_CACHE_TTL_MS = 20_000;
const MAX_INQUIRIES_STORED = 200;
export const ULTRA_LOW_PER_CALL_FLOOR_CNY = 0.05;

export const DEFAULT_BUSINESS_CONTACT: BusinessContactConfig = {
  headline: "公开透明比价治理 · 效率工具、企业采购与认证合作",
  subline:
    "RelayPrice 坚持公开中立比价，所有价格区间带（含极低价风险带）均透明标注并可通过场景筛选核查；仅对存在明确安全、欺诈或合规黑名单记录的站点实施屏蔽。个人开发者可选购会员（含 Vault 全量预警与实拍快照存档），企业客户可对接对公合同、增值税开票与专属排障，优质站点可申请透明认证合作。",
  subscriptionLabel: `${MEMBERSHIP_PLAN.price} ${MEMBERSHIP_PLAN.shortName}`,
  enterpriseLabel: "企业采购 / 开票",
  businessLabel: "认证入驻 / 商务合作",
  email: "submit@agentied.work",
  qqGroup: "132871458",
  wechat: "",
  telegram: "",
  subscriptionNote: MEMBERSHIP_PLAN.summaryLine,
  enterpriseNote: "专为 1–20 人研发团队、外包公司与创业工作室：统一充值对账单 + 合规增值税发票对接 + 主备不断线（按书面采购方案核定）",
};

export const DEFAULT_PRICE_SHIELD_POLICY: PriceShieldPolicy = {
  enabled: true,
  mode: "aggregate",
  showShieldedCount: true,
  marketFloorEnabled: false,
  marketMedianRatio: 0.4,
  benchmarkEnabled: false,
  benchmarkDomain: "agentied.top",
  benchmarkRatio: 0.9,
  whitelistDomains: ["agentied.top", "api.odys.work", "odys.work", "free.agentied.top"],
  blacklistDomains: [],
  subscriberBypassEnabled: true,
  subscriberUsernames: ["admin@agentied.work"],
  businessContact: { ...DEFAULT_BUSINESS_CONTACT },
  updatedAt: "default-v2",
};

let cachedPolicy: { value: PriceShieldPolicy; fetchedAt: number; kvRef?: KVNamespace } | null = null;
let cachedGlobalShield: {
  key: string;
  assetsRef?: Fetcher;
  domains: Set<string>;
  reasons: Map<string, string>;
} | null = null;
let cachedBenchMap: { key: string; assetsRef?: Fetcher; prices: Map<string, number> } | null = null;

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
  const inWhitelist = Boolean(
    username && policy.subscriberUsernames.some((u) => u === username.toLowerCase()),
  );
  const subRec = username ? await getUserSubscription(c.env, username) : null;
  const isSubscriber = Boolean(inWhitelist || subRec);
  const wantsUnfiltered =
    c.req.query("unfiltered") === "1" || c.req.header("x-rp-unfiltered") === "1";
  const unfilteredActive = Boolean(policy.subscriberBypassEnabled && isSubscriber && wantsUnfiltered);
  return {
    policy,
    username,
    isSubscriber,
    subscriptionExpiresAt: subRec?.expiresAt ?? null,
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
  callCny?: number | null,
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
  if (
    (monthlyCny == null || monthlyCny <= 0) &&
    callCny != null &&
    callCny > 0 &&
    callCny < ULTRA_LOW_PER_CALL_FLOOR_CNY &&
    floor.effectiveFloorCny > 0
  ) {
    return { shielded: true, reason: "below_market_floor" };
  }
  return { shielded: false, reason: null };
}

export function isDomainInShieldSet(
  domain: string | null | undefined,
  policy: PriceShieldPolicy,
  globalShield: { domains: Set<string>; reasons?: Map<string, string> },
): boolean {
  if (!policy.enabled || !domain) return false;
  const clean = domain.trim().toLowerCase();
  if (!clean) return false;
  if (matchesDomainList(clean, policy.whitelistDomains)) return false;
  if (matchesDomainList(clean, policy.blacklistDomains)) return true;
  return globalShield.domains.has(clean);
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
  if (cachedBenchMap && cachedBenchMap.assetsRef === env.ASSETS && cachedBenchMap.key === cacheKey) {
    return cachedBenchMap.prices;
  }

  const prices = new Map<string, number>();
  if (!core || !policy.benchmarkDomain) {
    cachedBenchMap = { key: cacheKey, assetsRef: env.ASSETS, prices };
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

  cachedBenchMap = { key: cacheKey, assetsRef: env.ASSETS, prices };
  return prices;
}

const SHIELD_REASON_PRIORITY: Record<string, number> = {
  below_market_floor: 1,
  below_benchmark: 2,
  blacklist: 3,
};

/**
 * Computes the global domain shield set used across ALL public API routes
 * (`/market`, `/leaderboard`, `/models`, `/search`, `/changes`, `/trust`, `/compare`, `/sites/*`, `/reveal`, `/probe-embed`).
 *
 * A non-whitelisted domain is globally shielded if:
 *  1. It matches `blacklistDomains`, OR
 *  2. ANY paid flagship quote across ALL models in `core.flagships` (token or ultra-low per-call `< ¥0.05`) undercuts its effective floor, OR
 *  3. ANY available 3-column summary flagship quote (`dsMon`, `claudeMon`, `gptMon`) undercuts its effective floor, OR
 *  4. Its overall official-price percentage (`offPct`) undercuts the benchmark or market-median `offPct` floor.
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

  if (cachedGlobalShield && cachedGlobalShield.assetsRef === env.ASSETS && cachedGlobalShield.key === cacheKey) {
    return { domains: cachedGlobalShield.domains, reasons: cachedGlobalShield.reasons };
  }

  const domains = new Set<string>();
  const reasons = new Map<string, string>();
  const markShielded = (domLower: string, reason: "blacklist" | "below_benchmark" | "below_market_floor") => {
    if (!domLower || matchesDomainList(domLower, policy.whitelistDomains)) return;
    domains.add(domLower);
    const prev = reasons.get(domLower);
    if (!prev || (SHIELD_REASON_PRIORITY[reason] ?? 0) > (SHIELD_REASON_PRIORITY[prev] ?? 0)) {
      reasons.set(domLower, reason);
    }
  };

  for (const bl of policy.blacklistDomains) {
    markShielded(bl.trim().toLowerCase(), "blacklist");
  }

  const stationsSnap = await loadStationsSnapshot(env);

  if (core && stationsSnap) {
    const needsPriceFloorScan = policy.benchmarkEnabled || policy.marketFloorEnabled;
    if (needsPriceFloorScan) {
      const [benchPrices, flagshipSnaps] = await Promise.all([
        getBenchmarkPricesByModel(env, policy),
        Promise.all(
          core.flagships.map(async (flagship) => ({
            flagship,
            mSnap: await loadMarketQuotesSnapshot(env, flagship.slug),
          })),
        ),
      ]);

      const floorsBySlug = new Map<string, ModelFloorResult>();

      // 1) Scan EVERY flagship model's market quotes (covers all 6+ flagships & per-call ultra-low pricing)
      for (const { flagship, mSnap } of flagshipSnaps) {
        const floor = computeModelFloor(policy, flagship.medianMonthlyCny, benchPrices.get(flagship.slug) ?? null);
        floorsBySlug.set(flagship.slug, floor);
        if (!mSnap) continue;

        for (const q of mSnap.rows) {
          const st = stationsSnap.list[q[0]];
          if (!st) continue;
          if (matchesDomainList(st.domainLower, policy.whitelistDomains)) continue;
          const isFree = q[11] === 1;
          if (isFree) continue;

          const kind = q[4]; // 0=token, 1=call
          const callCny = q[8];
          const monthlyCny = q[9];

          if (monthlyCny != null && monthlyCny > 0 && floor.effectiveFloorCny > 0 && monthlyCny < floor.effectiveFloorCny) {
            const reason =
              floor.benchmarkFloorCny > 0 && monthlyCny < floor.benchmarkFloorCny
                ? "below_benchmark"
                : "below_market_floor";
            markShielded(st.domainLower, reason);
          } else if (
            kind === 1 &&
            callCny != null &&
            callCny > 0 &&
            callCny < ULTRA_LOW_PER_CALL_FLOOR_CNY &&
            (floor.effectiveFloorCny > 0 || policy.marketFloorEnabled)
          ) {
            markShielded(st.domainLower, "below_market_floor");
          }
        }
      }

      // 2) Compute 3-column floors (st.gptMon tracks gpt-6.1-sol first when present, falling back to gpt-6-astra)
      const dsFloor =
        floorsBySlug.get("deepseek-v4.1-flash") ??
        computeModelFloor(policy, null, benchPrices.get("deepseek-v4.1-flash") ?? null);
      const claudeFloor =
        floorsBySlug.get("claude-sonnet-5-5") ??
        computeModelFloor(policy, null, benchPrices.get("claude-sonnet-5-5") ?? null);
      const gptSummarySlug = floorsBySlug.has("gpt-6.1-sol") ? "gpt-6.1-sol" : "gpt-6-astra";
      const gptFloor =
        floorsBySlug.get(gptSummarySlug) ??
        computeModelFloor(policy, null, benchPrices.get(gptSummarySlug) ?? null);

      // 3) Compute benchmark offPct & market median offPct across active non-flagged priced stations
      const benchStation = policy.benchmarkDomain
        ? stationsSnap.byDomain.get(policy.benchmarkDomain.trim().toLowerCase())
        : undefined;
      const benchOffPct =
        benchStation?.offPct != null && Number.isFinite(benchStation.offPct) && benchStation.offPct > 0
          ? benchStation.offPct
          : 0;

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

      // 4) Scan all stations for blacklist, ANY 3-column undercut, or overall offPct undercut
      for (const st of stationsSnap.list) {
        if (matchesDomainList(st.domainLower, policy.whitelistDomains)) continue;
        if (matchesDomainList(st.domainLower, policy.blacklistDomains)) {
          markShielded(st.domainLower, "blacklist");
          continue;
        }

        const checks: Array<{ val: number | null; floor: ModelFloorResult }> = [
          { val: st.dsMon, floor: dsFloor },
          { val: st.claudeMon, floor: claudeFloor },
          { val: st.gptMon, floor: gptFloor },
        ];

        for (const item of checks) {
          if (item.val == null || item.val <= 0) continue;
          if (item.floor.effectiveFloorCny > 0 && item.val < item.floor.effectiveFloorCny) {
            const reason =
              item.floor.benchmarkFloorCny > 0 && item.val < item.floor.benchmarkFloorCny
                ? "below_benchmark"
                : "below_market_floor";
            markShielded(st.domainLower, reason);
          }
        }

        if (st.offPct != null && Number.isFinite(st.offPct) && st.offPct > 0) {
          if (policy.benchmarkEnabled && benchOffPct > 0 && st.offPct < benchOffPct * policy.benchmarkRatio) {
            markShielded(st.domainLower, "below_benchmark");
          } else if (policy.marketFloorEnabled && medianOffPct > 0 && st.offPct < medianOffPct * policy.marketMedianRatio) {
            markShielded(st.domainLower, "below_market_floor");
          }
        }
      }
    } else if (policy.blacklistDomains.length > 0) {
      // Fast path when floor shielding is disabled: only map blacklisted snapshot domains
      for (const st of stationsSnap.list) {
        if (matchesDomainList(st.domainLower, policy.whitelistDomains)) continue;
        if (matchesDomainList(st.domainLower, policy.blacklistDomains)) {
          markShielded(st.domainLower, "blacklist");
        }
      }
    }
  }

  cachedGlobalShield = { key: cacheKey, assetsRef: env.ASSETS, domains, reasons };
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
          const verdict = evaluateQuoteShield(policy, st.domainLower, q[9], q[11] === 1, floor, q[8]);
          if (verdict.shielded || isDomainInShieldSet(st.domainLower, policy, globalSet)) {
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
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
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
