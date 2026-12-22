import type { Env } from "../env.js";

export const KV_RATE_OVERRIDES_KEY = "rate:overrides:v1";
export const KV_RATE_VOTES_PREFIX = "rate:votes:v1:";
const KV_USER_PREFIX = "u:";

const DEFAULT_ADMIN_USERNAMES = new Set(["admin@agentied.work", "ttjj4581275"]);
const OVERRIDE_MEM_TTL_MS = 15_000;
const CROWD_ACCOUNT_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CROWD_MIN_AGREEING_USERS = 2;
const CROWD_TOLERANCE_RATIO = 0.08;
const MAX_VOTES_PER_DOMAIN = 24;
const VOTE_TTL_SEC = 30 * 24 * 60 * 60;

export type PaidRechargeWalletScope = "exact_domain" | "verified_shared_wallet";

export interface PaidRechargeEvidence {
  rechargeOrderRef: string; // verifiable order/receipt/ledger/spot ID (>= 6 chars, not placeholder/screenshot/projectId)
  paidAmountCny: number; // > 0
  creditedUsd: number; // > 0
  currency?: string; // default 'CNY'
  verifiedAt?: string; // ISO timestamp
  walletScope?: PaidRechargeWalletScope; // default 'exact_domain'
  verifiedDomains?: string[]; // explicit domains when walletScope === 'verified_shared_wallet'
}

export type LiveRateOverrideSource =
  | "admin_free_account"
  | "admin_panel"
  | "crowd_consensus"
  | "intel_screenshot"
  | "procurement_manual"
  | "procurement_stage";

export type LiveRateOverrideLaSource = Exclude<
  LiveRateOverrideSource,
  "crowd_consensus" | "intel_screenshot" | "procurement_stage"
>;

export const LA_PAID_EVIDENCE_ERROR_CODE = "la_requires_verifiable_paid_evidence" as const;
export const LA_PAID_EVIDENCE_ERROR_MESSAGE =
  "L-A 实付核验必须提供可回读的实充订单/流水凭证、实付人民币与实际到账美元额度；仅凭截图或人工估算请保存为 L-B";

const VALID_OVERRIDE_SOURCES = new Set<LiveRateOverrideSource>([
  "admin_free_account",
  "admin_panel",
  "crowd_consensus",
  "intel_screenshot",
  "procurement_manual",
  "procurement_stage",
]);

const FORBIDDEN_LA_SOURCES = new Set<string>([
  "crowd_consensus",
  "intel_screenshot",
  "procurement_stage",
]);

const FORBIDDEN_ORDER_REF_PREFIX_RE =
  /^(?:intel-shot|shot|screenshot|proc|procurement|stage|crowd|consensus|manual|quote|estimate|est)\s*[:_-]/i;

const PLACEHOLDER_ORDER_REFS = new Set<string>([
  "ok",
  "okay",
  "yes",
  "true",
  "test",
  "testing",
  "test123",
  "manual",
  "confirmed",
  "confirm",
  "verified",
  "none",
  "null",
  "undefined",
  "n/a",
  "na",
  "placeholder",
  "todo",
  "tbd",
  "admin",
  "screenshot",
  "temp",
  "fake",
  "dummy",
  "sample",
  "pending",
  "unknown",
  "123456",
  "12345678",
  "abcdef",
  "qwerty",
]);

export interface LiveRateOverride {
  rateCny: number;
  minTopupCny: number | null;
  payments: string[];
  trialBonus: string | null;
  grade: "L-A" | "L-B";
  source: LiveRateOverrideSource;
  verifiedBy: string;
  verifiedAt: string;
  note: string;
  /** Intel id or voucher number backing an override. */
  evidenceRef?: string;
  /** Verifiable paid-recharge proof required for every L-A / VERIFIED override. */
  paidEvidence?: PaidRechargeEvidence;
}

export type LiveRateOverrideEntry = LiveRateOverride;

export interface ValidateLaPaidEvidenceInput {
  source?: string | null;
  rateCny?: number | null;
  paidEvidence?: unknown;
  domain?: string | null;
}

export type ValidateLaPaidEvidenceResult =
  | { ok: true; evidence: PaidRechargeEvidence; computedRateCny: number }
  | {
      ok: false;
      error: typeof LA_PAID_EVIDENCE_ERROR_CODE;
      reason: string;
      message: string;
    };

/**
 * Pure validator enforcing verifiable paid-recharge proof for L-A overrides.
 * Rejects forbidden sources (crowd_consensus / intel_screenshot / procurement_stage),
 * missing or placeholder order references, non-positive / non-finite amounts, and >5% rate drift.
 */
