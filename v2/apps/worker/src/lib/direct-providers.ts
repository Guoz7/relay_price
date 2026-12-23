import { isPrivateHost, type Env } from "../env.js";

export type DirectProviderAdapter = "new-api-rc45" | "new-api-cookie" | "one-api";
export type DirectProviderStatus = "active" | "pilot" | "paused";

export interface DirectRechargeChannel {
  id: string;
  kind: string;
  label: string;
  summary: string;
  badge?: string;
  url?: string;
  copyValue?: string;
  action?: string;
  enabled?: boolean;
  priority?: number;
}

export interface DirectProviderConfig {
  slug: string;
  name: string;
  domain: string;
  origin: string;
  baseUrl: string;
  adapter: DirectProviderAdapter;
  isSelfOperated: boolean;
  status: DirectProviderStatus;
  sortOrder: number;
  quotaPerCny: number;
  registerUrl: string;
  walletUrl: string;
  qqGroup: string;
  rechargeChannels: DirectRechargeChannel[];
  notes: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface DirectProviderPublicSummary {
  slug: string;
  name: string;
  domain: string;
  origin: string;
  baseUrl: string;
  adapter: DirectProviderAdapter;
  isSelfOperated: boolean;
  status: DirectProviderStatus;
  sortOrder: number;
  quotaPerCny: number;
  registerUrl: string;
  walletUrl: string;
  qqGroup: string;
  rechargeChannels: DirectRechargeChannel[];
}

export interface DirectProviderUpsertInput {
  slug: string;
  name?: string;
  domain?: string;
  origin?: string;
  baseUrl?: string | null;
  adapter?: DirectProviderAdapter;
  isSelfOperated?: boolean;
  status?: DirectProviderStatus;
  sortOrder?: number;
  quotaPerCny?: number;
  registerUrl?: string | null;
  walletUrl?: string | null;
  qqGroup?: string | null;
  rechargeChannels?: DirectRechargeChannel[];
  notes?: string | null;
}

export class ProviderRegistryUnavailableError extends Error {
  readonly code = "provider_registry_unavailable";

  constructor(message = "供应商配置服务暂不可用，请稍后重试", cause?: unknown) {
    super(message);
    this.name = "ProviderRegistryUnavailableError";
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

export const DEFAULT_DIRECT_PROVIDER_SLUG = "agentied";
export const DEFAULT_QUOTA_PER_CNY = 500_000;

const DIRECT_PROVIDERS_CACHE_TTL_MS = 60_000;
const VALID_ADAPTERS = new Set<DirectProviderAdapter>(["new-api-rc45", "new-api-cookie", "one-api"]);
const VALID_STATUSES = new Set<DirectProviderStatus>(["active", "pilot", "paused"]);
const PROVIDER_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const CHANNEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const CHANNEL_ACTION_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;
const NUMERIC_LABEL_RE = /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i;
const VALID_HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const STRICT_INT_STRING_RE = /^-?\d+$/;

function parseStrictIntegerInRange(raw: unknown, min: number, max: number): number | null {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < min || raw > max) return null;
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!STRICT_INT_STRING_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    if (!Number.isSafeInteger(n) || n < min || n > max) return null;
    return n;
  }
  return null;
}

export const DEFAULT_AGENTIED_PROVIDER: DirectProviderConfig = {
  slug: "agentied",
  name: "Agentied API",
  domain: "agentied.top",
  origin: "https://agentied.top",
  baseUrl: "https://agentied.top/v1",
  adapter: "new-api-rc45",
  isSelfOperated: true,
  status: "active",
  sortOrder: 1,
  quotaPerCny: DEFAULT_QUOTA_PER_CNY,
  registerUrl: "https://agentied.top/register",
  walletUrl: "https://agentied.top/wallet",
  qqGroup: "1094119774",
  rechargeChannels: [
    {
      id: "trial_group",
      kind: "trial_group",
      label: "新人免费试跑",
      summary: "加 QQ 群 1094119774 领 ¥0.50 测试码，登录后本页直接兑换",
      copyValue: "1094119774",
      badge: "免费试跑",
    },
    {
      id: "card_shop",
      kind: "card_shop",
      label: "官方卡密小铺",
      summary: "1:1 人民币发卡，购卡后回本页粘贴兑换码即刻到账",
      url: "https://wzyp.cn/shop/2OOR7TDQ",
      badge: "1:1 人民币",
    },
    {
      id: "subscription_wallet",
      kind: "subscription_wallet",
      label: "DeepSeek 日卡 / 周卡",
      summary: "¥2 日卡（含 ¥4 额度）/ ¥13 周卡（每日 ¥4 额度）",
      url: "https://agentied.top/wallet",
      badge: "包天/包周",
    },
    {
      id: "corporate_invoice",
      kind: "corporate_invoice",
      label: "对公采购与开票",
      summary: "支持公对公转账、月度明细对账与三流一致开票",
      action: "enterprise_inquiry",
      badge: "企业对公",
    },
  ],
  notes: "自营旗舰直连渠道（New API rc.45 / 1:1 人民币）",
};

interface DirectProviderDbRow {
  slug: string;
  name: string;
  domain: string;
  origin: string;
  base_url: string;
  adapter: string;
  is_self_operated: number;
  status: string;
  sort_order: number;
  quota_per_cny: number;
  register_url: string | null;
  wallet_url: string | null;
  qq_group: string | null;
  recharge_channels_json: string | null;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
}

let providersCache: { all: DirectProviderConfig[]; expiresAt: number } | null = null;

export function resetDirectProvidersCacheForTests(): void {
  providersCache = null;
}

function cloneProvider(p: DirectProviderConfig): DirectProviderConfig {
  return {
    ...p,
    rechargeChannels: p.rechargeChannels.map((ch) => ({ ...ch })),
  };
}

function isPublicDomainHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (!host || host.length > 253) return false;
  if (host.startsWith("[") || host.includes(":")) return false; // IPv6 literal
  if (host.endsWith(".") || host.startsWith(".")) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".lan") ||
    host === "metadata.google.internal"
  ) {
    return false;
  }
  if (isPrivateHost(host)) return false;

  const labels = host.split(".");
  if (labels.length < 2) return false;

  // Reject any IPv4 literal or obfuscated numeric/octal/hex IPv4 form (e.g. 1.1.1.1, 127.1, 0177.0.0.1, 0x7f.0.0.1)
  if (labels.every((label) => NUMERIC_LABEL_RE.test(label))) {
    return false;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return false;
  }

  for (const label of labels) {
    if (!VALID_HOST_LABEL_RE.test(label)) return false;
  }

  const tld = labels[labels.length - 1] ?? "";
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(tld)) {
    return false;
  }

  return true;
}

