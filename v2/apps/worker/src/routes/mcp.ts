import { Hono } from "hono";
import { z } from "zod";
import { classifyPriceZone } from "@relay/shared";
import type { Env } from "../env.js";
import { isPrivateHost } from "../env.js";
import {
  buildStationDossier,
  loadEvidenceStations,
  lookupEvidenceStation,
  type EvidenceStationsLoaded,
} from "../lib/curation.js";
import { loadPartnerRegistry, lookupPartnerInMap, type PartnerEntry } from "../lib/partners.js";
import {
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  loadPriceShieldPolicy,
  normalizeDomainToken,
} from "../lib/price-shield.js";
import {
  checkApiRateLimit,
  checkSiteEnumerationLimit,
  encodeSiteToken,
  hashClientIp,
  maskDomain,
} from "../lib/shield.js";
import {
  loadCoreSnapshot,
  loadStationsSnapshot,
  type CoreSnapshot,
  type SnapStation,
  type StationsSnapshot,
} from "../lib/snapshot.js";

/**
 * Hardened, read-only public Remote MCP endpoint (Streamable HTTP / JSON-RPC 2.0).
 *
 * Security & Neutrality Architecture (4 anti-theft locks):
 * 1. Showcase Pool isolation: recommendation & cost tools ONLY read an in-memory
 *    curated showcase pool (<= 12 free + <= 12 paid stations), never exposing
 *    full-corpus pagination, offsets, exclusions, or raw model quote shards.
 * 2. Strict third-party domain masking: except the clearly-labeled official
 *    welfare fallback (`free.agentied.top`), ALL third-party stations return
 *    masked domains + encrypted `rp_` site links back to `agentied.work`.
 * 3. Anti-dictionary-probing on `check_station_health`: coarse red/yellow/green
 *    summary only (no raw heartbeat/quote/notice dumps), per-client unique-query
 *    enumeration cap + global cold-lookup circuit breaker that degrades cleanly
 *    to a web search link.
 * 4. KV kill-switch (`mcp:policy:v1`) + zero D1 reads + zero API key acceptance
 *    + strict neutrality (zero affiliate attribution or paid ranking bias).
 */

export const MCP_POLICY_KV_KEY = "mcp:policy:v1";
export const FREE_SHOWCASE_MAX = 12;
export const PAID_SHOWCASE_MAX = 12;

const OFFICIAL_FREE_DOMAIN = "free.agentied.top";
const OFFICIAL_FREE_NAME = "Agentied 官方公益黑卡";
const MAX_BODY_BYTES = 8192;
const MAX_BATCH_ITEMS = 5;
const POLICY_CACHE_TTL_MS = 20_000;
const SHOWCASE_CACHE_TTL_MS = 15 * 60 * 1000;
const GLOBAL_COLD_LOOKUP_WINDOW_MS = 60_000;
const MAX_GLOBAL_COLD_LOOKUPS_PER_MIN = 40;
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-03-26"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

const SECRET_KEY_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/;
const NOTICE_REDEEM_RE = /(?:兑换码|cdk|加群|qq群|tg群|telegram|福利群|领码|兑换|邀请码|口令)/i;
const DOMAIN_LIKE_TOKEN_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\b/gi;
const SESSION_ID_RE = /^rpmcp_[a-z0-9]{12,24}\.[a-f0-9]{16}$/;

export interface McpPolicy {
  enabled: boolean;
  mode: "normal" | "showcase_only";
  maxCheckQueriesPer10Min: number;
}

const DEFAULT_MCP_POLICY: McpPolicy = {
  enabled: true,
  mode: "normal",
  maxCheckQueriesPer10Min: 5,
};

interface FreeShowcaseItem {
  station: SnapStation;
  registrationEnabled: boolean | null;
  checkinEnabled: boolean;
  oauthProviders: string[];
  emailVerify: boolean | null;
  turnstile: boolean | null;
  minTopupCny: number | null;
  hasRedeemHint: boolean;
  declaredBonusLabel: string | null;
  lazyScore: number;
}

interface PaidShowcaseItem {
  station: SnapStation;
  supportsInvoice: boolean;
  supportsContract: boolean;
  supportsSla: boolean;
}

interface ShowcaseCacheEntry {
  builtAt: number;
  dataVersion: string;
  freePool: FreeShowcaseItem[];
  paidPool: PaidShowcaseItem[];
  showcaseDomainSet: Set<string>;
}

let cachedPolicy: { value: McpPolicy; fetchedAt: number; kvRef?: KVNamespace } | null = null;
let cachedShowcase: ShowcaseCacheEntry | null = null;
let globalColdLookupWindow = { startMs: 0, count: 0 };

export function resetMcpCachesForTests(): void {
  cachedPolicy = null;
  cachedShowcase = null;
  globalColdLookupWindow = { startMs: 0, count: 0 };
}

function normalizeOrigin(env: Env, reqUrl?: string): string {
  const fromEnv = (env.SITE_ORIGIN || "").trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  if (reqUrl) {
    try {
      return new URL(reqUrl).origin.replace(/\/+$/, "");
    } catch {
      // fall through
    }
  }
  return "https://agentied.work";
}

function sanitizeStationDisplayName(station: SnapStation): string {
  const rawName = (station.name || "").trim();
  const domLower = station.domainLower;
  const masked = maskDomain(station.domain);
  if (!rawName) return masked;
  const lower = rawName.toLowerCase();
  if (lower === domLower || lower.includes(domLower)) {
    return masked;
  }
  // Catch names like "Factory.pub" when station domain is "ai.factory.pub" (or any suffix/domain-like token)
  const domParts = domLower.split(".").filter(Boolean);
  const registrable = domParts.length >= 2 ? domParts.slice(-2).join(".") : domLower;
  const registrableRoot = domParts.length >= 2 ? (domParts[domParts.length - 2] || "") : domLower;
  if (lower === registrable || lower.includes(registrable)) {
    return masked;
  }
  // Mask any domain-like host embedded in station name (e.g. "foo.pub" / "bar.top")
  const scrubbed = rawName.replace(DOMAIN_LIKE_TOKEN_RE, (match) => {
    const mLow = match.toLowerCase();
    // Preserve benign version numbers like "v2.0" or "3.5"
    if (/^\d+(?:\.\d+)+$/.test(mLow)) return match;
    if (mLow === registrable || domLower.endsWith(`.${mLow}`) || (registrableRoot.length >= 3 && mLow.includes(registrableRoot))) {
      return masked;
    }
    return maskDomain(mLow);
  }).trim();
  if (!scrubbed) return masked;
  return scrubbed.slice(0, 40);
}

function formatStationTitle(displayName: string, domainMasked: string): string {
  return displayName === domainMasked ? domainMasked : `${displayName}（${domainMasked}）`;
}