export function validateLaPaidEvidence(input: ValidateLaPaidEvidenceInput): ValidateLaPaidEvidenceResult {
  const fail = (reason: string): ValidateLaPaidEvidenceResult => ({
    ok: false,
    error: LA_PAID_EVIDENCE_ERROR_CODE,
    reason,
    message: LA_PAID_EVIDENCE_ERROR_MESSAGE,
  });

  const cleanSource = typeof input.source === "string" ? input.source.trim().toLowerCase() : "";
  if (FORBIDDEN_LA_SOURCES.has(cleanSource)) {
    return fail(`forbidden_source:${cleanSource}`);
  }

  if (!input.paidEvidence || typeof input.paidEvidence !== "object" || Array.isArray(input.paidEvidence)) {
    return fail("missing_paid_evidence");
  }
  const raw = input.paidEvidence as Record<string, unknown>;

  const rawRef = typeof raw.rechargeOrderRef === "string" ? raw.rechargeOrderRef.trim() : "";
  if (rawRef.length < 6 || rawRef.length > 120) {
    return fail("invalid_recharge_order_ref_length");
  }
  if (/[\r\n\t\x00-\x1f]/.test(rawRef)) {
    return fail("invalid_recharge_order_ref_chars");
  }
  if (FORBIDDEN_ORDER_REF_PREFIX_RE.test(rawRef)) {
    return fail("forbidden_order_ref_prefix");
  }
  if (/^(?:https?:|data:|javascript:)/i.test(rawRef)) {
    return fail("invalid_order_ref_format");
  }
  const refLower = rawRef.toLowerCase();
  if (PLACEHOLDER_ORDER_REFS.has(refLower) || /^([a-z0-9])\1+$/i.test(refLower) || !/[a-z0-9]/i.test(rawRef)) {
    return fail("placeholder_order_ref");
  }

  const paidAmountCny = typeof raw.paidAmountCny === "number" ? raw.paidAmountCny : Number.NaN;
  const creditedUsd = typeof raw.creditedUsd === "number" ? raw.creditedUsd : Number.NaN;
  if (!Number.isFinite(paidAmountCny) || paidAmountCny <= 0 || paidAmountCny > 1_000_000) {
    return fail("invalid_paid_amount_cny");
  }
  if (!Number.isFinite(creditedUsd) || creditedUsd <= 0 || creditedUsd > 1_000_000) {
    return fail("invalid_credited_usd");
  }

  const computedRateCny = Math.round((paidAmountCny / creditedUsd) * 1000) / 1000;
  if (!Number.isFinite(computedRateCny) || computedRateCny < 0.05 || computedRateCny > 20) {
    return fail("computed_rate_out_of_range");
  }

  if (input.rateCny != null) {
    const claimedRate = Number(input.rateCny);
    if (!Number.isFinite(claimedRate) || claimedRate <= 0) {
      return fail("invalid_claimed_rate");
    }
    const relDiff = Math.abs(computedRateCny - claimedRate) / claimedRate;
    if (relDiff > 0.050001) {
      return fail("rate_mismatch_exceeds_5pct");
    }
  }

  let currency = "CNY";
  if (raw.currency !== undefined && raw.currency !== null && raw.currency !== "") {
    if (typeof raw.currency !== "string") return fail("invalid_currency");
    const cur = raw.currency.trim().toUpperCase();
    if (cur !== "CNY" && cur !== "RMB") return fail("unsupported_currency");
    currency = "CNY";
  }

  let verifiedAt: string;
  if (raw.verifiedAt !== undefined && raw.verifiedAt !== null && raw.verifiedAt !== "") {
    if (typeof raw.verifiedAt !== "string" || !Number.isFinite(Date.parse(raw.verifiedAt))) {
      return fail("invalid_verified_at");
    }
    verifiedAt = new Date(Date.parse(raw.verifiedAt)).toISOString();
  } else {
    verifiedAt = new Date().toISOString();
  }

  let walletScope: PaidRechargeWalletScope = "exact_domain";
  if (raw.walletScope !== undefined && raw.walletScope !== null && raw.walletScope !== "") {
    if (raw.walletScope !== "exact_domain" && raw.walletScope !== "verified_shared_wallet") {
      return fail("invalid_wallet_scope");
    }
    walletScope = raw.walletScope;
  }

  let verifiedDomains: string[] | undefined;
  if (walletScope === "verified_shared_wallet") {
    if (!Array.isArray(raw.verifiedDomains)) {
      return fail("shared_wallet_requires_verified_domains");
    }
    const normSet = new Set<string>();
    for (const d of raw.verifiedDomains) {
      const nd = normalizeOverrideDomain(d);
      if (nd) normSet.add(nd);
    }
    const targetDom = input.domain ? normalizeOverrideDomain(input.domain) : "";
    if (targetDom) normSet.add(targetDom);
    if (normSet.size === 0) {
      return fail("shared_wallet_requires_verified_domains");
    }
    verifiedDomains = Array.from(normSet).slice(0, 20);
  }

  const evidence: PaidRechargeEvidence = {
    rechargeOrderRef: rawRef,
    paidAmountCny: Math.round(paidAmountCny * 10000) / 10000,
    creditedUsd: Math.round(creditedUsd * 10000) / 10000,
    currency,
    verifiedAt,
    walletScope,
    ...(verifiedDomains ? { verifiedDomains } : {}),
  };

  return { ok: true, evidence, computedRateCny };
}