/**
 * Strict SSRF guard for upstream provider origins.
 * Allows ONLY `https://` public domain origins with no credentials, no IPv4/IPv6 literals,
 * no localhost/*.local/*.internal/private ranges, and no non-empty path/query/hash.
 */
export function isSafePublicHttpsOrigin(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return false;
  }
  if (!/^https:\/\//i.test(trimmed)) return false;
  if (trimmed.includes("@") || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.port && parsed.port !== "443") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return false;

  // Reject raw strings with extra trailing slashes like `https://example.com//`
  const afterScheme = trimmed.slice("https://".length);
  const slashIdx = afterScheme.indexOf("/");
  if (slashIdx !== -1 && slashIdx !== afterScheme.length - 1) {
    return false;
  }

  // Also reject raw authority if it differs in host form (e.g., decimal/hex IP normalized by URL parser)
  const rawAuthority = slashIdx === -1 ? afterScheme : afterScheme.slice(0, slashIdx);
  const rawHostOnly = rawAuthority.replace(/:\d+$/, "");
  if (!isPublicDomainHostname(rawHostOnly) || !isPublicDomainHostname(parsed.hostname)) {
    return false;
  }

  return true;
}

export function normalizeSafeHttpsOrigin(raw: string): string | null {
  if (!isSafePublicHttpsOrigin(raw)) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * Strict sanitizer for external recharge/register/wallet links.
 * Allows ONLY `https://` public domain URLs on standard HTTPS port (443),
 * rejecting `http:`, `javascript:`, `data:`, `vbscript:`, non-standard ports,
 * embedded credentials, control chars, and private/localhost hosts.
 */
export function sanitizeRechargeChannelUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (!/^https:\/\//i.test(trimmed)) return null;
  if (trimmed.includes("\\")) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (parsed.username || parsed.password) return null;
  if (!isPublicDomainHostname(parsed.hostname)) return null;
  return parsed.toString();
}

function sanitizeOptionalText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CONTROL_CHAR_GLOBAL_RE, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function sanitizeRechargeChannelsFromDb(rawJson: string | null | undefined): DirectRechargeChannel[] {
  if (!rawJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: DirectRechargeChannel[] = [];
  for (const item of parsed) {
    if (out.length >= 10) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawId =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.kind === "string" && obj.kind.trim()
          ? obj.kind.trim()
          : "";
    if (!rawId || !CHANNEL_ID_RE.test(rawId)) continue;
    const label = sanitizeOptionalText(obj.label, 60);
    if (!label) continue;
    const summary = sanitizeOptionalText(obj.summary, 200);
    const kind =
      typeof obj.kind === "string" && CHANNEL_ID_RE.test(obj.kind.trim())
        ? obj.kind.trim()
        : "custom";
    const channel: DirectRechargeChannel = {
      id: rawId,
      kind,
      label,
      summary,
    };
    const badge = sanitizeOptionalText(obj.badge, 32);
    if (badge) channel.badge = badge;
    if (obj.url !== undefined && obj.url !== null && String(obj.url).trim() !== "") {
      const safeUrl = sanitizeRechargeChannelUrl(obj.url);
      if (safeUrl) channel.url = safeUrl;
    }
    const copyValue = sanitizeOptionalText(obj.copyValue, 120);
    if (copyValue) channel.copyValue = copyValue;
    if (typeof obj.action === "string" && CHANNEL_ACTION_RE.test(obj.action.trim())) {
      channel.action = obj.action.trim();
    }
    if (typeof obj.enabled === "boolean") {
      channel.enabled = obj.enabled;
    }
    const priority = parseStrictIntegerInRange(obj.priority, -9999, 99999);
    if (priority !== null) {
      channel.priority = priority;
    }
    out.push(channel);
  }
  return out;
}

function validateRechargeChannelsInput(
  raw: unknown,
): { ok: true; channels: DirectRechargeChannel[] } | { ok: false; error: string; message: string } {
  if (raw === undefined) {
    return { ok: true, channels: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: "invalid_recharge_channels", message: "充值通道配置必须为数组" };
  }
  if (raw.length > 10) {
    return { ok: false, error: "too_many_recharge_channels", message: "单个渠道最多配置 10 个充值入口" };
  }

  const out: DirectRechargeChannel[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "invalid_recharge_channel", message: `第 ${i + 1} 项充值通道格式无效` };
    }
    const obj = item as Record<string, unknown>;
    const rawId =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.kind === "string" && obj.kind.trim()
          ? obj.kind.trim()
          : "";
    if (!rawId || !CHANNEL_ID_RE.test(rawId)) {
      return { ok: false, error: "invalid_recharge_channel_id", message: `第 ${i + 1} 项充值通道缺少有效标识` };
    }
    const idLower = rawId.toLowerCase();
    if (seenIds.has(idLower)) {
      return { ok: false, error: "duplicate_recharge_channel_id", message: `充值通道标识 ${rawId} 重复` };
    }
    seenIds.add(idLower);

    const label = sanitizeOptionalText(obj.label, 60);
    if (!label) {
      return { ok: false, error: "invalid_recharge_channel_label", message: `充值通道 ${rawId} 缺少展示标题` };
    }
    const summary = sanitizeOptionalText(obj.summary, 200);
    let kind = "custom";
    if (obj.kind !== undefined && obj.kind !== null && String(obj.kind).trim() !== "") {
      if (typeof obj.kind !== "string") {
        return { ok: false, error: "invalid_recharge_channel_kind", message: `充值通道 ${rawId} 的类型标识无效` };
      }
      const k = obj.kind.trim();
      if (!CHANNEL_ID_RE.test(k)) {
        return { ok: false, error: "invalid_recharge_channel_kind", message: `充值通道 ${rawId} 的类型标识无效` };
      }
      kind = k;
    }
    const channel: DirectRechargeChannel = {
      id: rawId,
      kind,
      label,
      summary,
    };

    const badge = sanitizeOptionalText(obj.badge, 32);
    if (badge) channel.badge = badge;

    if (obj.url !== undefined && obj.url !== null && String(obj.url).trim() !== "") {
      const safeUrl = sanitizeRechargeChannelUrl(obj.url);
      if (!safeUrl) {
        return {
          ok: false,
          error: "invalid_recharge_channel_url",
          message: `充值通道 ${rawId} 的跳转链接不安全或格式无效（仅支持标准端口公网 https://）`,
        };
      }
      channel.url = safeUrl;
    }

    const copyValue = sanitizeOptionalText(obj.copyValue, 120);
    if (copyValue) channel.copyValue = copyValue;

    if (obj.action !== undefined && obj.action !== null && String(obj.action).trim() !== "") {
      if (typeof obj.action !== "string") {
        return { ok: false, error: "invalid_recharge_channel_action", message: `充值通道 ${rawId} 的动作标识无效` };
      }
      const act = obj.action.trim();
      if (!CHANNEL_ACTION_RE.test(act)) {
        return { ok: false, error: "invalid_recharge_channel_action", message: `充值通道 ${rawId} 的动作标识无效` };
      }
      channel.action = act;
    }

    if (obj.enabled !== undefined) {
      if (typeof obj.enabled !== "boolean") {
        return {
          ok: false,
          error: "invalid_recharge_channel_enabled",
          message: `充值通道 ${rawId} 的启用开关必须为布尔值`,
        };
      }
      channel.enabled = obj.enabled;
    }

    if (obj.priority !== undefined && obj.priority !== null && obj.priority !== "") {
      const parsedPriority = parseStrictIntegerInRange(obj.priority, -9999, 99999);
      if (parsedPriority === null) {
        return {
          ok: false,
          error: "invalid_recharge_channel_priority",
          message: `充值通道 ${rawId} 的排序权重需为有效整数`,
        };
      }
      channel.priority = parsedPriority;
    }

    out.push(channel);
  }
  return { ok: true, channels: out };
}