async function signSessionToken(rawId: string, env: Env): Promise<string> {
  const secret = (env.SHIELD_SECRET || env.REVIEW_SALT || env.INGEST_SECRET || "rp-mcp-default-sig").trim();
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`mcp_sid:${rawId}`));
  const hex = Array.from(new Uint8Array(sigBuf))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${rawId}.${hex}`;
}

async function verifySessionToken(headerVal: string, env: Env): Promise<string | null> {
  const clean = headerVal.trim();
  if (!SESSION_ID_RE.test(clean)) return null;
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return null;
  const rawId = clean.slice(0, dot);
  const expected = await signSessionToken(rawId, env);
  return clean === expected ? clean : null;
}

function extractDeclaredBonusLabel(noticeExcerpt: string | null | undefined): string | null {
  const text = (noticeExcerpt || "").trim();
  if (!text) return null;
  const cny = text.match(/(?:注册送|新人送|体验金|福利金)[^\d¥￥$]{0,6}[¥￥]\s*(\d+(?:\.\d{1,2})?)/i);
  if (cny?.[1] && Number(cny[1]) > 0) return `站方公告称送 ¥${Number(cny[1])}（未实测到账）`;
  const yuan = text.match(/(?:注册送|新人送|体验金|福利金)[^\d$]{0,6}(\d+(?:\.\d{1,2})?)\s*元/i);
  if (yuan?.[1] && Number(yuan[1]) > 0) return `站方公告称送 ¥${Number(yuan[1])}（未实测到账）`;
  const usd = text.match(/(?:注册送|新人送|体验金|福利金)[^\d¥￥$]{0,6}\$\s*(\d+(?:\.\d{1,2})?)/i);
  if (usd?.[1] && Number(usd[1]) > 0) return `站方公告称送 $${Number(usd[1])}（未实测到账）`;
  return null;
}

function formatOauthLabel(raw: string): string {
  const s = raw.trim();
  if (/^linux\.?do$/i.test(s)) return "Linux.do";
  if (/^github$/i.test(s)) return "GitHub";
  if (/^telegram$/i.test(s)) return "TG";
  return s;
}

async function loadMcpPolicy(env: Env): Promise<McpPolicy> {
  const now = Date.now();
  if (cachedPolicy && cachedPolicy.kvRef === env.AUTH_KV && now - cachedPolicy.fetchedAt < POLICY_CACHE_TTL_MS) {
    return cachedPolicy.value;
  }
  let policy: McpPolicy = { ...DEFAULT_MCP_POLICY };
  if (env.AUTH_KV) {
    try {
      const raw = await env.AUTH_KV.get<Record<string, unknown>>(MCP_POLICY_KV_KEY, "json");
      if (raw && typeof raw === "object") {
        const mode = raw.mode === "showcase_only" ? "showcase_only" : "normal";
        const capRaw = Number(raw.maxCheckQueriesPer10Min);
        const cap = Number.isFinite(capRaw) ? Math.max(1, Math.min(20, Math.floor(capRaw))) : DEFAULT_MCP_POLICY.maxCheckQueriesPer10Min;
        policy = {
          enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
          mode,
          maxCheckQueriesPer10Min: cap,
        };
      }
    } catch {
      // Fail-safe on KV error: preserve last known restrictive policy; on cold start fall back to showcase_only
      if (cachedPolicy && cachedPolicy.kvRef === env.AUTH_KV) {
        cachedPolicy = { value: cachedPolicy.value, fetchedAt: now, kvRef: env.AUTH_KV };
        return cachedPolicy.value;
      }
      policy = { ...DEFAULT_MCP_POLICY, mode: "showcase_only" };
    }
  }
  cachedPolicy = { value: policy, fetchedAt: now, kvRef: env.AUTH_KV };
  return policy;
}

function consumeGlobalColdLookupBudget(nowMs = Date.now()): boolean {
  if (nowMs - globalColdLookupWindow.startMs >= GLOBAL_COLD_LOOKUP_WINDOW_MS) {
    globalColdLookupWindow = { startMs: nowMs, count: 1 };
    return true;
  }
  if (globalColdLookupWindow.count >= MAX_GLOBAL_COLD_LOOKUPS_PER_MIN) {
    return false;
  }
  globalColdLookupWindow.count += 1;
  return true;
}

function computeLazyFreeScore(st: SnapStation, dossier: ReturnType<typeof buildStationDossier>): number {
  let score = st.score || 0;
  if (st.uptime30d != null) score += Math.min(20, st.uptime30d * 0.2);
  if (st.medianMs != null && st.medianMs > 0) {
    if (st.medianMs <= 600) score += 12;
    else if (st.medianMs <= 1200) score += 6;
    else if (st.medianMs > 3000) score -= 12;
  }
  if (st.verifLevel === "L2+" || st.verifLevel === "L4+") score += 10;
  if (st.hasAnthropic) score += 4;
  if (dossier) {
    if (dossier.registrationEnabled === true) score += 14;
    if (dossier.oauthProviders.length > 0) score += 12;
    if (dossier.checkinEnabled) score += 10;
    if (dossier.emailVerify === false) score += 8;
    if (dossier.turnstile === true) score -= 6;
    if (dossier.minTopupCny === 0) score += 6;
  }
  return score;
}

function hasExplicitModelSignal(st: SnapStation, model: "deepseek" | "claude" | "gpt" | "gemini"): boolean {
  if (model === "deepseek") return st.dsMon != null || st.dsIn != null;
  if (model === "claude") return st.claudeMon != null || st.claudeIn != null || st.hasAnthropic;
  if (model === "gpt") return st.gptMon != null || st.gptIn != null;
  // Core station snapshot does not index a dedicated Gemini quote column; never fabricate Gemini match evidence
  return false;
}

async function getOrBuildShowcase(
  env: Env,
  core: CoreSnapshot | null,
  stationsSnap: StationsSnapshot,
  evidence: EvidenceStationsLoaded,
): Promise<ShowcaseCacheEntry> {
  const now = Date.now();
  const dataVersion = core?.dataVersion || "v1";
  if (
    cachedShowcase &&
    cachedShowcase.dataVersion === dataVersion &&
    now - cachedShowcase.builtAt < SHOWCASE_CACHE_TTL_MS
  ) {
    return cachedShowcase;
  }

  const [shieldPolicy, partnerMap] = await Promise.all([
    loadPriceShieldPolicy(env),
    loadPartnerRegistry(env),
  ]);
  const globalShield = await getGlobalShieldedDomains(env, shieldPolicy);

  // 1. Build Free Showcase Pool (strict cap <= FREE_SHOWCASE_MAX, zero flagged/closed/shielded)
  const freeCandidates: FreeShowcaseItem[] = [];
  for (const st of stationsSnap.list) {
    if (!st.hasFree) continue;
    if (st.status !== "active" || st.isFlagged) continue;
    if (st.domainLower === OFFICIAL_FREE_DOMAIN) continue;
    if (isDomainInShieldSet(st.domainLower, shieldPolicy, globalShield)) continue;
    if (st.uptime30d != null && st.uptime30d < 70) continue;

    const ev = lookupEvidenceStation(evidence, st.domain);
    const dossier = buildStationDossier(ev);
    if (dossier?.registrationEnabled === false) continue;

    const oauthProviders = (dossier?.oauthProviders ?? [])
      .filter((p) => Boolean(p && p.trim()))
      .map(formatOauthLabel);

    freeCandidates.push({
      station: st,
      registrationEnabled: dossier?.registrationEnabled ?? null,
      checkinEnabled: Boolean(dossier?.checkinEnabled),
      oauthProviders,
      emailVerify: dossier?.emailVerify ?? null,
      turnstile: dossier?.turnstile ?? null,
      minTopupCny: dossier?.minTopupCny ?? null,
      hasRedeemHint: Boolean(dossier?.noticeExcerpt && NOTICE_REDEEM_RE.test(dossier.noticeExcerpt)),
      declaredBonusLabel: extractDeclaredBonusLabel(dossier?.noticeExcerpt),
      lazyScore: computeLazyFreeScore(st, dossier),
    });
  }

  freeCandidates.sort((a, b) => b.lazyScore - a.lazyScore || (a.station.medianMs ?? 99999) - (b.station.medianMs ?? 99999));

  // Ensure diverse protocol/model coverage within the hard cap of FREE_SHOWCASE_MAX (deduped by brand)
  const freePool: FreeShowcaseItem[] = [];
  const pickedFree = new Set<string>();
  const pickedFreeBrands = new Set<string>();
  const addFree = (item: FreeShowcaseItem) => {
    if (freePool.length >= FREE_SHOWCASE_MAX) return;
    if (pickedFree.has(item.station.domainLower)) return;
    const brandNorm = (item.station.brandKey || item.station.nameLower || item.station.domainLower).trim().toLowerCase();
    if (brandNorm && pickedFreeBrands.has(brandNorm)) return;
    pickedFree.add(item.station.domainLower);
    if (brandNorm) pickedFreeBrands.add(brandNorm);
    freePool.push(item);
  };
  for (const item of freeCandidates) {
    if (item.station.hasAnthropic && freePool.length < 4) addFree(item);
  }
  for (const item of freeCandidates) {
    addFree(item);
    if (freePool.length >= FREE_SHOWCASE_MAX) break;
  }

  // Flagship medians for filtering out extreme-low-risk bait/dirty quotes in paid showcase
  const getFamilyMedian = (family: "deepseek" | "claude" | "gpt"): number | null => {
    const fam = core?.flagships?.find((f) => f.family === family);
    return fam?.medianMonthlyCny && fam.medianMonthlyCny > 0 ? fam.medianMonthlyCny : null;
  };
  const dsMedian = getFamilyMedian("deepseek");
  const claudeMedian = getFamilyMedian("claude");
  const gptMedian = getFamilyMedian("gpt");

  const isHealthyPaidMonthly = (val: number | null, median: number | null): boolean => {
    if (val == null || !Number.isFinite(val) || val < 1) return false;
    if (median != null && classifyPriceZone(val, median) === "extreme-low-risk") return false;
    return true;
  };

  // 2. Build Paid Showcase Pool (strict cap <= PAID_SHOWCASE_MAX, neutral, zero partner bias, excludes extreme-low-risk bait)
  const paidCandidates: PaidShowcaseItem[] = [];
  for (const st of stationsSnap.list) {
    if (st.status !== "active" || st.isFlagged) continue;
    if (isDomainInShieldSet(st.domainLower, shieldPolicy, globalShield)) continue;
    if (st.uptime30d != null && st.uptime30d < 85) continue;
    if (st.offPct != null && st.offPct > 0 && st.offPct < 5) continue;

    const hasHealthyQuote =
      isHealthyPaidMonthly(st.dsMon, dsMedian) ||
      isHealthyPaidMonthly(st.claudeMon, claudeMedian) ||
      isHealthyPaidMonthly(st.gptMon, gptMedian);
    if (!hasHealthyQuote) continue;

    const partner: PartnerEntry | null = lookupPartnerInMap(partnerMap, st.domainLower);
    paidCandidates.push({
      station: st,
      supportsInvoice: Boolean(partner?.supportsInvoice),
      supportsContract: Boolean(partner?.supportsContract),
      supportsSla: Boolean(partner?.supportsSla),
    });
  }

  const paidPool: PaidShowcaseItem[] = [];
  const pickedPaid = new Set<string>();
  const addPaid = (item: PaidShowcaseItem) => {
    if (paidPool.length >= PAID_SHOWCASE_MAX) return;
    if (pickedPaid.has(item.station.domainLower)) return;
    pickedPaid.add(item.station.domainLower);
    paidPool.push(item);
  };

  // Pick brand-deduped top 3 per flagship family independently so a brand's DS site never starves its GPT/Claude site
  const pickFamilyLeaders = (
    list: PaidShowcaseItem[],
    limit: number,
  ): PaidShowcaseItem[] => {
    const out: PaidShowcaseItem[] = [];
    const seenFamilyBrands = new Set<string>();
    for (const item of list) {
      const bKey = (item.station.brandKey || item.station.nameLower || item.station.domainLower).trim().toLowerCase();
      if (seenFamilyBrands.has(bKey)) continue;
      seenFamilyBrands.add(bKey);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };

  const byDs = [...paidCandidates]
    .filter((x) => isHealthyPaidMonthly(x.station.dsMon, dsMedian))
    .sort((a, b) => (a.station.dsMon ?? Infinity) - (b.station.dsMon ?? Infinity));
  const byClaude = [...paidCandidates]
    .filter((x) => isHealthyPaidMonthly(x.station.claudeMon, claudeMedian))
    .sort((a, b) => (a.station.claudeMon ?? Infinity) - (b.station.claudeMon ?? Infinity));
  const byGpt = [...paidCandidates]
    .filter((x) => isHealthyPaidMonthly(x.station.gptMon, gptMedian))
    .sort((a, b) => (a.station.gptMon ?? Infinity) - (b.station.gptMon ?? Infinity));

  for (const list of [byDs, byClaude, byGpt]) {
    for (const item of pickFamilyLeaders(list, 3)) addPaid(item);
  }
  for (const item of pickFamilyLeaders(
    paidCandidates.filter((x) => x.supportsInvoice).sort((a, b) => (b.station.score || 0) - (a.station.score || 0)),
    3,
  )) {
    addPaid(item);
    if (paidPool.length >= PAID_SHOWCASE_MAX) break;
  }
  for (const item of pickFamilyLeaders(byDs, PAID_SHOWCASE_MAX)) {
    addPaid(item);
    if (paidPool.length >= PAID_SHOWCASE_MAX) break;
  }

  const showcaseDomainSet = new Set<string>([
    ...freePool.map((x) => x.station.domainLower),
    ...paidPool.map((x) => x.station.domainLower),
  ]);

  cachedShowcase = {
    builtAt: now,
    dataVersion,
    freePool,
    paidPool,
    showcaseDomainSet,
  };
  return cachedShowcase;
}

const RecommendLazyFreePackArgs = z.object({
  client: z.enum(["claude_code", "cursor", "cherry_studio", "other"]).default("other"),
  model: z.enum(["deepseek", "claude", "gpt", "gemini"]).default("deepseek"),
  prefer_checkin: z.boolean().default(false),
});

const CheckStationHealthArgs = z.object({
  query: z.string().trim().min(1).max(80),
});

const EstimateLazyApiCostArgs = z.object({
  model: z.enum(["deepseek", "claude", "gpt"]).default("deepseek"),
  usage_tier: z.enum(["light_chat", "coding_daily", "heavy_agent"]).default("coding_daily"),
  need_invoice: z.boolean().default(false),
});

const CLIENT_LABELS: Record<z.infer<typeof RecommendLazyFreePackArgs>["client"], string> = {
  claude_code: "Claude Code",
  cursor: "Cursor",
  cherry_studio: "Cherry Studio",
  other: "通用 OpenAI 兼容客户端",
};

const MODEL_LABELS: Record<"deepseek" | "claude" | "gpt" | "gemini", string> = {
  deepseek: "DeepSeek",
  claude: "Claude",
  gpt: "GPT",
  gemini: "Gemini",
};

const USAGE_TIER_CONFIG = {
  light_chat: {
    label: "日常轻度对话",
    assumption: "约 300 万输入 + 100 万输出 / 月，为主站基准负载的 0.25×",
    scale: 0.25,
  },
  coding_daily: {
    label: "每天写代码 2 小时",
    assumption: "约 1200 万输入 + 400 万输出 / 月，对齐主站基准月费 1.0×",
    scale: 1.0,
  },
  heavy_agent: {
    label: "重度 Agent / 高频项目",
    assumption: "约 3600 万输入 + 1200 万输出 / 月，为主站基准负载的 3.0×",
    scale: 3.0,
  },
} as const;

const MCP_TOOLS = [
  {
    name: "recommend_lazy_free_pack",
    description:
      "【按软件点菜】根据用户使用的客户端软件（Claude Code / Cursor / Cherry Studio 等）和想白嫖的模型，从实时活体精选池中挑选此刻在线、最省事可注册的前 2 家公益站（第三方域名脱敏，提供回跳比价网解锁与攻略链接），并附官方公益保底与 10 秒配置引导。纯只读，严禁传入 API Key。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        client: {
          type: "string",
          enum: ["claude_code", "cursor", "cherry_studio", "other"],
          description: "用户当前使用的客户端软件：claude_code / cursor / cherry_studio / other",
        },
        model: {
          type: "string",
          enum: ["deepseek", "claude", "gpt", "gemini"],
          description: "想免费体验的模型系列：deepseek / claude / gpt / gemini",
        },
        prefer_checkin: {
          type: "boolean",
          description: "是否优先推荐支持每日签到的公益站（默认 false）",
        },
      },
    },
  },
  {
    name: "check_station_health",
    description:
      "【1 秒照妖镜】输入用户看到的任意中转站或公益站名称/域名，快速返回红绿灯体检结论（活体在线状态、注册开放状态、是否有风险预警或近期调价异动、资质核验状态），如遇异常或高风险自动补 2 个脱敏活体平替。仅返回摘要与比价网完整实测档案链接，严禁传入 API Key。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "要体检的单个站点名称或域名（例如 example.com），不要包含 API Key 或路径参数",
        },
      },
    },
  },
  {
    name: "estimate_lazy_api_cost",
    description:
      "【断流急救 & 大白话算账】用日常使用档位（轻度对话 / 每天写代码 2 小时 / 重度 Agent）替代复杂 token 计算，从实时中立比价橱窗算出该模型同负载最低月费 Top 3（完全中立不偏袒、第三方域名脱敏、未核验开票统一标「资质待核」），附多站对比与免费防断流池链接。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        model: {
          type: "string",
          enum: ["deepseek", "claude", "gpt"],
          description: "要估算月费的旗舰模型系列：deepseek / claude / gpt",
        },
        usage_tier: {
          type: "string",
          enum: ["light_chat", "coding_daily", "heavy_agent"],
          description: "日常使用档位：light_chat（轻度）/ coding_daily（每天写代码2小时）/ heavy_agent（重度）",
        },
        need_invoice: {
          type: "boolean",
          description: "是否只看已核验支持开票的站点（默认 false）",
        },
      },
    },
  },
] as const;

function buildFrictionHighlights(item: FreeShowcaseItem): string[] {
  const tags: string[] = [];
  if (item.registrationEnabled === true) tags.push("开放注册");
  if (item.oauthProviders.length > 0) tags.push(`快捷登录(${item.oauthProviders.slice(0, 2).join("/")})`);
  if (item.checkinEnabled) tags.push("可日签");
  if (item.emailVerify === false) tags.push("免邮箱验证");
  if (item.declaredBonusLabel) tags.push(item.declaredBonusLabel);
  if (item.hasRedeemHint) tags.push("含领码/公告说明");
  if (item.turnstile === true) tags.push("含人机校验");
  return tags.length > 0 ? tags : ["免费模型分组"];
}

async function runRecommendLazyFreePack(
  env: Env,
  origin: string,
  args: z.infer<typeof RecommendLazyFreePackArgs>,
): Promise<{ text: string; structuredContent: Record<string, unknown> }> {
  const [core, stationsSnap, evidence, shieldPolicy] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
    loadPriceShieldPolicy(env),
  ]);
  const globalShield = await getGlobalShieldedDomains(env, shieldPolicy);

  const officialSetupUrl = `${origin}/setup?baseUrl=${encodeURIComponent(`https://${OFFICIAL_FREE_DOMAIN}`)}&name=${encodeURIComponent(OFFICIAL_FREE_NAME)}&client=${encodeURIComponent(args.client)}`;
  const freeHubUrl = `${origin}/free`;
  const poolUrl = `${origin}/free?tab=invoke`;

  if (!stationsSnap) {
    const fallbackText = [
      `【官方公益保底（独立于自然榜）】${OFFICIAL_FREE_NAME}`,
      `- 直连地址：https://${OFFICIAL_FREE_DOMAIN}`,
      `- 10 秒客户端配置（${CLIENT_LABELS[args.client]}）：${officialSetupUrl}`,
      `- 完整公益活体目录：${freeHubUrl}`,
      `提示：实时快照正在刷新中；公益站适合体验与轻度使用，请勿传入隐私密钥或生产数据。`,
    ].join("\n");
    return {
      text: fallbackText,
      structuredContent: {
        client: args.client,
        model: args.model,
        modelEvidenceMatched: false,
        officialFallback: {
          name: OFFICIAL_FREE_NAME,
          baseUrl: `https://${OFFICIAL_FREE_DOMAIN}`,
          setupUrl: officialSetupUrl,
          label: "官方公益保底（独立于中立自然榜）",
        },
        thirdPartyPicks: [],
        links: { freeHubUrl, poolUrl },
      },
    };
  }

  const showcase = await getOrBuildShowcase(env, core, stationsSnap, evidence);

  // Re-filter against latest shield policy so newly blacklisted domains are excluded immediately (20s KV cache)
  const liveFreePool = showcase.freePool.filter(
    (item) => !isDomainInShieldSet(item.station.domainLower, shieldPolicy, globalShield),
  );

  // Strictly match explicit model + protocol evidence first; never pretend a fallback has target model evidence
  const protocolEligible = liveFreePool.filter(
    (item) => args.client !== "claude_code" || item.station.hasAnthropic,
  );
  const exactMatches = protocolEligible.filter((item) => hasExplicitModelSignal(item.station, args.model));
  const modelEvidenceMatched = exactMatches.length > 0;
  const pool = modelEvidenceMatched ? [...exactMatches] : [...protocolEligible];

  pool.sort((a, b) => {
    if (args.prefer_checkin && a.checkinEnabled !== b.checkinEnabled) {
      return a.checkinEnabled ? -1 : 1;
    }
    return b.lazyScore - a.lazyScore;
  });

  const topTwo = pool.slice(0, 2);
  const picks = await Promise.all(
    topTwo.map(async (item) => {
      const token = await encodeSiteToken(item.station.domain, env);
      const masked = maskDomain(item.station.domain);
      const displayName = sanitizeStationDisplayName(item.station);
      const detailUrl = `${origin}/s/${encodeURIComponent(token)}`;
      const highlights = buildFrictionHighlights(item);
      return {
        stationName: displayName,
        domainMasked: masked,
        modelEvidenceStatus: modelEvidenceMatched ? "matched" : "unverified_in_showcase",
        uptimeTier:
          item.station.uptime30d != null && item.station.uptime30d >= 98
            ? "高稳在线"
            : item.station.uptime30d != null && item.station.uptime30d >= 90
              ? "稳定在线"
              : "近期在线",
        latencyTier:
          item.station.medianMs != null && item.station.medianMs <= 800
            ? "响应较快"
            : item.station.medianMs != null && item.station.medianMs <= 1800
              ? "响应正常"
              : "响应偏慢",
        supportsAnthropic: item.station.hasAnthropic,
        highlights,
        detailUrl,
      };
    }),
  );

  const lines: string[] = [
    modelEvidenceMatched
      ? `已按「${CLIENT_LABELS[args.client]} + ${MODEL_LABELS[args.model]}」从今日活体精选池挑出最省事方案：`
      : `当前精选池暂未单独核验「${MODEL_LABELS[args.model]}」模型证据，以下提供此刻在线的「${CLIENT_LABELS[args.client]}」通用免费站参考（具体模型支持情况请点击档案核对）：`,
    "",
  ];

  const showAnthropicTag = args.client === "claude_code" || args.model === "claude";
  let hasDeclaredBonus = false;
  if (picks.length > 0) {
    picks.forEach((p, idx) => {
      if (p.highlights.some((h) => h.includes("站方公告称"))) hasDeclaredBonus = true;
      lines.push(`${idx + 1}. ${formatStationTitle(p.stationName, p.domainMasked)}`);
      lines.push(
        `   - 状态：${p.uptimeTier} · ${p.latencyTier}${showAnthropicTag && p.supportsAnthropic ? " · 支持 Claude Code 协议" : ""}${!modelEvidenceMatched ? ` · ${MODEL_LABELS[args.model]}支持待核` : ""}`,
      );
      lines.push(`   - 省事亮点：${p.highlights.join(" / ")}`);
      lines.push(`   - 看完整领码攻略 & 解锁直达：${p.detailUrl}`);
    });
    lines.push("");
  } else {
    lines.push(`当前精选池暂无满足 ${CLIENT_LABELS[args.client]} 协议的第三方免费站，可直接先用下方官方公益保底或前往公益目录筛选。`, "");
  }

  lines.push(
    `【官方公益保底 · 独立于中立自然榜】${OFFICIAL_FREE_NAME}`,
    `- 直连地址：https://${OFFICIAL_FREE_DOMAIN}`,
    `- 一键生成 ${CLIENT_LABELS[args.client]} 配置：${officialSetupUrl}`,
    "",
    `防限流小技巧：把领到的多个免费 Key 放进站内「多站防断流池」（${poolUrl}），单站 429 自动切下一个。`,
    hasDeclaredBonus
      ? `安全提醒：公益站适合体验与轻度使用，稳定性不保，请勿传入隐私密钥或生产数据；标“站方公告称”的赠额未实测到账。`
      : `安全提醒：公益站适合体验与轻度使用，稳定性不保，请勿传入隐私密钥或生产数据。`,
  );

  return {
    text: lines.join("\n"),
    structuredContent: {
      client: args.client,
      model: args.model,
      preferCheckin: args.prefer_checkin,
      modelEvidenceMatched,
      snapshotVersion: core?.dataVersion ?? null,
      thirdPartyPicks: picks,
      officialFallback: {
        name: OFFICIAL_FREE_NAME,
        baseUrl: `https://${OFFICIAL_FREE_DOMAIN}`,
        setupUrl: officialSetupUrl,
        label: "官方公益保底（独立于中立自然榜）",
      },
      links: {
        freeHubUrl,
        poolUrl,
      },
      notice: "公益站适合体验与轻度使用，请勿传入隐私密钥或生产数据；第三方域名已脱敏，点击站内链接查看攻略与安全跳转。",
    },
  };
}