/**
 * Returns true ONLY when an override entry is grade L-A backed by verifiable paid-recharge evidence.
 * Legacy unverified L-A KV rows lacking paidEvidence return false so read paths never emit false VERIFIED.
 */
export function hasVerifiableLaEvidence(entry: LiveRateOverride | null | undefined): boolean {
  if (!entry || entry.grade !== "L-A") return false;
  return validateLaPaidEvidence({
    source: entry.source,
    rateCny: entry.rateCny,
    paidEvidence: entry.paidEvidence,
  }).ok;
}

export interface RateOverrideStore {
  version: string;
  updatedAt: string;
  entries: Record<string, LiveRateOverride>;
}

interface CrowdRateVote {
  userHash: string;
  rateCny: number;
  minTopupCny: number | null;
  payments: string[];
  trialBonus: string | null;
  note: string;
  createdAt: string;
}

const EMPTY_STORE: RateOverrideStore = {
  version: "",
  updatedAt: "",
  entries: {},
};

let memoStore: { store: RateOverrideStore; expiresAt: number; kvRef: KVNamespace | undefined } | null = null;

export function resetRateOverrideCacheForTests(): void {
  memoStore = null;
}

export function normalizeOverrideDomain(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = raw.trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) || s.length > 253) return "";
  return s;
}

export function isAdminUsername(username: string | null | undefined, env?: Env): boolean {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean) return false;
  if (DEFAULT_ADMIN_USERNAMES.has(clean)) return true;
  const extra = String((env as Record<string, unknown> | undefined)?.ADMIN_USERNAMES || "").trim();
  if (extra) {
    for (const part of extra.split(",")) {
      if (part.trim().toLowerCase() === clean) return true;
    }
  }
  return false;
}

const AMBIGUOUS_HINT_RE = /(?:请看|请核对|确认|存疑|未知|接口标.*美元汇)/i;

/**
 * Strictly parses human-entered or companion-read `topupActual` strings into CNY per $1 quota.
 * Returns null for ambiguous warning hints or out-of-range values so false overrides are never written.
 */
export function parseTopupActualToCny(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (Number.isFinite(raw) && raw >= 0.05 && raw <= 20) {
      return Math.round(raw * 1000) / 1000;
    }
    return null;
  }
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 120 || AMBIGUOUS_HINT_RE.test(s)) return null;

  const valid = (v: number): number | null =>
    Number.isFinite(v) && v >= 0.05 && v <= 20 ? Math.round(v * 1000) / 1000 : null;

  // 1) ¥X = $Y or X元 = Y美元 / X元兑换Y美金 / X RMB = Y USD / Xr = Y刀
  const cnyToUsd =
    /(?:[¥￥]\s*([0-9]+(?:\.[0-9]+)?)\s*[=＝/:：]\s*\$\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|rmb|cny|r|￥|¥)\s*(?:[=＝/:：]|兑(?:换)?|换)\s*(?:\$\s*)?([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|美刀|刀|usd|\$))/i.exec(
      s,
    );
  if (cnyToUsd) {
    const cny = Number(cnyToUsd[1] ?? cnyToUsd[3]);
    const usd = Number(cnyToUsd[2] ?? cnyToUsd[4]);
    if (usd > 0) return valid(cny / usd);
  }

  // 2) $Y = ¥X or Y美元 = X元 / Y刀 = X人民币
  const usdToCny =
    /(?:\$\s*([0-9]+(?:\.[0-9]+)?)\s*[=＝/:：]\s*[¥￥]\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|美刀|刀|usd|\$)\s*(?:[=＝/:：]|兑(?:换)?|换)\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|rmb|cny|人民币)?)/i.exec(
      s,
    );
  if (usdToCny) {
    const usd = Number(usdToCny[1] ?? usdToCny[3]);
    const cny = Number(usdToCny[2] ?? usdToCny[4]);
    if (usd > 0) return valid(cny / usd);
  }

  // 3) Single-unit expressions: X元/刀, X RMB/USD, ¥X/$1, 1:1
  const perOne =
    /([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|rmb|cny)\s*(?:\/|每)\s*1?\s*(?:美元|美金|刀|usd|\$)/i.exec(s);
  if (perOne) {
    return valid(Number(perOne[1]));
  }

  if (/(?:1\s*[:：]\s*1|一元一刀|1元1刀|1元一刀)/.test(s)) {
    return 1.0;
  }

  return null;
}

export function parseMinTopupToCny(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 && raw <= 10000 ? Math.round(raw * 100) / 100 : null;
  }
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 60) return null;
  const m = /(?:[¥￥]\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|rmb|cny|起充))/i.exec(s);
  if (!m) return null;
  const v = Number(m[1] ?? m[2]);
  return Number.isFinite(v) && v > 0 && v <= 10000 ? Math.round(v * 100) / 100 : null;
}