function normalizeSafeBaseUrl(rawBaseUrl: unknown, origin: string): string | null {
  if (rawBaseUrl === undefined || rawBaseUrl === null || String(rawBaseUrl).trim() === "") {
    return `${origin}/v1`;
  }
  if (typeof rawBaseUrl !== "string") return null;
  const trimmed = rawBaseUrl.trim();
  if (!trimmed || trimmed.length > 300 || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) return null;
  if (trimmed.includes("@") || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.origin !== origin) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return cleanPath ? `${parsed.origin}${cleanPath}` : parsed.origin;
  } catch {
    return null;
  }
}

function mapDbRowToProvider(row: DirectProviderDbRow): DirectProviderConfig | null {
  const slug = typeof row.slug === "string" ? row.slug.trim().toLowerCase() : "";
  if (!slug || !PROVIDER_SLUG_RE.test(slug)) return null;

  const origin = normalizeSafeHttpsOrigin(row.origin);
  if (!origin) return null;

  const parsedOrigin = new URL(origin);
  const name = sanitizeOptionalText(row.name, 80) || parsedOrigin.hostname;
  // P1-13: Always bind public domain strictly to the verified origin hostname so no row can spoof another station's domain.
  const domain = parsedOrigin.hostname.toLowerCase();
  const baseUrl = normalizeSafeBaseUrl(row.base_url, origin) ?? `${origin}/v1`;

  const rawAdapter = typeof row.adapter === "string" ? row.adapter.trim() : "";
  const adapter: DirectProviderAdapter = VALID_ADAPTERS.has(rawAdapter as DirectProviderAdapter)
    ? (rawAdapter as DirectProviderAdapter)
    : "new-api-rc45";

  const rawStatus = typeof row.status === "string" ? row.status.trim() : "";
  const status: DirectProviderStatus = VALID_STATUSES.has(rawStatus as DirectProviderStatus)
    ? (rawStatus as DirectProviderStatus)
    : "active";

  const sortOrderNum = Number(row.sort_order);
  const sortOrder = Number.isFinite(sortOrderNum) ? Math.trunc(sortOrderNum) : 100;

  const qpcNum = Number(row.quota_per_cny);
  const quotaPerCny =
    Number.isFinite(qpcNum) && qpcNum >= 1 && qpcNum <= 100_000_000 ? Math.trunc(qpcNum) : DEFAULT_QUOTA_PER_CNY;

  const registerUrl = row.register_url ? (sanitizeRechargeChannelUrl(row.register_url) ?? "") : "";
  const walletUrl = row.wallet_url ? (sanitizeRechargeChannelUrl(row.wallet_url) ?? "") : "";
  const qqGroup = sanitizeOptionalText(row.qq_group, 32);
  const rechargeChannels = sanitizeRechargeChannelsFromDb(row.recharge_channels_json);
  const notes = sanitizeOptionalText(row.notes, 400);

  return {
    slug,
    name,
    domain,
    origin,
    baseUrl,
    adapter,
    isSelfOperated: Boolean(row.is_self_operated),
    status,
    sortOrder,
    quotaPerCny,
    registerUrl,
    walletUrl,
    qqGroup,
    rechargeChannels,
    notes,
    createdAt: row.created_at ?? undefined,
    updatedAt: row.updated_at ?? undefined,
  };
}