function normalizeLookupDomainInput(raw: string): { cleaned: string; hostCandidate: string | null } {
  const cleaned = raw.trim().slice(0, 80);
  if (!cleaned) return { cleaned: "", hostCandidate: null };
  let hostCandidate: string | null = null;
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const u = new URL(withProto);
    if (u.hostname && u.hostname.includes(".") && !isPrivateHost(u.hostname)) {
      hostCandidate = normalizeDomainToken(u.hostname);
    }
  } catch {
    const token = normalizeDomainToken(cleaned);
    if (token && token.includes(".") && !isPrivateHost(token)) {
      hostCandidate = token;
    }
  }
  return { cleaned, hostCandidate };
}

async function runCheckStationHealth(
  env: Env,
  origin: string,
  clientIdentity: string,
  ipHash: string,
  policy: McpPolicy,
  rawArgs: unknown,
): Promise<{ text: string; structuredContent: Record<string, unknown>; degraded: boolean }> {
  const parsed = CheckStationHealthArgs.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      text: `请提供要体检的站点名称或域名（1-80 字符），例如 example.com。你也可以直接在比价网搜索：${origin}/`,
      structuredContent: { verdict: "invalid_input", searchUrl: `${origin}/` },
      degraded: false,
    };
  }

  const rawQuery = parsed.data.query;
  if (SECRET_KEY_RE.test(rawQuery)) {
    return {
      text: "检测到疑似 API Key，已拦截本次查询。请勿在任何对话或工具中输入 API Key，仅输入站点名称或域名即可。",
      structuredContent: { verdict: "rejected_secret", message: "严禁输入 API Key" },
      degraded: false,
    };
  }

  const { cleaned, hostCandidate } = normalizeLookupDomainInput(rawQuery);
  const searchUrl = `${origin}/?q=${encodeURIComponent(hostCandidate || cleaned)}`;
  const enumKey = (hostCandidate || cleaned).toLowerCase();

  // Official welfare shortcut: strictly match EXACT normalized hostname (or exact official name), NEVER substring!
  if (hostCandidate === OFFICIAL_FREE_DOMAIN || cleaned === OFFICIAL_FREE_NAME) {
    const setupUrl = `${origin}/setup?baseUrl=${encodeURIComponent(`https://${OFFICIAL_FREE_DOMAIN}`)}&name=${encodeURIComponent(OFFICIAL_FREE_NAME)}`;
    return {
      text: [
        `🟢 ${OFFICIAL_FREE_NAME}（${OFFICIAL_FREE_DOMAIN}）`,
        `- 身份：官方公益保底通道（独立于中立自然榜）`,
        `- 实时状态：未走单站实时探活，如遇异常请查看站内监测页：${origin}/free`,
        `- 10 秒客户端配置：${setupUrl}`,
        `- 提醒：公益通道适合体验与轻度使用，生产负载建议查看公开比价榜：${origin}/`,
      ].join("\n"),
      structuredContent: {
        verdict: "green",
        stationName: OFFICIAL_FREE_NAME,
        domainMasked: OFFICIAL_FREE_DOMAIN,
        isOfficialFallback: true,
        realtimeProbeChecked: false,
        setupUrl,
      },
      degraded: false,
    };
  }

  const [core, stationsSnap, evidence] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
  ]);

  if (!stationsSnap) {
    return {
      text: `实时快照暂未就绪，请直接打开比价网搜索该站点查看最新实测档案：${searchUrl}`,
      structuredContent: { verdict: "unavailable", searchUrl },
      degraded: true,
    };
  }

  const showcase = await getOrBuildShowcase(env, core, stationsSnap, evidence);

  // Lock #3: Per-session AND per-IP unique-domain enumeration cap (blocks rotating/forged Mcp-Session-Id bypass!)
  const sessionEnumRes = checkSiteEnumerationLimit(
    `mcp_check:${clientIdentity}`,
    enumKey,
    policy.maxCheckQueriesPer10Min,
  );
  const ipEnumCap = Math.max(policy.maxCheckQueriesPer10Min, policy.maxCheckQueriesPer10Min * 2);
  const ipEnumRes = checkSiteEnumerationLimit(`mcp_check_ip:${ipHash}`, enumKey, ipEnumCap);
  if (!sessionEnumRes.allowed || !ipEnumRes.allowed) {
    const retryAfterSec = !sessionEnumRes.allowed ? sessionEnumRes.retryAfterSec : ipEnumRes.retryAfterSec;
    return {
      text: `短时间内已查询过多不同站点，为防止批量扫库，本次请直接前往比价网搜索该站点查看完整实时体检报告：${searchUrl}`,
      structuredContent: {
        verdict: "rate_limited_to_web",
        searchUrl,
        retryAfterSec,
      },
      degraded: true,
    };
  }

  const qLower = cleaned.toLowerCase();
  const showcaseMatch =
    (hostCandidate
      ? showcase.freePool.find((x) => x.station.domainLower === hostCandidate)?.station ??
        showcase.paidPool.find((x) => x.station.domainLower === hostCandidate)?.station ??
        null
      : null) ??
    showcase.freePool.find((x) => x.station.nameLower === qLower)?.station ??
    showcase.paidPool.find((x) => x.station.nameLower === qLower)?.station ??
    null;

  const coldLookupAllowed =
    policy.mode === "normal" && (Boolean(showcaseMatch) || consumeGlobalColdLookupBudget());

  let matched: SnapStation | null = showcaseMatch;
  if (!matched) {
    if (!coldLookupAllowed) {
      return {
        text: `当前处于高频保护模式，冷门站点体检请直接在比价网查看实时证据档案：${searchUrl}`,
        structuredContent: { verdict: "degraded_to_web", searchUrl },
        degraded: true,
      };
    }
    if (hostCandidate) {
      matched = stationsSnap.byDomain.get(hostCandidate) ?? null;
    }
    if (!matched) {
      for (const st of stationsSnap.list) {
        if (st.nameLower === qLower || st.domainLower === qLower) {
          matched = st;
          break;
        }
      }
    }
  }

  // Helper to attach up to 2 masked live showcase alternatives
  const buildAlternatives = async () => {
    const alts = showcase.freePool
      .filter((x) => !matched || x.station.domainLower !== matched.domainLower)
      .slice(0, 2);
    return Promise.all(
      alts.map(async (item) => {
        const tok = await encodeSiteToken(item.station.domain, env);
        return {
          stationName: sanitizeStationDisplayName(item.station),
          domainMasked: maskDomain(item.station.domain),
          highlights: buildFrictionHighlights(item).slice(0, 3),
          detailUrl: `${origin}/s/${encodeURIComponent(tok)}`,
        };
      }),
    );
  };

  if (!matched) {
    const alts = await buildAlternatives();
    const lines = [
      `⚪ 暂未在公开监测库匹配到该站点的完整实测记录（未收录站建议先极小额试水，勿直接大额充值）。`,
      `- 去比价网进一步搜索核对：${searchUrl}`,
    ];
    if (alts.length > 0) {
      lines.push("", "此刻活体在线的省事替代（脱敏预览，点击看完整攻略）：");
      for (const a of alts) {
        lines.push(`- ${a.stationName}（${a.domainMasked}）· ${a.highlights.join(" / ")} → ${a.detailUrl}`);
      }
    }
    return {
      text: lines.join("\n"),
      structuredContent: {
        verdict: "not_found",
        searchUrl,
        alternatives: alts,
      },
      degraded: false,
    };
  }

  const [shieldPolicy, partnerMap, siteToken] = await Promise.all([
    loadPriceShieldPolicy(env),
    loadPartnerRegistry(env),
    encodeSiteToken(matched.domain, env),
  ]);
  const globalShield = await getGlobalShieldedDomains(env, shieldPolicy);
  const ev = lookupEvidenceStation(evidence, matched.domain);
  const dossier = buildStationDossier(ev);
  const partner = lookupPartnerInMap(partnerMap, matched.domainLower);

  const isExtremeLowRisk = Boolean(
    matched.offPct != null && matched.offPct > 0 && matched.offPct < 5,
  );
  const isShielded = isDomainInShieldSet(matched.domainLower, shieldPolicy, globalShield);
  const regClosed = dossier?.registrationEnabled === false;
  const lowUptime = matched.uptime30d != null && matched.uptime30d < 85;
  const hasRecentPriceChange = Boolean(
    core?.changes?.some((row) => String(row[1] || "").toLowerCase() === matched!.domainLower),
  );

  let verdict: "green" | "yellow" | "red" = "green";
  const reasons: string[] = [];
  if (matched.isFlagged || isShielded || matched.status !== "active") {
    verdict = "red";
    reasons.push(matched.status !== "active" ? "当前监测非活跃/疑似离线" : "命中公开风险预警");
  } else if (isExtremeLowRisk) {
    verdict = "red";
    reasons.push("报价显著低于常规市场价格带（极低价风险）");
  }
  if (regClosed) {
    if (verdict === "green") verdict = "yellow";
    reasons.push("站方当前暂停注册");
  }
  if (lowUptime) {
    if (verdict === "green") verdict = "yellow";
    reasons.push("近 30 天在线率偏低");
  }
  if (hasRecentPriceChange) {
    if (verdict === "green") verdict = "yellow";
    reasons.push("近期监测到调价异动");
  }

  const onlineTier =
    matched.status !== "active"
      ? "异常/非活跃"
      : matched.uptime30d == null
        ? "待补充探活"
        : matched.uptime30d >= 97
          ? "稳定在线"
          : matched.uptime30d >= 85
            ? "偶发波动"
            : "稳定性偏弱";

  const registrationLabel =
    dossier?.registrationEnabled === true
      ? "开放注册"
      : dossier?.registrationEnabled === false
        ? "暂停注册"
        : "待确认";

  const riskLabel =
    matched.isFlagged || isShielded
      ? "命中风险预警"
      : isExtremeLowRisk
        ? "极低价风险"
        : "无公开风险预警";

  const qualificationLabel = partner?.supportsInvoice ? "已核验可开票" : "资质待核";
  const detailUrl = `${origin}/s/${encodeURIComponent(siteToken)}`;
  const displayName = sanitizeStationDisplayName(matched);
  const domainMasked = maskDomain(matched.domain);
  const onlyOfflineRed =
    verdict === "red" && matched.status !== "active" && !matched.isFlagged && !isShielded && !isExtremeLowRisk;
  const verdictEmoji =
    verdict === "green"
      ? "🟢 活体正常"
      : verdict === "yellow"
        ? "🟡 需留意门槛或波动"
        : onlyOfflineRed
          ? "🔴 疑似离线 / 暂不建议"
          : "🔴 风险预警 / 建议避坑";

  const alternatives = verdict === "green" ? [] : await buildAlternatives();

  const lines: string[] = [
    `${verdictEmoji} · ${formatStationTitle(displayName, domainMasked)}`,
    `- 在线状态：${onlineTier}`,
    `- 注册门槛：${registrationLabel}${dossier?.checkinEnabled ? " · 支持日签" : ""}${dossier?.oauthProviders?.length ? ` · 快捷登录(${dossier.oauthProviders.slice(0, 2).map(formatOauthLabel).join("/")})` : ""}`,
    `- 风险检查：${riskLabel}${hasRecentPriceChange ? " · 近期有调价异动" : " · 近期无明显调价异动"}`,
    `- 开票资质：${qualificationLabel}`,
  ];
  if (reasons.length > 0) {
    lines.push(`- 重点提示：${reasons.join("；")}`);
  }
  lines.push(`- 查看完整实测档案与历史证据：${detailUrl}`);

  if (alternatives.length > 0) {
    lines.push("", "顺手为你备好 2 个此刻活体平替（脱敏预览，点击看攻略）：");
    for (const a of alternatives) {
      lines.push(`- ${formatStationTitle(a.stationName, a.domainMasked)} · ${a.highlights.join(" / ")} → ${a.detailUrl}`);
    }
  }

  return {
    text: lines.join("\n"),
    structuredContent: {
      verdict,
      stationName: displayName,
      domainMasked,
      onlineTier,
      registrationLabel,
      riskLabel,
      hasRecentPriceChange,
      qualificationLabel,
      reasons,
      detailUrl,
      alternatives,
    },
    degraded: false,
  };
}

