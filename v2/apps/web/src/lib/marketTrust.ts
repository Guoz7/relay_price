import {
  ApiError,
  fetchMarket,
  isMaskedDomain,
  type MarketQueryParams,
  type MarketResponseTruthed,
} from "./api";
import { appStore, type VaultEntry } from "./store";

const API_BASE = "/api/v1";

export interface MarketRowTrustLayer {
  tier: "T0" | "T1" | "T2" | "T3" | "T4";
  tierLevel: number;
  tierLabel: string;
  antiDowngradeStatus: "pass" | "suspect" | "fail" | null;
  antiDowngradeReason: string | null;
  maxConcurrencyPassed: number | null;
  measuredAggTps: number | null;
  measuredTpm: number | null;
  rateLimit429At: number | null;
  billingRatio: number | null;
  billingStatus: "pass" | "fail" | null;
  context32kOk: boolean | null;
  cacheHitVerified: boolean | null;
  vetoReasons: string[];
  headline: string | null;
  blindspots: string[];
  trafficTier?: string | null;
  trafficLabel?: string | null;
  deliveryScore?: number;
  deliveryMaxScore?: number;
  deliveryVerdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "untested";
  passedGates?: string[];
  failedGates?: string[];
  clusterSize?: number;
  testedModel?: string | null;
  iqPassed?: number | null;
  iqTotal?: number | null;
  p50Ms?: number | null;
  ttftP50Ms?: number | null;
  peakRate?: number | null;
  peakMedianMs?: number | null;
  sr24h?: number | null;
  priceHikes90d?: number | null;
  hasContact?: boolean;
  contactTypes?: string[];
}

export interface MarketTrustSummary {
  liveProbedCount: number;
  antiDowngradePassCount: number;
  caughtRedFlagCount: number;
}

export interface MarketTrustFilters {
  onlyAntiDowngrade?: boolean;
  onlyLiveProbed?: boolean;
  hideTrapGroups?: boolean;
}

export type MarketResponseWithTrust = MarketResponseTruthed & {
  trustSummary?: MarketTrustSummary | null;
};

export interface RowTrustBadge {
  tone: "danger" | "pass" | "info";
  label: string;
  title: string;
}

export type VaultBadgeStatus = "main" | "trial" | "saved" | "eliminated";

export interface VaultRowBadge {
  status: VaultBadgeStatus;
  label: string;
  cls: string;
  entry: VaultEntry;
}

function asFiniteNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function asNullableBool(val: unknown): boolean | null {
  return typeof val === "boolean" ? val : null;
}

function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const s = val.trim();
  return s ? s : null;
}

function asStringList(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
}