function sortProviders(list: DirectProviderConfig[]): DirectProviderConfig[] {
  return [...list].sort((a, b) => {
    const selfDiff = Number(b.isSelfOperated) - Number(a.isSelfOperated);
    if (selfDiff !== 0) return selfDiff;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.slug.localeCompare(b.slug);
  });
}

export function toDirectProviderPublicSummary(p: DirectProviderConfig): DirectProviderPublicSummary {
  return {
    slug: p.slug,
    name: p.name,
    domain: p.domain,
    origin: p.origin,
    baseUrl: p.baseUrl,
    adapter: p.adapter,
    isSelfOperated: p.isSelfOperated,
    status: p.status,
    sortOrder: p.sortOrder,
    quotaPerCny: p.quotaPerCny,
    registerUrl: p.registerUrl,
    walletUrl: p.walletUrl,
    qqGroup: p.qqGroup,
    rechargeChannels: p.rechargeChannels.map((ch) => ({ ...ch })),
  };
}

export function getProviderShopUrl(p: DirectProviderConfig): string {
  const cardShop = p.rechargeChannels.find(
    (ch) =>
      ch.enabled !== false &&
      (ch.id === "card_shop" || ch.kind === "card_shop") &&
      typeof ch.url === "string" &&
      ch.url,
  );
  return cardShop?.url ?? "";
}

function isMissingDirectProvidersTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no such table/i.test(msg);
}