export function normalizePaymentCodes(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const out = new Set<string>();
  for (const item of rawList) {
    const s = String(item || "").trim().toLowerCase();
    if (!s) continue;
    if (s.includes("alipay") || s.includes("支付宝")) out.add("alipay");
    else if (s.includes("wxpay") || s.includes("wechat") || s.includes("微信")) out.add("wxpay");
    else if (s.includes("stripe") || s.includes("银行卡") || s.includes("card")) out.add("stripe");
    else if (s.includes("usdt") || s.includes("crypto")) out.add("usdt");
    else if (s.includes("card_shop") || s.includes("cdk") || s.includes("卡密") || s.includes("发卡")) {
      out.add("card_shop");
    }
  }
  return Array.from(out).slice(0, 6);
}

function makeVersionTag(nowIso: string): string {
  const compact = nowIso.replace(/[^0-9]/g, "").slice(0, 14);
  const rand = Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, "0");
  return `ro${compact}${rand}`;
}

function parseStoredPaidEvidence(raw: unknown): PaidRechargeEvidence | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const rechargeOrderRef = typeof r.rechargeOrderRef === "string" ? r.rechargeOrderRef.trim().slice(0, 120) : "";
  const paidAmountCny = typeof r.paidAmountCny === "number" && Number.isFinite(r.paidAmountCny) ? r.paidAmountCny : Number.NaN;
  const creditedUsd = typeof r.creditedUsd === "number" && Number.isFinite(r.creditedUsd) ? r.creditedUsd : Number.NaN;
  if (!rechargeOrderRef || !Number.isFinite(paidAmountCny) || !Number.isFinite(creditedUsd)) {
    return undefined;
  }
  const currency =
    typeof r.currency === "string" && r.currency.trim() ? r.currency.trim().toUpperCase().slice(0, 12) : "CNY";
  const verifiedAt =
    typeof r.verifiedAt === "string" && r.verifiedAt.trim() ? r.verifiedAt.trim().slice(0, 40) : undefined;
  const walletScope: PaidRechargeWalletScope =
    r.walletScope === "verified_shared_wallet" ? "verified_shared_wallet" : "exact_domain";
  const verifiedDomains = Array.isArray(r.verifiedDomains)
    ? Array.from(new Set(r.verifiedDomains.map((d) => normalizeOverrideDomain(d)).filter(Boolean))).slice(0, 20)
    : undefined;
  return {
    rechargeOrderRef,
    paidAmountCny: Math.round(paidAmountCny * 10000) / 10000,
    creditedUsd: Math.round(creditedUsd * 10000) / 10000,
    currency,
    ...(verifiedAt ? { verifiedAt } : {}),
    walletScope,
    ...(verifiedDomains && verifiedDomains.length > 0 ? { verifiedDomains } : {}),
  };
}

function parseRateOverrideStorePayload(raw: unknown): RateOverrideStore {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_STORE;
  const rec = raw as Record<string, unknown>;
  const rawEntries =
    rec.entries && typeof rec.entries === "object" && !Array.isArray(rec.entries)
      ? (rec.entries as Record<string, unknown>)
      : {};
  const cleanEntries: Record<string, LiveRateOverride> = {};
  for (const [k, v] of Object.entries(rawEntries)) {
    const dom = normalizeOverrideDomain(k);
    if (!dom || !v || typeof v !== "object") continue;
    const item = v as Record<string, unknown>;
    const rateCny = Number(item.rateCny);
    if (!Number.isFinite(rateCny) || rateCny < 0.05 || rateCny > 20) continue;
    const minTopupRaw = item.minTopupCny == null ? null : Number(item.minTopupCny);
    const minTopupCny =
      minTopupRaw != null && Number.isFinite(minTopupRaw) && minTopupRaw > 0 && minTopupRaw <= 10000
        ? Math.round(minTopupRaw * 100) / 100
        : null;
    const rawSource = typeof item.source === "string" ? (item.source as LiveRateOverrideSource) : "admin_panel";
    const source: LiveRateOverrideSource = VALID_OVERRIDE_SOURCES.has(rawSource) ? rawSource : "admin_panel";
    const paidEvidence = parseStoredPaidEvidence(item.paidEvidence);
    cleanEntries[dom] = {
      rateCny: Math.round(rateCny * 1000) / 1000,
      minTopupCny,
      payments: normalizePaymentCodes(item.payments),
      trialBonus:
        typeof item.trialBonus === "string" && item.trialBonus.trim() ? item.trialBonus.trim().slice(0, 80) : null,
      grade: item.grade === "L-A" ? "L-A" : "L-B",
      source,
      verifiedBy: typeof item.verifiedBy === "string" ? item.verifiedBy.slice(0, 40) : "admin",
      verifiedAt: typeof item.verifiedAt === "string" ? item.verifiedAt : new Date().toISOString(),
      note: typeof item.note === "string" ? item.note.slice(0, 200) : "",
      ...(typeof item.evidenceRef === "string" && item.evidenceRef.trim()
        ? { evidenceRef: item.evidenceRef.trim().slice(0, 120) }
        : {}),
      ...(paidEvidence ? { paidEvidence } : {}),
    };
  }
  return {
    version: typeof rec.version === "string" ? rec.version : "",
    updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : "",
    entries: cleanEntries,
  };
}