export function readRowTrustLayer(row: unknown): MarketRowTrustLayer | null {
  if (!row || typeof row !== "object") return null;
  const raw = (row as { trustLayer?: unknown }).trustLayer;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  const rawTier = typeof obj.tier === "string" ? obj.tier.trim().toUpperCase() : "";
  const tier: MarketRowTrustLayer["tier"] =
    rawTier === "T0" || rawTier === "T1" || rawTier === "T2" || rawTier === "T3" || rawTier === "T4"
      ? rawTier
      : "T0";

  const tierLevel =
    asFiniteNumber(obj.tierLevel) ??
    (tier === "T4" ? 4 : tier === "T3" ? 3 : tier === "T2" ? 2 : tier === "T1" ? 1 : 0);

  const rawAnti = typeof obj.antiDowngradeStatus === "string" ? obj.antiDowngradeStatus.trim().toLowerCase() : "";
  const antiDowngradeStatus: MarketRowTrustLayer["antiDowngradeStatus"] =
    rawAnti === "pass" || rawAnti === "suspect" || rawAnti === "fail" ? rawAnti : null;

  const rawBilling = typeof obj.billingStatus === "string" ? obj.billingStatus.trim().toLowerCase() : "";
  const billingStatus: MarketRowTrustLayer["billingStatus"] =
    rawBilling === "pass" || rawBilling === "fail" ? rawBilling : null;

  const defaultTierLabel =
    tierLevel >= 3
      ? "付费深测"
      : tierLevel === 2
        ? "零成本实压"
        : tierLevel === 1
          ? "后台核验"
          : "公开情报";

  const rawVerdict = typeof obj.deliveryVerdict === "string" ? obj.deliveryVerdict.trim() : "";
  const deliveryVerdict: MarketRowTrustLayer["deliveryVerdict"] =
    rawVerdict === "enterprise_ready" ||
    rawVerdict === "partial_verified" ||
    rawVerdict === "veto_rejected" ||
    rawVerdict === "untested"
      ? rawVerdict
      : undefined;

  return {
    tier,
    tierLevel,
    tierLabel: asNonEmptyString(obj.tierLabel) ?? defaultTierLabel,
    antiDowngradeStatus,
    antiDowngradeReason: asNonEmptyString(obj.antiDowngradeReason),
    maxConcurrencyPassed: asFiniteNumber(obj.maxConcurrencyPassed),
    measuredAggTps: asFiniteNumber(obj.measuredAggTps),
    measuredTpm: asFiniteNumber(obj.measuredTpm),
    rateLimit429At: asFiniteNumber(obj.rateLimit429At),
    billingRatio: asFiniteNumber(obj.billingRatio),
    billingStatus,
    context32kOk: asNullableBool(obj.context32kOk),
    cacheHitVerified: asNullableBool(obj.cacheHitVerified),
    vetoReasons: asStringList(obj.vetoReasons),
    headline: asNonEmptyString(obj.headline),
    blindspots: asStringList(obj.blindspots),
    trafficTier: asNonEmptyString(obj.trafficTier),
    trafficLabel: asNonEmptyString(obj.trafficLabel),
    deliveryScore: asFiniteNumber(obj.deliveryScore) ?? undefined,
    deliveryMaxScore: asFiniteNumber(obj.deliveryMaxScore) ?? undefined,
    deliveryVerdict,
    passedGates: asStringList(obj.passedGates),
    failedGates: asStringList(obj.failedGates),
    clusterSize: asFiniteNumber(obj.clusterSize) ?? undefined,
    testedModel: asNonEmptyString(obj.testedModel),
    iqPassed: asFiniteNumber(obj.iqPassed),
    iqTotal: asFiniteNumber(obj.iqTotal),
    p50Ms: asFiniteNumber(obj.p50Ms),
    ttftP50Ms: asFiniteNumber(obj.ttftP50Ms),
    peakRate: asFiniteNumber(obj.peakRate),
    peakMedianMs: asFiniteNumber(obj.peakMedianMs),
    sr24h: asFiniteNumber(obj.sr24h),
    priceHikes90d: asFiniteNumber(obj.priceHikes90d),
    hasContact: typeof obj.hasContact === "boolean" ? obj.hasContact : undefined,
    contactTypes: asStringList(obj.contactTypes),
  };
}

export function isRowTrapGroup(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  return (row as { isTrapGroup?: unknown }).isTrapGroup === true;
}

let trustSessionPingInflight: Promise<void> | null = null;

async function ensureTrustEdgeSession(): Promise<void> {
  if (!trustSessionPingInflight) {
    trustSessionPingInflight = fetch(`${API_BASE}/session/ping`, {
      method: "GET",
      credentials: "same-origin",
      headers: { "X-RP-Client": "web-v2" },
    })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        trustSessionPingInflight = null;
      });
  }
  return trustSessionPingInflight;
}