async function loadAllDirectProviders(env: Env): Promise<DirectProviderConfig[]> {
  const now = Date.now();
  if (providersCache && providersCache.expiresAt > now) {
    return providersCache.all.map(cloneProvider);
  }

  if (!env.DB) {
    return [cloneProvider(DEFAULT_AGENTIED_PROVIDER)];
  }

  const bySlug = new Map<string, DirectProviderConfig>();
  let rawRowCount = 0;

  try {
    const res = await env.DB.prepare(
      `SELECT slug, name, domain, origin, base_url, adapter, is_self_operated, status,
              sort_order, quota_per_cny, register_url, wallet_url, qq_group,
              recharge_channels_json, notes, created_at, updated_at
       FROM direct_providers`,
    ).all<DirectProviderDbRow>();

    const rows = res.results ?? [];
    rawRowCount = rows.length;
    for (const row of rows) {
      const mapped = mapDbRowToProvider(row);
      if (mapped) {
        bySlug.set(mapped.slug, mapped);
      }
    }
  } catch (err: unknown) {
    // P1-2: Fall back to default flagship ONLY when the table does not exist yet (unmigrated env).
    // On any runtime D1 failure, fail closed with 503 instead of silently resurrecting a paused flagship!
    if (isMissingDirectProvidersTableError(err)) {
      return [cloneProvider(DEFAULT_AGENTIED_PROVIDER)];
    }
    throw new ProviderRegistryUnavailableError("供应商配置服务暂不可用，请稍后重试", err);
  }

  // Empty unseeded table / empty mock DB fallback (never resurrects an existing paused row).
  if (rawRowCount === 0 && !bySlug.has(DEFAULT_DIRECT_PROVIDER_SLUG)) {
    bySlug.set(DEFAULT_DIRECT_PROVIDER_SLUG, cloneProvider(DEFAULT_AGENTIED_PROVIDER));
  }

  const sorted = sortProviders(Array.from(bySlug.values()));
  providersCache = { all: sorted.map(cloneProvider), expiresAt: now + DIRECT_PROVIDERS_CACHE_TTL_MS };
  return sorted;
}

export async function listDirectProviders(
  env: Env,
  opts?: { includePaused?: boolean },
): Promise<DirectProviderConfig[]> {
  const all = await loadAllDirectProviders(env);
  if (opts?.includePaused) {
    return all;
  }
  return all.filter((p) => p.status !== "paused");
}

export async function resolveDirectProvider(
  env: Env,
  rawSlug?: string | null,
): Promise<DirectProviderConfig | null> {
  const trimmed = typeof rawSlug === "string" ? rawSlug.trim().toLowerCase() : "";
  const slug = trimmed || DEFAULT_DIRECT_PROVIDER_SLUG;
  if (!PROVIDER_SLUG_RE.test(slug)) return null;

  const active = await listDirectProviders(env, { includePaused: false });
  const match = active.find((p) => p.slug === slug);
  if (!match) return null;
  if (!isSafePublicHttpsOrigin(match.origin)) return null;
  return match;
}

export async function upsertDirectProvider(
  env: Env,
  rawInput: unknown,
): Promise<
  | { ok: true; provider: DirectProviderConfig }
  | { ok: false; error: string; message: string; status?: 400 | 503 }