async function readLiveRateOverridesStrict(kv: KVNamespace): Promise<RateOverrideStore> {
  const raw = await kv.get<unknown>(KV_RATE_OVERRIDES_KEY, "json");
  return parseRateOverrideStorePayload(raw);
}

export async function loadLiveRateOverrides(env: Env): Promise<RateOverrideStore> {
  const kv = env.AUTH_KV;
  if (!kv) return EMPTY_STORE;

  const now = Date.now();
  if (memoStore && memoStore.kvRef === kv && memoStore.expiresAt > now) {
    return memoStore.store;
  }

  try {
    const store = await readLiveRateOverridesStrict(kv);
    memoStore = { store, expiresAt: now + OVERRIDE_MEM_TTL_MS, kvRef: kv };
    return store;
  } catch {
    // Soft fail to empty overrides on transient KV error
  }

  memoStore = { store: EMPTY_STORE, expiresAt: now + OVERRIDE_MEM_TTL_MS, kvRef: kv };
  return EMPTY_STORE;
}

interface UpsertLiveRateOverrideBaseInput {
  rateCny: number;
  minTopupCny?: number | null;
  payments?: string[];
  trialBonus?: string | null;
  verifiedBy?: string;
  note?: string;
  evidenceRef?: string | null;
  /** Audit actor; defaults to 'consensus' for crowd_consensus, else the admin account. */
  actor?: string;
}

export type UpsertLiveRateOverrideInput =
  | (UpsertLiveRateOverrideBaseInput & {
      grade: "L-A";
      source: LiveRateOverrideLaSource;
      paidEvidence: PaidRechargeEvidence;
    })
  | (UpsertLiveRateOverrideBaseInput & {
      grade: "L-B";
      source: LiveRateOverrideSource;
      paidEvidence?: PaidRechargeEvidence | null;
    });

export async function upsertLiveRateOverride(
  env: Env,
  domain: string,
  input: UpsertLiveRateOverrideInput,
): Promise<{
  ok: boolean;
  error?: string;
  message?: string;
  override?: LiveRateOverride;
  version: string;
}> {
  const kv = env.AUTH_KV;
  const dom = normalizeOverrideDomain(domain);
  if (!kv) return { ok: false, error: "kv_unavailable", version: "" };
  if (!dom) return { ok: false, error: "invalid_domain", version: "" };

  const rateCny = Number(input.rateCny);
  if (!Number.isFinite(rateCny) || rateCny < 0.05 || rateCny > 20) {
    return { ok: false, error: "invalid_rate_cny", version: "" };
  }

  if (input.grade !== "L-A" && input.grade !== "L-B") {
    return { ok: false, error: "invalid_grade", version: "" };
  }

  // Strictly enforce verifiable paid-recharge evidence for EVERY L-A write — zero source exemptions.
  let validatedPaidEvidence: PaidRechargeEvidence | undefined;
  if (input.grade === "L-A") {
    const check = validateLaPaidEvidence({
      source: input.source,
      rateCny,
      paidEvidence: (input as { paidEvidence?: unknown }).paidEvidence,
      domain: dom,
    });
    if (!check.ok) {
      return {
        ok: false,
        error: check.error,
        message: check.message,
        version: "",
      };
    }
    validatedPaidEvidence = check.evidence;
  }

  // Bypass memo to read latest KV state before writing; abort on read failure so we never wipe sibling entries.
  memoStore = null;
  let current: RateOverrideStore;
  try {
    current = await readLiveRateOverridesStrict(kv);
  } catch {
    return { ok: false, error: "kv_read_failed", version: "" };
  }
  const prev = current.entries[dom];

  // Do not let L-B (including crowd_consensus / intel_screenshot / procurement_manual) downgrade an existing L-A override
  if (prev && prev.grade === "L-A" && input.grade !== "L-A") {
    return { ok: false, error: "would_downgrade_verified", override: prev, version: current.version };
  }

  const nowIso = new Date().toISOString();
  const minVal =
    input.minTopupCny != null && Number.isFinite(input.minTopupCny) && input.minTopupCny > 0 && input.minTopupCny <= 10000
      ? Math.round(input.minTopupCny * 100) / 100
      : (prev?.minTopupCny ?? null);

  const mergedPays = Array.from(
    new Set([...(prev?.payments ?? []), ...normalizePaymentCodes(input.payments ?? [])]),
  ).slice(0, 6);

  const safeSource: LiveRateOverrideSource = VALID_OVERRIDE_SOURCES.has(input.source)
    ? input.source
    : "admin_panel";

  const nextEntry: LiveRateOverride = {
    rateCny: Math.round(rateCny * 1000) / 1000,
    minTopupCny: minVal,
    payments: mergedPays,
    trialBonus:
      typeof input.trialBonus === "string" && input.trialBonus.trim()
        ? input.trialBonus.trim().slice(0, 80)
        : (prev?.trialBonus ?? null),
    grade: input.grade,
    source: safeSource,
    verifiedBy: (input.verifiedBy || (input.grade === "L-A" ? "admin" : "crowd")).slice(0, 40),
    verifiedAt: nowIso,
    note: typeof input.note === "string" ? input.note.trim().slice(0, 200) : (prev?.note ?? ""),
    ...(validatedPaidEvidence ? { paidEvidence: validatedPaidEvidence } : {}),
  };
  const evidenceRef = normalizeEvidenceRef(input.evidenceRef) ?? validatedPaidEvidence?.rechargeOrderRef ?? null;
  if (evidenceRef) nextEntry.evidenceRef = evidenceRef;

  const nextVersion = makeVersionTag(nowIso);
  const nextStore: RateOverrideStore = {
    version: nextVersion,
    updatedAt: nowIso,
    entries: {
      ...current.entries,
      [dom]: nextEntry,
    },
  };

  await kv.put(KV_RATE_OVERRIDES_KEY, JSON.stringify(nextStore));
  memoStore = { store: nextStore, expiresAt: Date.now() + OVERRIDE_MEM_TTL_MS, kvRef: kv };

  await appendRateAudit(env, {
    ts: nowIso,
    actor: input.actor || (safeSource === "crowd_consensus" ? "consensus" : ADMIN_AUDIT_ACTOR),
    action: safeSource === "crowd_consensus" ? "consensus_promote" : "admin_override",
    domain: dom,
    grade: nextEntry.grade,
    rateFlag: nextEntry.grade === "L-A" ? "VERIFIED" : "MULTI_SOURCE",
    rate: nextEntry.rateCny,
    ...(prev ? { prevRate: prev.rateCny, prevGrade: prev.grade } : {}),
    ...(evidenceRef ? { evidenceRef } : {}),
    note: nextEntry.note,
  });
  return { ok: true, override: nextEntry, version: nextVersion };
}