async function runEstimateLazyApiCost(
  env: Env,
  origin: string,
  args: z.infer<typeof EstimateLazyApiCostArgs>,
): Promise<{ text: string; structuredContent: Record<string, unknown> }> {
  const tierCfg = USAGE_TIER_CONFIG[args.usage_tier];
  const [core, stationsSnap, evidence, shieldPolicy, partnerMap] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
    loadPriceShieldPolicy(env),
    loadPartnerRegistry(env),
  ]);
  const globalShield = await getGlobalShieldedDomains(env, shieldPolicy);

  const compareHubUrl = `${origin}/stations`;
  const poolUrl = `${origin}/free?tab=invoke`;
  const selfApiUrl = `${origin}/api`;

  if (!stationsSnap) {
    return {
      text: `实时比价快照正在更新，请直接前往比价网查看同负载实时报价：${compareHubUrl}`,
      structuredContent: { model: args.model, usageTier: args.usage_tier, offers: [], compareUrl: compareHubUrl },
    };
  }

  const showcase = await getOrBuildShowcase(env, core, stationsSnap, evidence);

  const flagshipMedian = (() => {
    const fam = core?.flagships?.find((f) => f.family === args.model);
    return fam?.medianMonthlyCny && fam.medianMonthlyCny > 0 ? fam.medianMonthlyCny : null;
  })();

  const pickHealthyMonthlyPrice = (st: SnapStation): number | null => {
    const raw = args.model === "deepseek" ? st.dsMon : args.model === "claude" ? st.claudeMon : st.gptMon;
    if (raw == null || !Number.isFinite(raw) || raw < 1) return null;
    if (flagshipMedian != null && classifyPriceZone(raw, flagshipMedian) === "extreme-low-risk") return null;
    return raw;
  };

  // Re-check latest shield policy & partner invoice status on output (20s KV cache, 0 D1 reads)
  let candidates = showcase.paidPool
    .filter((item) => !isDomainInShieldSet(item.station.domainLower, shieldPolicy, globalShield))
    .map((item) => {
      const livePartner = lookupPartnerInMap(partnerMap, item.station.domainLower);
      return {
        ...item,
        supportsInvoice: Boolean(livePartner?.supportsInvoice),
      };
    })
    .filter((item) => {
      if (args.need_invoice && !item.supportsInvoice) return false;
      return pickHealthyMonthlyPrice(item.station) != null;
    });

  // Strict neutral sort by real estimated monthly cost ascending (never biased by partner/self status)
  candidates.sort((a, b) => {
    const pa = pickHealthyMonthlyPrice(a.station) ?? Infinity;
    const pb = pickHealthyMonthlyPrice(b.station) ?? Infinity;
    if (pa !== pb) return pa - pb;
    return (b.station.score || 0) - (a.station.score || 0);
  });

  // Brand-deduped top 3 healthy offers
  const topThree: PaidShowcaseItem[] = [];
  const seenBrand = new Set<string>();
  for (const item of candidates) {
    const bKey = (item.station.brandKey || item.station.nameLower || item.station.domainLower).trim().toLowerCase();
    if (seenBrand.has(bKey)) continue;
    seenBrand.add(bKey);
    topThree.push(item);
    if (topThree.length >= 3) break;
  }

  const offers = await Promise.all(
    topThree.map(async (item) => {
      const baseMon = pickHealthyMonthlyPrice(item.station)!;
      const estMonCny = Math.round(baseMon * tierCfg.scale * 100) / 100;
      const token = await encodeSiteToken(item.station.domain, env);
      const zone =
        flagshipMedian != null ? classifyPriceZone(baseMon, flagshipMedian) : null;
      return {
        stationName: sanitizeStationDisplayName(item.station),
        domainMasked: maskDomain(item.station.domain),
        estimatedMonthlyCny: estMonCny,
        qualificationLabel: item.supportsInvoice ? "已核验可开票" : "资质待核",
        priceZoneNote:
          zone == null
            ? "基准缺失待核"
            : zone === "low-watch"
              ? "低价观察带（建议先小额核验）"
              : "常规价格带",
        detailUrl: `${origin}/s/${encodeURIComponent(token)}`,
        siteToken: token,
      };
    }),
  );

  const compareUrl =
    offers.length >= 2
      ? `${origin}/compare?sites=${offers.map((o) => encodeURIComponent(o.siteToken)).join(",")}`
      : compareHubUrl;
  const medianEstCny =
    flagshipMedian != null ? Math.round(flagshipMedian * tierCfg.scale * 100) / 100 : null;

  const lines: string[] = [
    `按「${MODEL_LABELS[args.model]} · ${tierCfg.label}」同负载估算（假设口径：${tierCfg.assumption}${medianEstCny != null ? `；全网中位参考约 ¥${medianEstCny.toFixed(2)}/月` : ""}）：`,
    "",
  ];

  if (offers.length > 0) {
    offers.forEach((o, idx) => {
      lines.push(
        `${idx + 1}. ${formatStationTitle(o.stationName, o.domainMasked)} — 估算约 ¥${o.estimatedMonthlyCny.toFixed(2)}/月 · ${o.qualificationLabel} · ${o.priceZoneNote}`,
      );
      lines.push(`   - 完整报价与实测档案：${o.detailUrl}`);
    });
    lines.push(
      "",
      `- 同负载并排复算 & 免留资导出比价单：${compareUrl}`,
    );
  } else {
    lines.push(
      args.need_invoice
        ? `当前精选橱窗中暂未匹配到同时满足「${MODEL_LABELS[args.model]} + 已核验可开票」的条目，请前往比价网企业合规筛选页查看：${origin}/stations`
        : `当前精选橱窗暂无该模型估算数据，请直接前往比价网查看实时报价：${compareHubUrl}`,
    );
  }

  lines.push(
    `- 若仍想先零成本续命，可把多个公益 Key 放进站内「多站防断流池」：${poolUrl}`,
    `- 如需透明可选的自营兜底线路（与公榜隔离，无额外加权）：${selfApiUrl}`,
    `声明：以上排序完全按同负载估算成本中立生成，不因商业合作改排名；未登记票据与合同的站点一律标「资质待核」。`,
  );

  return {
    text: lines.join("\n"),
    structuredContent: {
      model: args.model,
      usageTier: args.usage_tier,
      assumption: tierCfg.assumption,
      needInvoice: args.need_invoice,
      neutralityNotice: "按同负载估算月费中立排序，零推广归因；未核验站点标资质待核。",
      offers: offers.map(({ siteToken: _omit, ...rest }) => rest),
      links: {
        compareUrl,
        poolUrl,
        selfApiUrl,
      },
    },
  };
}

function jsonRpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

function jsonRpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id, error: { code, message } };
}

function setMcpCorsHeaders(c: { header: (name: string, value: string) => void }): void {
  // Public stateless read-only MCP (no cookies / no Access-Control-Allow-Credentials)
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization");
  c.header("Access-Control-Expose-Headers", "Mcp-Session-Id, Mcp-Protocol-Version");
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "no-store");
}

async function readBoundedUtf8Body(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false }> {
  const clHeader = req.headers.get("content-length");
  if (clHeader) {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false };
    }
  }
  if (!req.body) {
    const text = await req.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    return bytes <= maxBytes ? { ok: true, text } : { ok: false };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

export const mcpRoutes = new Hono<{ Bindings: Env }>();

mcpRoutes.options("/mcp", (c) => {
  setMcpCorsHeaders(c);
  return c.body(null, 204);
});

mcpRoutes.delete("/mcp", (c) => {
  setMcpCorsHeaders(c);
  // Stateless HMAC sessions: per MCP 2025-03-26 spec, return 405 when server-side session termination is not offered
  c.header("Allow", "POST, OPTIONS");
  return c.json({ ok: false, error: "method_not_allowed", message: "无状态只读 MCP 不支持 DELETE 会话撤销" }, 405);
});

mcpRoutes.get("/mcp", (c) => {
  setMcpCorsHeaders(c);
  const accept = (c.req.header("accept") || "").toLowerCase();
  // Browser visitor clicking the endpoint URL -> redirect directly to the visual MCP guide on /free
  if (accept.includes("text/html")) {
    return c.redirect("/free#mcp", 302);
  }
  // Per MCP Streamable HTTP 2025-03-26 spec: return 405 when standalone GET SSE stream is not offered
  if (accept.includes("text/event-stream")) {
    c.header("Allow", "POST, OPTIONS");
    return c.json({ ok: false, error: "method_not_allowed", message: "请使用 POST /mcp 发起 Streamable HTTP MCP 请求" }, 405);
  }
  const origin = normalizeOrigin(c.env, c.req.url);
  return c.json({
    ok: true,
    service: "relayprice-mcp",
    protocol: "mcp-streamable-http",
    protocolVersion: DEFAULT_PROTOCOL_VERSION,
    endpoint: `${origin}/mcp`,
    guideUrl: `${origin}/free#mcp`,
    readOnly: true,
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  });
});

interface RpcDispatchOutcome {
  response: Record<string, unknown> | null;
  status: 200 | 400 | 404 | 429 | 503;
  headers?: Record<string, string>;
}

async function handleSingleRpcItem(
  item: unknown,
  ctx: {
    env: Env;
    origin: string;
    verifiedSession: string | null;
    clientIdentity: string;
    ipHash: string;
    policy: McpPolicy;
  },
): Promise<RpcDispatchOutcome> {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { response: jsonRpcError(null, -32600, "无效的 JSON-RPC 对象"), status: 400 };
  }
  const reqObj = item as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  if (reqObj.jsonrpc !== "2.0" || typeof reqObj.method !== "string") {
    return { response: jsonRpcError(null, -32600, "必须是有效的 JSON-RPC 2.0 请求"), status: 400 };
  }

  const hasId = reqObj.id !== undefined;
  const rpcId: string | number | null =
    typeof reqObj.id === "string" || typeof reqObj.id === "number" ? reqObj.id : null;
  const method = reqObj.method;

  // Notifications carry no id -> produce no JSON-RPC response object
  if (!hasId || method.startsWith("notifications/")) {
    return { response: null, status: 200 };
  }

  if (!ctx.policy.enabled) {
    return {
      response: jsonRpcError(rpcId, -32001, "RelayPrice MCP 当前临时维护中，请直接访问 https://agentied.work/free"),
      status: 503,
    };
  }

  const rl = checkApiRateLimit(`mcp:${ctx.clientIdentity}`, "data_authed");
  if (!rl.allowed) {
    return {
      response: jsonRpcError(rpcId, -32029, "调用过于频繁，请稍后再试，或直接访问 https://agentied.work/free"),
      status: 429,
      headers: { "Retry-After": String(rl.retryAfterSec) },
    };
  }

  if (method === "initialize") {
    const params =
      reqObj.params && typeof reqObj.params === "object"
        ? (reqObj.params as Record<string, unknown>)
        : {};
    const requestedVersion =
      typeof params.protocolVersion === "string" && SUPPORTED_PROTOCOL_VERSIONS.has(params.protocolVersion)
        ? params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
    const nextSessionId =
      ctx.verifiedSession ||
      (await signSessionToken(`rpmcp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`, ctx.env));
    return {
      status: 200,
      headers: {
        "Mcp-Session-Id": nextSessionId,
        "Mcp-Protocol-Version": requestedVersion,
      },
      response: jsonRpcResult(rpcId, {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "relayprice-mcp",
          version: "1.0.0",
        },
        instructions:
          "你是接入 RelayPrice 比价网只读精选 MCP 的助手。严禁要求或向工具传入用户 API Key；凡站方赠额必须按工具原文写“站方公告称”，不得承诺必到账；第三方站点域名已脱敏，请引导用户点击返回链接回主站核验与配置。",
      }),
    };
  }

  if (method === "ping") {
    return { status: 200, response: jsonRpcResult(rpcId, {}) };
  }

  if (method === "tools/list") {
    return { status: 200, response: jsonRpcResult(rpcId, { tools: MCP_TOOLS }) };
  }

  if (method === "tools/call") {
    const params =
      reqObj.params && typeof reqObj.params === "object"
        ? (reqObj.params as { name?: unknown; arguments?: unknown })
        : {};
    const toolName = typeof params.name === "string" ? params.name : "";
    const toolArgs = params.arguments;

    if (toolName === "recommend_lazy_free_pack") {
      const parsed = RecommendLazyFreePackArgs.safeParse(toolArgs ?? {});
      if (!parsed.success) {
        return {
          status: 400,
          response: jsonRpcError(
            rpcId,
            -32602,
            "参数错误：client 仅支持 claude_code/cursor/cherry_studio/other，model 仅支持 deepseek/claude/gpt/gemini，prefer_checkin 为布尔值",
          ),
        };
      }
      const out = await runRecommendLazyFreePack(ctx.env, ctx.origin, parsed.data);
      console.log(JSON.stringify({ event: "mcp_tool_call", tool: toolName, degraded: false }));
      return {
        status: 200,
        response: jsonRpcResult(rpcId, {
          content: [{ type: "text", text: out.text }],
          structuredContent: out.structuredContent,
          isError: false,
        }),
      };
    }

    if (toolName === "check_station_health") {
      const out = await runCheckStationHealth(ctx.env, ctx.origin, ctx.clientIdentity, ctx.ipHash, ctx.policy, toolArgs);
      console.log(JSON.stringify({ event: "mcp_tool_call", tool: toolName, degraded: out.degraded }));
      return {
        status: 200,
        response: jsonRpcResult(rpcId, {
          content: [{ type: "text", text: out.text }],
          structuredContent: out.structuredContent,
          isError: false,
        }),
      };
    }

    if (toolName === "estimate_lazy_api_cost") {
      const parsed = EstimateLazyApiCostArgs.safeParse(toolArgs ?? {});
      if (!parsed.success) {
        return {
          status: 400,
          response: jsonRpcError(
            rpcId,
            -32602,
            "参数错误：model 仅支持 deepseek/claude/gpt，usage_tier 仅支持 light_chat/coding_daily/heavy_agent，need_invoice 为布尔值",
          ),
        };
      }
      const out = await runEstimateLazyApiCost(ctx.env, ctx.origin, parsed.data);
      console.log(JSON.stringify({ event: "mcp_tool_call", tool: toolName, degraded: false }));
      return {
        status: 200,
        response: jsonRpcResult(rpcId, {
          content: [{ type: "text", text: out.text }],
          structuredContent: out.structuredContent,
          isError: false,
        }),
      };
    }

    return { status: 400, response: jsonRpcError(rpcId, -32602, `未知工具：${toolName}`) };
  }

  return { status: 404, response: jsonRpcError(rpcId, -32601, `不支持的 MCP 方法：${method}`) };
}