> {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象", status: 400 };
  }
  const input = rawInput as Record<string, unknown>;

  const slug = typeof input.slug === "string" ? input.slug.trim().toLowerCase() : "";
  if (!slug || !PROVIDER_SLUG_RE.test(slug)) {
    return {
      ok: false,
      error: "invalid_slug",
      message: "渠道标识需为 2–40 位小写字母、数字、连字符或下划线",
      status: 400,
    };
  }

  if (!env.DB) {
    return { ok: false, error: "db_unavailable", message: "数据库暂不可用", status: 503 };
  }

  // P1-1: Look up existing provider row so partial edits preserve omitted fields.
  let existing: DirectProviderConfig | null = null;
  try {
    const row = await env.DB.prepare(
      `SELECT slug, name, domain, origin, base_url, adapter, is_self_operated, status,
              sort_order, quota_per_cny, register_url, wallet_url, qq_group,
              recharge_channels_json, notes, created_at, updated_at
       FROM direct_providers
       WHERE slug = ?
       LIMIT 1`,
    )
      .bind(slug)
      .first<DirectProviderDbRow>();
    if (row) {
      existing = mapDbRowToProvider(row);
    }
  } catch (err: unknown) {
    if (isMissingDirectProvidersTableError(err)) {
      return {
        ok: false,
        error: "migration_required",
        message: "direct_providers 数据表尚未迁移，请先执行 0015_direct_providers.sql",
        status: 503,
      };
    }
    return {
      ok: false,
      error: "provider_registry_unavailable",
      message: "供应商配置服务暂不可用，请稍后重试",
      status: 503,
    };
  }

  let name: string;
  if (input.name !== undefined) {
    name = sanitizeOptionalText(input.name, 80);
    if (!name) {
      return { ok: false, error: "invalid_name", message: "请填写供应商展示名称", status: 400 };
    }
  } else if (existing) {
    name = existing.name;
  } else {
    return { ok: false, error: "invalid_name", message: "请填写供应商展示名称", status: 400 };
  }

  let normalizedOrigin: string;
  if (input.origin !== undefined) {
    const rawOrigin = typeof input.origin === "string" ? input.origin.trim() : "";
    const parsedOrigin = normalizeSafeHttpsOrigin(rawOrigin);
    if (!parsedOrigin) {
      return {
        ok: false,
        error: "invalid_origin",
        message: "上游 Origin 必须为合法公网 https:// 域名（禁止 IP、内网域名、路径、查询串或凭据）",
        status: 400,
      };
    }
    normalizedOrigin = parsedOrigin;
  } else if (existing) {
    normalizedOrigin = existing.origin;
  } else {
    return {
      ok: false,
      error: "invalid_origin",
      message: "上游 Origin 必须为合法公网 https:// 域名（禁止 IP、内网域名、路径、查询串或凭据）",
      status: 400,
    };
  }

  const originHost = new URL(normalizedOrigin).hostname.toLowerCase();

  // P1-13: Bind `domain` strictly to `origin` hostname.
  if (input.domain !== undefined && input.domain !== null && String(input.domain).trim() !== "") {
    if (typeof input.domain !== "string") {
      return { ok: false, error: "invalid_domain", message: "供应商域名格式无效", status: 400 };
    }
    const rawDomain = input.domain.trim().toLowerCase();
    if (!isPublicDomainHostname(rawDomain)) {
      return { ok: false, error: "invalid_domain", message: "供应商域名格式无效", status: 400 };
    }
    if (rawDomain !== originHost) {
      return {
        ok: false,
        error: "domain_origin_mismatch",
        message: "供应商域名必须与上游 Origin 主机名完全一致",
        status: 400,
      };
    }
  }
  const domain = originHost;

  let baseUrl: string;
  if (input.baseUrl !== undefined) {
    const normalizedBase = normalizeSafeBaseUrl(input.baseUrl, normalizedOrigin);
    if (!normalizedBase) {
      return {
        ok: false,
        error: "invalid_base_url",
        message: "API Base URL 必须与 Origin 同源且为合法 https:// 路径",
        status: 400,
      };
    }
    baseUrl = normalizedBase;
  } else if (existing) {
    if (existing.origin === normalizedOrigin) {
      baseUrl = existing.baseUrl;
    } else {
      const existingPath = new URL(existing.baseUrl).pathname;
      baseUrl =
        normalizeSafeBaseUrl(`${normalizedOrigin}${existingPath}`, normalizedOrigin) ??
        `${normalizedOrigin}/v1`;
    }
  } else {
    baseUrl = `${normalizedOrigin}/v1`;
  }

  let adapter: DirectProviderAdapter = existing?.adapter ?? "new-api-rc45";
  if (input.adapter !== undefined) {
    if (typeof input.adapter !== "string") {
      return {
        ok: false,
        error: "invalid_adapter",
        message: "适配器仅支持 new-api-rc45 / new-api-cookie / one-api",
        status: 400,
      };
    }
    const rawAdapter = input.adapter.trim() as DirectProviderAdapter;
    if (!VALID_ADAPTERS.has(rawAdapter)) {
      return {
        ok: false,
        error: "invalid_adapter",
        message: "适配器仅支持 new-api-rc45 / new-api-cookie / one-api",
        status: 400,
      };
    }
    adapter = rawAdapter;
  }

  let status: DirectProviderStatus = existing?.status ?? "active";
  if (input.status !== undefined) {
    if (typeof input.status !== "string") {
      return { ok: false, error: "invalid_status", message: "渠道状态仅支持 active / pilot / paused", status: 400 };
    }
    const rawStatus = input.status.trim() as DirectProviderStatus;
    if (!VALID_STATUSES.has(rawStatus)) {
      return { ok: false, error: "invalid_status", message: "渠道状态仅支持 active / pilot / paused", status: 400 };
    }
    status = rawStatus;
  }

  let isSelfOperated: boolean;
  if (input.isSelfOperated !== undefined) {
    if (typeof input.isSelfOperated !== "boolean") {
      return {
        ok: false,
        error: "invalid_is_self_operated",
        message: "自营标识必须为布尔值（true/false）",
        status: 400,
      };
    }
    isSelfOperated = input.isSelfOperated;
  } else if (existing) {
    isSelfOperated = existing.isSelfOperated;
  } else {
    isSelfOperated = slug === DEFAULT_DIRECT_PROVIDER_SLUG;
  }

  let sortOrder = existing?.sortOrder ?? (slug === DEFAULT_DIRECT_PROVIDER_SLUG ? 1 : 100);
  if (input.sortOrder !== undefined && input.sortOrder !== null && input.sortOrder !== "") {
    const parsedSort = parseStrictIntegerInRange(input.sortOrder, -9999, 99999);
    if (parsedSort === null) {
      return { ok: false, error: "invalid_sort_order", message: "排序权重需为有效整数", status: 400 };
    }
    sortOrder = parsedSort;
  }

  let quotaPerCny = existing?.quotaPerCny ?? DEFAULT_QUOTA_PER_CNY;
  if (input.quotaPerCny !== undefined && input.quotaPerCny !== null && input.quotaPerCny !== "") {
    const parsedQuota = parseStrictIntegerInRange(input.quotaPerCny, 1, 100_000_000);
    if (parsedQuota === null) {
      return {
        ok: false,
        error: "invalid_quota_per_cny",
        message: "每元额度换算值需为 1–100000000 的正整数",
        status: 400,
      };
    }
    quotaPerCny = parsedQuota;
  }

  let registerUrl = existing?.registerUrl ?? "";
  if (input.registerUrl !== undefined) {
    if (input.registerUrl === null || (typeof input.registerUrl === "string" && input.registerUrl.trim() === "")) {
      registerUrl = "";
    } else {
      const safe = sanitizeRechargeChannelUrl(input.registerUrl);
      if (!safe) {
        return {
          ok: false,
          error: "invalid_register_url",
          message: "注册链接仅支持标准端口公网 https:// 地址",
          status: 400,
        };
      }
      registerUrl = safe;
    }
  }

  let walletUrl = existing?.walletUrl ?? "";
  if (input.walletUrl !== undefined) {
    if (input.walletUrl === null || (typeof input.walletUrl === "string" && input.walletUrl.trim() === "")) {
      walletUrl = "";
    } else {
      const safe = sanitizeRechargeChannelUrl(input.walletUrl);
      if (!safe) {
        return {
          ok: false,
          error: "invalid_wallet_url",
          message: "钱包链接仅支持标准端口公网 https:// 地址",
          status: 400,
        };
      }
      walletUrl = safe;
    }
  }

  let qqGroup = existing?.qqGroup ?? "";
  if (input.qqGroup !== undefined) {
    if (input.qqGroup === null) {
      qqGroup = "";
    } else if (typeof input.qqGroup !== "string") {
      return { ok: false, error: "invalid_qq_group", message: "QQ 群号必须为字符串", status: 400 };
    } else {
      qqGroup = sanitizeOptionalText(input.qqGroup, 32);
    }
  }

  let notes = existing?.notes ?? "";
  if (input.notes !== undefined) {
    if (input.notes === null) {
      notes = "";
    } else if (typeof input.notes !== "string") {
      return { ok: false, error: "invalid_notes", message: "备注必须为字符串", status: 400 };
    } else {
      notes = sanitizeOptionalText(input.notes, 400);
    }
  }

  let rechargeChannels: DirectRechargeChannel[];
  if (input.rechargeChannels !== undefined) {
    const channelsCheck = validateRechargeChannelsInput(input.rechargeChannels);
    if (!channelsCheck.ok) {
      return { ...channelsCheck, status: 400 };
    }
    rechargeChannels = channelsCheck.channels;
  } else if (existing) {
    rechargeChannels = existing.rechargeChannels.map((ch) => ({ ...ch }));
  } else {
    rechargeChannels = [];
  }

  const nowIso = new Date().toISOString();
  const channelsJson = JSON.stringify(rechargeChannels);

  try {
    await env.DB.prepare(
      `INSERT INTO direct_providers (
         slug, name, domain, origin, base_url, adapter, is_self_operated, status,
         sort_order, quota_per_cny, register_url, wallet_url, qq_group,
         recharge_channels_json, notes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         domain = excluded.domain,
         origin = excluded.origin,
         base_url = excluded.base_url,
         adapter = excluded.adapter,
         is_self_operated = excluded.is_self_operated,
         status = excluded.status,
         sort_order = excluded.sort_order,
         quota_per_cny = excluded.quota_per_cny,
         register_url = excluded.register_url,
         wallet_url = excluded.wallet_url,
         qq_group = excluded.qq_group,
         recharge_channels_json = excluded.recharge_channels_json,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
    )
      .bind(
        slug,
        name,
        domain,
        normalizedOrigin,
        baseUrl,
        adapter,
        isSelfOperated ? 1 : 0,
        status,
        sortOrder,
        quotaPerCny,
        registerUrl || null,
        walletUrl || null,
        qqGroup || null,
        channelsJson,
        notes || null,
        existing?.createdAt ?? nowIso,
        nowIso,
      )
      .run();
  } catch (err: unknown) {
    if (isMissingDirectProvidersTableError(err)) {
      return {
        ok: false,
        error: "migration_required",
        message: "direct_providers 数据表尚未迁移，请先执行 0015_direct_providers.sql",
        status: 503,
      };
    }
    return {
      ok: false,
      error: "provider_registry_unavailable",
      message: "供应商配置服务暂不可用，请稍后重试",
      status: 503,
    };
  }

  resetDirectProvidersCacheForTests();

  return {
    ok: true,
    provider: {
      slug,
      name,
      domain,
      origin: normalizedOrigin,
      baseUrl,
      adapter,
      isSelfOperated,
      status,
      sortOrder,
      quotaPerCny,
      registerUrl,
      walletUrl,
      qqGroup,
      rechargeChannels,
      notes,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    },
  };
}

export async function updateDirectProviderStatus(
  env: Env,
  rawSlug: string,
  rawStatus: unknown,
): Promise<
  | { ok: true; provider: DirectProviderConfig }
  | { ok: false; error: string; message: string; status?: 400 | 404 | 503 }
> {
  const slug = typeof rawSlug === "string" ? rawSlug.trim().toLowerCase() : "";
  if (!slug || !PROVIDER_SLUG_RE.test(slug)) {
    return { ok: false, error: "invalid_slug", message: "无效的渠道标识", status: 400 };
  }
  if (typeof rawStatus !== "string" || !VALID_STATUSES.has(rawStatus.trim() as DirectProviderStatus)) {
    return {
      ok: false,
      error: "invalid_status",
      message: "渠道状态仅支持 active / pilot / paused",
      status: 400,
    };
  }
  const status = rawStatus.trim() as DirectProviderStatus;

  if (!env.DB) {
    return { ok: false, error: "db_unavailable", message: "数据库暂不可用", status: 503 };
  }

  const nowIso = new Date().toISOString();
  try {
    const res = await env.DB.prepare(
      `UPDATE direct_providers
       SET status = ?, updated_at = ?
       WHERE slug = ?`,
    )
      .bind(status, nowIso, slug)
      .run();
    const changes = Number((res.meta as { changes?: unknown } | undefined)?.changes ?? 0);
    if (changes === 0) {
      return { ok: false, error: "provider_not_found", message: "未找到该直连供应商渠道", status: 404 };
    }

    const row = await env.DB.prepare(
      `SELECT slug, name, domain, origin, base_url, adapter, is_self_operated, status,
              sort_order, quota_per_cny, register_url, wallet_url, qq_group,
              recharge_channels_json, notes, created_at, updated_at
       FROM direct_providers
       WHERE slug = ?
       LIMIT 1`,
    )
      .bind(slug)
      .first<DirectProviderDbRow>();

    resetDirectProvidersCacheForTests();

    const mapped = row ? mapDbRowToProvider(row) : null;
    if (!mapped) {
      return { ok: false, error: "provider_not_found", message: "未找到该直连供应商渠道", status: 404 };
    }
    return { ok: true, provider: mapped };
  } catch (err: unknown) {
    if (isMissingDirectProvidersTableError(err)) {
      return {
        ok: false,
        error: "migration_required",
        message: "direct_providers 数据表尚未迁移，请先执行 0015_direct_providers.sql",
        status: 503,
      };
    }
    return {
      ok: false,
      error: "provider_registry_unavailable",
      message: "供应商配置服务暂不可用，请稍后重试",
      status: 503,
    };
  }
}

export async function deleteDirectProvider(
  env: Env,
  rawSlug: string,
): Promise<
  | { ok: true; slug: string; deleted: boolean }
  | { ok: false; error: string; message: string; status?: 400 | 503 }
> {
  const slug = typeof rawSlug === "string" ? rawSlug.trim().toLowerCase() : "";
  if (!slug || !PROVIDER_SLUG_RE.test(slug)) {
    return { ok: false, error: "invalid_slug", message: "无效的渠道标识", status: 400 };
  }
  if (slug === DEFAULT_DIRECT_PROVIDER_SLUG) {
    return {
      ok: false,
      error: "cannot_delete_default_provider",
      message: "默认自营主渠道 agentied 不可删除",
      status: 400,
    };
  }
  if (!env.DB) {
    return { ok: false, error: "db_unavailable", message: "数据库暂不可用", status: 503 };
  }

  try {
    const res = await env.DB.prepare("DELETE FROM direct_providers WHERE slug = ?").bind(slug).run();
    resetDirectProvidersCacheForTests();
    const changes = Number((res.meta as { changes?: unknown } | undefined)?.changes ?? 0);
    return { ok: true, slug, deleted: changes > 0 };
  } catch (err: unknown) {
    if (isMissingDirectProvidersTableError(err)) {
      return {
        ok: false,
        error: "migration_required",
        message: "direct_providers 数据表尚未迁移，请先执行 0015_direct_providers.sql",
        status: 503,
      };
    }
    return {
      ok: false,
      error: "provider_registry_unavailable",
      message: "供应商配置服务暂不可用，请稍后重试",
      status: 503,
    };
  }
}