export async function deleteLiveRateOverride(
  env: Env,
  domain: string,
  opts?: { actor?: string; note?: string; evidenceRef?: string | null },
): Promise<{ ok: boolean; removed: boolean; version: string }> {
  const kv = env.AUTH_KV;
  const dom = normalizeOverrideDomain(domain);
  if (!kv || !dom) return { ok: false, removed: false, version: "" };

  memoStore = null;
  let current: RateOverrideStore;
  try {
    current = await readLiveRateOverridesStrict(kv);
  } catch {
    return { ok: false, removed: false, version: "" };
  }
  if (!current.entries[dom]) {
    return { ok: true, removed: false, version: current.version };
  }

  const nextEntries = { ...current.entries };
  delete nextEntries[dom];
  const nowIso = new Date().toISOString();
  const nextVersion = makeVersionTag(nowIso);
  const nextStore: RateOverrideStore = {
    version: nextVersion,
    updatedAt: nowIso,
    entries: nextEntries,
  };

  await kv.put(KV_RATE_OVERRIDES_KEY, JSON.stringify(nextStore));
  memoStore = { store: nextStore, expiresAt: Date.now() + OVERRIDE_MEM_TTL_MS, kvRef: kv };

  const removedEntry = current.entries[dom]!;
  const delEvidence = normalizeEvidenceRef(opts?.evidenceRef);
  await appendRateAudit(env, {
    ts: nowIso,
    actor: opts?.actor || ADMIN_AUDIT_ACTOR,
    action: "admin_delete",
    domain: dom,
    grade: null,
    rateFlag: "REVOKED",
    rate: null,
    prevRate: removedEntry.rateCny,
    prevGrade: removedEntry.grade,
    ...(delEvidence ? { evidenceRef: delEvidence } : {}),
    note: (opts?.note || "撤销实时汇率覆盖").slice(0, 200),
  });
  return { ok: true, removed: true, version: nextVersion };
}

// ---------------------------------------------------------------------------
// Append-only rate audit log: one independent KV key per record (never an array key).
// ---------------------------------------------------------------------------

export const KV_RATE_AUDIT_PREFIX = "rate:audit:v1:";
export const ADMIN_AUDIT_ACTOR = "admin@agentied.work";
const RATE_AUDIT_TTL_SEC = 400 * 24 * 60 * 60;
const RATE_AUDIT_MAX_LIMIT = 200;
const RATE_AUDIT_MAX_LIST_PAGES = 30;
const RATE_AUDIT_PUBLIC_NOTE_MAX = 120;
let lastAuditTs = "";

export type RateAuditAction = "admin_override" | "admin_delete" | "consensus_promote";

export interface RateAuditRecord {
  id: string;
  ts: string;
  actor: string;
  action: RateAuditAction;
  domain: string;
  grade: string | null;
  rateFlag: string;
  rate: number | null;
  prevRate?: number | null;
  prevGrade?: string | null;
  evidenceRef?: string;
  note: string;
}

export type RateAuditInput = Omit<RateAuditRecord, "id" | "ts"> & { ts?: string };

/** Trimmed evidence reference (>=3 chars) or null when missing/too short. */
export function normalizeEvidenceRef(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  return s.length >= 3 ? s.slice(0, 120) : null;
}