async function fetchTrustJson<T>(url: string, retried = false): Promise<T> {
  const headers = new Headers();
  headers.set("X-RP-Client", "web-v2");
  const snapshotToken = appStore.getSnapshot().authToken;
  const authToken =
    snapshotToken ||
    (typeof localStorage !== "undefined" ? localStorage.getItem("rc_v2_auth_token") : null);
  if (authToken) {
    headers.set("X-RP-Auth", authToken);
    headers.set("Authorization", `Bearer ${authToken}`);
  }
  const wantsUnfiltered =
    typeof sessionStorage !== "undefined" && sessionStorage.getItem("rc_v2_unfiltered") === "1";
  if (wantsUnfiltered && authToken) {
    headers.set("X-RP-Unfiltered", "1");
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      credentials: "same-origin",
      headers,
    });
  } catch (networkErr) {
    if (!retried) {
      await new Promise((r) => setTimeout(r, 300));
      return fetchTrustJson<T>(url, true);
    }
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || "");
    const friendly = /failed to fetch|load failed|networkerror|network request failed/i.test(rawMsg)
      ? "网络连接暂时中断（可能是代理通道重置或切换），请点击重试"
      : rawMsg || "网络请求失败，请稍后重试";
    throw new ApiError(friendly, 0, "network_error");
  }

  const data = (await res.json().catch(() => null)) as
    | (T & { ok?: boolean; error?: string; message?: string })
    | null;
  if (
    !retried &&
    res.status === 403 &&
    data &&
    (data.error === "session_required" || data.error === "session_expired")
  ) {
    await ensureTrustEdgeSession();
    return fetchTrustJson<T>(url, true);
  }
  if (!res.ok || !data) {
    const code = (data && "error" in data && String(data.error)) || `http_${res.status}`;
    const msg =
      (data && "message" in data && data.message && String(data.message)) ||
      (data && "error" in data && String(data.error)) ||
      `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, code);
  }
  return data;
}

export function fetchMarketWithTrust(
  p: MarketQueryParams,
  trust: MarketTrustFilters,
): Promise<MarketResponseWithTrust> {
  if (!trust.onlyAntiDowngrade && !trust.onlyLiveProbed && !trust.hideTrapGroups) {
    return fetchMarket(p) as Promise<MarketResponseWithTrust>;
  }

  const qs = new URLSearchParams();
  qs.set("model", p.model);
  qs.set("sort", p.sort);
  if (p.dir) qs.set("dir", p.dir);
  if (p.scene) qs.set("scene", p.scene);
  if (p.tier && p.tier !== "all") qs.set("tier", p.tier);
  if (p.minUptime != null && p.minUptime > 0) qs.set("minUptime", String(p.minUptime));
  if (p.requiresInvoice) qs.set("requiresInvoice", "1");
  if (p.onlyPartner) qs.set("onlyPartner", "1");
  if (p.budget) qs.set("budget", p.budget);
  if (p.lane && p.lane !== "standard") qs.set("lane", p.lane);
  if (p.kind && p.kind !== "token") qs.set("kind", p.kind);
  if (p.minPrice) qs.set("minPrice", p.minPrice);
  if (p.maxPrice) qs.set("maxPrice", p.maxPrice);
  if (p.maxInput) qs.set("maxInput", p.maxInput);
  if (p.maxOutput) qs.set("maxOutput", p.maxOutput);
  if (p.maxCache) qs.set("maxCache", p.maxCache);
  if (p.maxTopup) qs.set("maxTopup", p.maxTopup);
  if (p.onlyVerified) qs.set("onlyVerified", "1");
  if (p.onlyFree) qs.set("onlyFree", "1");
  if (p.onlyBonus) qs.set("onlyBonus", "1");
  if (p.onlyStable99) qs.set("onlyStable99", "1");
  if (p.onlyWeb) qs.set("onlyWeb", "1");
  if (p.onlyClean) qs.set("onlyClean", "1");
  if (p.onlyCache) qs.set("onlyCache", "1");
  if (p.onlyClaudeCode) qs.set("onlyClaudeCode", "1");
  if (p.onlyVerifiedRate) qs.set("onlyVerifiedRate", "1");
  if (p.onlyHasSupport) qs.set("onlyHasSupport", "1");
  if (p.onlyLowTrial) qs.set("onlyLowTrial", "1");
  if (p.onlyModelVerified) qs.set("onlyModelVerified", "1");
  if (p.onlyCapVerified) qs.set("onlyCapVerified", "1");
  if (p.channel && p.channel.length > 0) qs.set("channel", p.channel.join(","));
  if (p.excludeChannel && p.excludeChannel.length > 0) qs.set("excludeChannel", p.excludeChannel.join(","));
  if (p.onlyCheckin) qs.set("onlyCheckin", "1");
  if (p.onlyOauth) qs.set("onlyOauth", "1");
  if (p.dedup === false) qs.set("dedup", "0");
  if (p.q) qs.set("q", p.q);
  qs.set("page", String(p.page || 1));
  qs.set("pageSize", String(p.pageSize || 20));

  if (trust.onlyAntiDowngrade) qs.set("onlyAntiDowngrade", "1");
  if (trust.onlyLiveProbed) qs.set("onlyLiveProbed", "1");
  if (trust.hideTrapGroups) qs.set("hideTrapGroups", "1");

  return fetchTrustJson<MarketResponseWithTrust>(`${API_BASE}/market?${qs.toString()}`);
}

const MODEL_SWAP_RE = /偷换|不一致|mismatch/i;

export function formatRowTrustBadge(trust: MarketRowTrustLayer | null): RowTrustBadge | null {
  if (!trust) return null;

  // Priority 1: Caught red flags
  const swapReason = trust.vetoReasons.find((r) => MODEL_SWAP_RE.test(r));
  if (swapReason) {
    return {
      tone: "danger",
      label: "模型偷换",
      title: `实测发现模型异常：${swapReason}`,
    };
  }
  if (trust.antiDowngradeStatus === "fail") {
    return {
      tone: "danger",
      label: "实测降智",
      title: trust.antiDowngradeReason
        ? `防降智实测未通过：${trust.antiDowngradeReason}`
        : trust.headline || "真调用防降智测试未通过，疑似降智或低配替代",
    };
  }
  if (trust.billingStatus === "fail" && trust.billingRatio != null && trust.billingRatio >= 1.5) {
    const ratioStr = trust.billingRatio.toFixed(1);
    return {
      tone: "danger",
      label: `虚扣 ${ratioStr}×`,
      title: `实测扣费约为公开标价的 ${ratioStr} 倍，存在明显虚扣风险`,
    };
  }

  // Priority 2: Anti-downgrade passed
  if (trust.antiDowngradeStatus === "pass") {
    const conc =
      trust.maxConcurrencyPassed != null && trust.maxConcurrencyPassed >= 8
        ? Math.round(trust.maxConcurrencyPassed)
        : null;
    const detailBits = [
      "真调用防降智测试通过",
      trust.maxConcurrencyPassed != null && trust.maxConcurrencyPassed > 0
        ? `实测通过 ${Math.round(trust.maxConcurrencyPassed)} 并发`
        : "",
      trust.measuredAggTps != null && trust.measuredAggTps > 0
        ? `聚合速度 ${Math.round(trust.measuredAggTps)} TPS`
        : "",
      trust.billingStatus === "pass" && trust.billingRatio != null
        ? `扣费实测 ${trust.billingRatio.toFixed(2)}× 准确`
        : "",
    ].filter(Boolean);
    return {
      tone: "pass",
      label: conc ? `防降智过·${conc}并发` : "防降智过",
      title: trust.headline || detailBits.join(" · "),
    };
  }

  // Priority 3: Live probed without full pass/fail
  if (trust.tierLevel >= 3) {
    return {
      tone: "info",
      label: "付费深测",
      title: trust.headline || "已完成付费真调深度测试，点击展开查看详细实测指标",
    };
  }
  if (trust.tierLevel === 2 && trust.maxConcurrencyPassed != null && trust.maxConcurrencyPassed >= 3) {
    const conc = Math.round(trust.maxConcurrencyPassed);
    return {
      tone: "info",
      label: `实压${conc}并发`,
      title: trust.headline || `零成本并发实压通过 ${conc} 路，点击展开查看完整指标`,
    };
  }

  return null;
}

function isOpaqueSiteId(id: string): boolean {
  const s = id.trim().toLowerCase();
  return !s || s.startsWith("rp_") || isMaskedDomain(s);
}

export function findVaultEntry(
  vault: VaultEntry[],
  siteTokenMap: Record<string, string>,
  domain?: string | null,
  siteToken?: string | null,
): VaultEntry | null {
  if (!vault || vault.length === 0) return null;
  const targets = new Set<string>();

  if (domain) {
    const raw = domain.trim();
    const d = raw.toLowerCase();
    if (d && !isOpaqueSiteId(d)) targets.add(d);
    const mapped = siteTokenMap[d] || siteTokenMap[raw];
    if (mapped) targets.add(mapped.trim().toLowerCase());
  }
  if (siteToken) {
    const rawTok = siteToken.trim();
    const tok = rawTok.toLowerCase();
    const mapped = siteTokenMap[tok] || siteTokenMap[rawTok];
    if (mapped) targets.add(mapped.trim().toLowerCase());
  }
  if (targets.size === 0) return null;
  return vault.find((v) => v.domain && targets.has(v.domain.trim().toLowerCase())) ?? null;
}

export function getVaultRowBadge(
  vault: VaultEntry[],
  siteTokenMap: Record<string, string>,
  domain: string,
  siteToken?: string | null,
): VaultRowBadge | null {
  const entry = findVaultEntry(vault, siteTokenMap, domain, siteToken);
  if (!entry) return null;

  const extraTags = Array.isArray((entry as { tags?: unknown }).tags)
    ? ((entry as { tags?: unknown[] }).tags ?? []).filter((t): t is string => typeof t === "string")
    : [];
  const tagText = [entry.tag || "", ...extraTags].join(" ").trim();

  if (entry.status === "paused" || tagText.includes("淘汰")) {
    return {
      status: "eliminated",
      label: "已淘汰",
      cls: "bg-slate-100 text-slate-500 ring-1 ring-slate-200/90 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
      entry,
    };
  }

  if (
    (entry.status === "using" && tagText.includes("试充") && !tagText.includes("主力")) ||
    (tagText.includes("试充") && !tagText.includes("主力"))
  ) {
    return {
      status: "trial",
      label: "已试充",
      cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/90 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/75",
      entry,
    };
  }

  if (entry.status === "using" || tagText.includes("主力")) {
    return {
      status: "main",
      label: "主力",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/85 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75",
      entry,
    };
  }

  const hasKeys = Boolean(entry.apiKey?.trim()) || Boolean(entry.keys?.some((k) => k.apiKey?.trim()));
  if (entry.status === "registered" || entry.status === "testing" || hasKeys || tagText.includes("备选")) {
    return {
      status: "saved",
      label: "备选",
      cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75",
      entry,
    };
  }

  return {
    status: "saved",
    label: "备选",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75",
    entry,
  };
}