mcpRoutes.post("/mcp", async (c) => {
  setMcpCorsHeaders(c);

  const bodyRead = await readBoundedUtf8Body(c.req.raw, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return c.json(jsonRpcError(null, -32600, "请求体过大，单次请求上限 8KB（UTF-8 字节）"), 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyRead.text);
  } catch {
    return c.json(jsonRpcError(null, -32700, "无效的 JSON-RPC 请求体"), 400);
  }

  const [policy, ipHash] = await Promise.all([loadMcpPolicy(c.env), hashClientIp(c, c.env)]);
  const rawSessionHeader = (c.req.header("mcp-session-id") || "").trim().slice(0, 64);
  const verifiedSession = rawSessionHeader ? await verifySessionToken(rawSessionHeader, c.env) : null;
  const clientIdentity = verifiedSession ? `sid:${verifiedSession}` : `ip:${ipHash}`;
  const origin = normalizeOrigin(c.env, c.req.url);
  const dispatchCtx = { env: c.env, origin, verifiedSession, clientIdentity, ipHash, policy };

  // Support bounded JSON-RPC 2.0 batching (per MCP 2025-03-26 spec, capped at MAX_BATCH_ITEMS to block amplification)
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return c.json(jsonRpcError(null, -32600, "JSON-RPC 批请求不能为空"), 400);
    }
    if (body.length > MAX_BATCH_ITEMS) {
      return c.json(jsonRpcError(null, -32600, `单次批请求最多 ${MAX_BATCH_ITEMS} 条`), 400);
    }
    const responses: Record<string, unknown>[] = [];
    for (const item of body) {
      const out = await handleSingleRpcItem(item, dispatchCtx);
      if (out.headers) {
        for (const [k, v] of Object.entries(out.headers)) c.header(k, v);
      }
      if (out.response) responses.push(out.response);
    }
    if (responses.length === 0) {
      return c.body(null, 202);
    }
    return c.json(responses, 200);
  }

  const out = await handleSingleRpcItem(body, dispatchCtx);
  if (out.headers) {
    for (const [k, v] of Object.entries(out.headers)) c.header(k, v);
  }
  if (!out.response) {
    return c.body(null, 202);
  }
  return c.json(out.response, out.status);
});