function randHex6(): string {
  const buf = new Uint8Array(3);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Appends one audit record under its own key. Never throws; returns null on failure. */
export async function appendRateAudit(env: Env, rec: RateAuditInput): Promise<RateAuditRecord | null> {
  try {
    const kv = env.AUTH_KV;
    if (!kv) return null;
    let ts = rec.ts || new Date().toISOString();
    // Keep near-simultaneous appends from one isolate strictly ordered (key suffix is random).
    if (lastAuditTs) {
      const lastMs = Date.parse(lastAuditTs);
      const curMs = Date.parse(ts);
      if (Number.isFinite(lastMs) && Number.isFinite(curMs) && curMs <= lastMs && lastMs - curMs <= 2000) {
        ts = new Date(lastMs + 1).toISOString();
      }
    }
    lastAuditTs = ts;
    const id = `${ts}-${randHex6()}`;
    // Explicit whitelist: never persist stray fields (screenshots, dataUrls, ...).
    const full: RateAuditRecord = {
      id,
      ts,
      actor: String(rec.actor ?? "system").slice(0, 80),
      action: rec.action,
      domain: String(rec.domain ?? "").slice(0, 253),
      grade: rec.grade ?? null,
      rateFlag: String(rec.rateFlag ?? ""),
      rate: rec.rate ?? null,
      ...(rec.prevRate !== undefined ? { prevRate: rec.prevRate } : {}),
      ...(rec.prevGrade !== undefined ? { prevGrade: rec.prevGrade } : {}),
      ...(rec.evidenceRef ? { evidenceRef: String(rec.evidenceRef).slice(0, 120) } : {}),
      note: String(rec.note ?? "").slice(0, 200),
    };
    await kv.put(`${KV_RATE_AUDIT_PREFIX}${id}`, JSON.stringify(full), { expirationTtl: RATE_AUDIT_TTL_SEC });
    return full;
  } catch (e) {
    console.warn("rate audit append failed", e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** Newest-first audit records (limit clamped to 1..200). Soft-fails to []. */
export async function listRateAuditRecords(env: Env, limit = 50): Promise<RateAuditRecord[]> {
  const kv = env.AUTH_KV;
  if (!kv) return [];
  const n = Math.max(1, Math.min(RATE_AUDIT_MAX_LIMIT, Math.floor(Number(limit)) || 50));
  try {
    // KV lists keys lexicographically (= chronological for fixed-width ISO ts); page through all, keep the tail.
    const names: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < RATE_AUDIT_MAX_LIST_PAGES; page++) {
      const res = (await kv.list({ prefix: KV_RATE_AUDIT_PREFIX, cursor, limit: 1000 })) as {
        keys: Array<{ name: string }>;
        list_complete: boolean;
        cursor?: string;
      };
      for (const k of res.keys) names.push(k.name);
      if (res.list_complete || !res.cursor) break;
      cursor = res.cursor;
    }
    names.sort();
    const newest = names.slice(-n).reverse();
    const rows = await Promise.all(
      newest.map(async (name) => {
        try {
          const raw = await kv.get<unknown>(name, "json");
          return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as RateAuditRecord) : null;
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((r): r is RateAuditRecord => r !== null);
  } catch (e) {
    console.warn("rate audit list failed", e instanceof Error ? e.message : String(e));
    return [];
  }
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function scrubEmails(s: string): string {
  return s.replace(EMAIL_RE, "管理员");
}

/** Public-safe projection: admin emails masked, note <=120 chars, no screenshot/dataUrl fields. */
export function toPublicRateAuditRecord(rec: RateAuditRecord): Record<string, unknown> {
  const actorRaw = String(rec.actor ?? "");
  const actor = actorRaw.includes("@") || actorRaw.toLowerCase() === "admin" ? "管理员" : actorRaw.slice(0, 40);
  return {
    id: String(rec.id ?? ""),
    ts: String(rec.ts ?? ""),
    actor,
    action: rec.action,
    domain: String(rec.domain ?? ""),
    grade: rec.grade ?? null,
    rateFlag: rec.rateFlag,
    rate: rec.rate ?? null,
    prevRate: rec.prevRate ?? null,
    prevGrade: rec.prevGrade ?? null,
    evidenceRef: rec.evidenceRef ? scrubEmails(String(rec.evidenceRef)).slice(0, 60) : null,
    note: scrubEmails(String(rec.note ?? "")).slice(0, RATE_AUDIT_PUBLIC_NOTE_MAX),
  };
}

async function sha256Short(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function isVeteranAccount(env: Env, username: string, nowMs: number): Promise<boolean> {
  const kv = env.AUTH_KV;
  if (!kv || !username) return false;
  try {
    const raw = await kv.get<{ created_at?: string }>(`${KV_USER_PREFIX}${username.toLowerCase()}`, "json");
    if (!raw || typeof raw.created_at !== "string") return false;
    const createdMs = Date.parse(raw.created_at);
    return Number.isFinite(createdMs) && nowMs - createdMs >= CROWD_ACCOUNT_MIN_AGE_MS;
  } catch {
    return false;
  }
}

export interface CrowdVoteOutcome {
  eligible: boolean;
  agreeingUsers: number;
  neededUsers: number;
  promoted: boolean;
  effectiveRateCny?: number;
}

/**
 * Anti-poisoning crowd consensus for non-admin rate submissions:
 * - Requires authenticated account age >= 7 days (from AUTH_KV u:<username>).
 * - Deduplicates by salted username hash (1 active vote per user per domain).
 * - Automatically promotes to L-B MULTI_SOURCE override once >= 2 independent 7d+ accounts agree within +-8%.
 */
export async function recordCrowdRateVote(
  env: Env,
  domain: string,
  input: {
    username: string;
    rateCny: number;
    minTopupCny?: number | null;
    payments?: string[];
    trialBonus?: string | null;
    note?: string;
    nowMs?: number;
  },
): Promise<CrowdVoteOutcome> {
  const kv = env.AUTH_KV;
  const dom = normalizeOverrideDomain(domain);
  const nowMs = input.nowMs ?? Date.now();
  if (!kv || !dom || !input.username) {
    return { eligible: false, agreeingUsers: 0, neededUsers: CROWD_MIN_AGREEING_USERS, promoted: false };
  }

  const eligible = await isVeteranAccount(env, input.username, nowMs);
  if (!eligible) {
    return { eligible: false, agreeingUsers: 0, neededUsers: CROWD_MIN_AGREEING_USERS, promoted: false };
  }

  const salt = env.REVIEW_SALT || "relay-rate-vote-v1";
  const userHash = await sha256Short(`${input.username.toLowerCase()}:${salt}:${dom}`);
  const key = `${KV_RATE_VOTES_PREFIX}${dom}`;

  let votes: CrowdRateVote[] = [];
  try {
    const raw = await kv.get<unknown>(key, "json");
    if (Array.isArray(raw)) {
      votes = raw.filter(
        (v): v is CrowdRateVote =>
          Boolean(v && typeof v === "object" && typeof (v as CrowdRateVote).userHash === "string"),
      );
    }
  } catch {
    votes = [];
  }

  const nowIso = new Date(nowMs).toISOString();
  const prevSameUser = votes.find((v) => v.userHash === userHash);
  const nextVote: CrowdRateVote = {
    userHash,
    rateCny: Math.round(input.rateCny * 1000) / 1000,
    minTopupCny: input.minTopupCny ?? prevSameUser?.minTopupCny ?? null,
    payments:
      input.payments && input.payments.length > 0
        ? normalizePaymentCodes(input.payments)
        : (prevSameUser?.payments ?? []),
    trialBonus: input.trialBonus ? input.trialBonus.slice(0, 80) : (prevSameUser?.trialBonus ?? null),
    note: (input.note || "").trim().slice(0, 160) || (prevSameUser?.note ?? ""),
    createdAt: nowIso,
  };

  const deduped = [nextVote, ...votes.filter((v) => v.userHash !== userHash)].slice(0, MAX_VOTES_PER_DOMAIN);
  await kv.put(key, JSON.stringify(deduped), { expirationTtl: VOTE_TTL_SEC });

  // Find votes agreeing with this submission within +-8%
  const cluster = deduped.filter(
    (v) => Math.abs(v.rateCny - nextVote.rateCny) / Math.max(nextVote.rateCny, 0.05) <= CROWD_TOLERANCE_RATIO,
  );
  const agreeingUsers = cluster.length;
  if (agreeingUsers >= CROWD_MIN_AGREEING_USERS) {
    // Use median of agreeing cluster
    const sortedRates = cluster.map((v) => v.rateCny).sort((a, b) => a - b);
    const mid = Math.floor(sortedRates.length / 2);
    const consensusRate =
      sortedRates.length % 2 === 1
        ? sortedRates[mid]!
        : Math.round(((sortedRates[mid - 1]! + sortedRates[mid]!) / 2) * 1000) / 1000;
    const allPays = Array.from(new Set(cluster.flatMap((v) => v.payments)));
    const firstMin = cluster.find((v) => v.minTopupCny != null)?.minTopupCny ?? null;
    const firstBonus = cluster.find((v) => v.trialBonus)?.trialBonus ?? null;

    const up = await upsertLiveRateOverride(env, dom, {
      rateCny: consensusRate,
      minTopupCny: firstMin,
      payments: allPays,
      trialBonus: firstBonus,
      grade: "L-B",
      source: "crowd_consensus",
      verifiedBy: `${agreeingUsers}位7天+用户交叉实测`,
      note: nextVote.note || `社区 ${agreeingUsers} 位独立老账号一致确认实付汇率 ¥${consensusRate}=$1`,
    });
    return {
      eligible: true,
      agreeingUsers,
      neededUsers: CROWD_MIN_AGREEING_USERS,
      promoted: up.ok,
      effectiveRateCny: up.override?.rateCny ?? consensusRate,
    };
  }

  return {
    eligible: true,
    agreeingUsers,
    neededUsers: CROWD_MIN_AGREEING_USERS,
    promoted: false,
  };
}
