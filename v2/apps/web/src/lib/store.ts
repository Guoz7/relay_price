import { useSyncExternalStore } from "react";
import {
  authClearVault,
  authDeleteAccount,
  authLogin,
  authLogout,
  authMe,
  authRegister,
  authSyncVault,
  type AuthUserProfile,
  type AuthVaultBlob,
  getCachedReveal,
  isMaskedDomain,
  revealSite,
  type RevealSiteResponse,
} from "./api";
import {
  cacheVaultKeyInSession,
  clearVaultKeyFromSession,
  decryptVaultJson,
  deriveAuthProof,
  deriveVaultKey,
  encryptVaultJson,
  generateSaltHex,
  loadVaultKeyFromSession,
} from "./vaultCrypto";
import type { E2eeSitePayload } from "./e2eeCloudVault";
import type { PreferredClientId } from "./clientConfigTemplates";

export interface VaultTestSnapshot {
  ok: boolean;
  elapsedMs: number;
  httpStatus: number;
  model: string;
  returnedModel?: string | null;
  error?: string;
  testedAt: string;
}

export type SiteUsageStatus = "using" | "registered" | "testing" | "paused";
export type SiteLoginMethod = "email" | "github" | "linuxdo" | "google" | "wechat" | "other";

export interface VaultKeyItem {
  id: string;
  label: string;
  apiKey: string;
  groupName?: string;
  model?: string;
  protocol?: "openai" | "anthropic";
  lastTest?: VaultTestSnapshot | null;
  createdAt: string;
}

export interface UnifiedRegProfile {
  email: string;
  username: string;
  masterPassword: string;
  perSiteDerived: boolean;
}

export interface VaultGroupItem {
  name: string;
  ratio?: number | null;
  desc?: string;
}

export interface VaultEntry {
  domain: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  note: string;
  model?: string;
  protocol?: "openai" | "anthropic";
  tag?: string;
  status?: SiteUsageStatus;
  accountEmail?: string;
  accountUsername?: string;
  loginMethod?: SiteLoginMethod;
  accountSecret?: string;
  balanceNote?: string;
  usableGroups?: VaultGroupItem[];
  keys?: VaultKeyItem[];
  lastTest?: VaultTestSnapshot | null;
  detachUnified?: boolean;
  checkinSupported?: boolean;
  lastCheckinDate?: string;
  savedAt: string;
}

export function getLocalDateStr(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export type VaultItem = VaultEntry;

export type ShowcaseStyle = "frame" | "raw-badge" | "multi-stitch";

export interface RealShowcaseRequest {
  sites: Array<{ domain: string; name: string }>;
  initialImage?: string | null;
  style?: ShowcaseStyle;
  caption?: string;
}

export interface MonitorEvent {
  id: string;
  domain: string;
  name: string;
  kind: "browse" | "ping" | "key_test" | "intel";
  ok: boolean;
  ms: number;
  detail: string;
  ts: string;
}

export interface WorkspaceQuoteContext {
  modelSlug?: string;
  displayName?: string;
  rawModel?: string;
  groupName?: string;
  groupRatio?: number | null;
  protocol?: "openai" | "anthropic";
  billingMode?: "token" | "call" | "free";
  inputCny?: number | null;
  outputCny?: number | null;
  cacheCny?: number | null;
  callCny?: number | null;
  monthlyCny?: number | null;
  savingsPct?: number | null;
  topupPrice?: number | null;
  minTopupCny?: number | null;
  rateEvidence?: string | null;
  probedTtftMs?: number | null;
  probedTps?: number | null;
}

export interface OpenSiteTab {
  domain: string;
  name: string;
  siteToken?: string;
  goUrl?: string;
  goRegisterUrl?: string;
  goTokenUrl?: string;
  revealedAt?: number;
  revealing?: boolean;
  revealError?: string;
  paused?: boolean;
  addedAt: number;
  quoteContext?: WorkspaceQuoteContext;
}

export type WorkspaceLayout = "single" | "split2" | "grid4";

export interface LocalCapture {
  id: string;
  domain: string;
  name: string;
  category: string;
  dataUrl: string;
  walletRedacted: boolean;
  createdAt: string;
}

export type PendingAuthAction =
  | {
      kind: "keyTester";
      domain: string;
      name: string;
      baseUrl?: string;
      model?: string;
      rawModel?: string;
      group?: string;
      protocol?: "openai" | "anthropic";
    }
  | { kind: "miniBrowser"; domain: string; name: string; siteToken?: string; quoteContext?: WorkspaceQuoteContext }
  | { kind: "compare"; domain: string }
  | {
      kind: "vaultSave";
      domain: string;
      name: string;
      siteToken?: string;
      baseUrl?: string;
      model?: string;
      group?: string;
    };

export type SyncStatus = "idle" | "syncing" | "synced" | "locked" | "error";

interface AppLocalState {
  compare: string[];
  vault: VaultEntry[];
  vaultOwner: string | null;
  unifiedProfile: UnifiedRegProfile;
  monitorLog: MonitorEvent[];
  workspaceTabs: OpenSiteTab[];
  workspaceActive: string | null;
  workspaceOpen: boolean;
  workspaceLayout: WorkspaceLayout;
  localCaptures: LocalCapture[];
  keyTester: {
    domain: string;
    name: string;
    baseUrl?: string;
    siteToken?: string;
    model?: string;
    rawModel?: string;
    group?: string;
    protocol?: "openai" | "anthropic";
    revealing?: boolean;
    revealError?: string;
  } | null;
  pendingAuthAction: PendingAuthAction | null;
  realShowcase: RealShowcaseRequest | null;
  cmdOpen: boolean;
  companionExtVersion: string | null;
  extInstallModalOpen: boolean;
  siteTokenMap: Record<string, string>;
  authUser: AuthUserProfile | null;
  authToken: string | null;
  authUnlocked: boolean;
  authModalOpen: boolean;
  authGateReason: string | null;
  authModalDefaultTab: "login" | "register";
  unfilteredMode: boolean;
  inquiryModalOpen: boolean;
  inquiryModalTab: "enterprise" | "business" | "whitelist";
  inquiryModalContext: string | null;
  inquiryModalBudgetTier: "standard" | "quarter" | "custom" | null;
  configModalOpen: boolean;
  configModalSite: {
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    rawModel?: string;
    group?: string;
    protocol?: "openai" | "anthropic";
    client?: PreferredClientId;
  } | null;
  preferredClient: PreferredClientId | null;
  syncStatus: SyncStatus;
  syncError: string | null;
}

/** Resolves whether a market/detail site is already saved in the user's vault (handles masked domains via siteTokenMap). */
export function isSiteSavedInVault(
  vault: VaultEntry[],
  siteTokenMap: Record<string, string>,
  domain?: string | null,
  siteToken?: string | null,
): boolean {
  if (!vault || vault.length === 0) return false;
  const targets = new Set<string>();
  if (domain) {
    const d = domain.trim().toLowerCase();
    if (d && !isOpaqueOrMaskedSiteId(d)) targets.add(d);
    if (d && siteTokenMap[d]) targets.add(siteTokenMap[d]!.trim().toLowerCase());
  }
  if (siteToken) {
    const tok = siteToken.trim().toLowerCase();
    if (tok && siteTokenMap[tok]) targets.add(siteTokenMap[tok]!.trim().toLowerCase());
  }
  if (targets.size === 0) return false;
  return vault.some((v) => v.domain && targets.has(v.domain.trim().toLowerCase()));
}

const LS_CMP = "rc_v2_cmp";
const LS_VAULT = "rc_v2_vault";
const LS_VAULT_OWNER = "rc_v2_vault_owner";
const LS_LOCAL_COPY = "rc_v2_vault_local_cipher";
const SS_KEY_OWNER = "rc_v2_vault_key_owner";
const LS_UNIFIED = "rc_v2_unified_profile";
const LS_MON = "rc_v2_monitor";
const LS_CAPS = "rc_v2_captures";
const LS_TOKEN = "rc_v2_auth_token";
const LS_USER = "rc_v2_auth_user";
const LS_PREF_CLIENT = "rc_v2_preferred_client";

const DEFAULT_UNIFIED: UnifiedRegProfile = {
  email: "",
  username: "",
  masterPassword: "",
  perSiteDerived: false,
};

/**
 * Computes the password to use for a specific relay domain:
 * - When perSiteDerived is false: returns the exact unified password.
 * - When perSiteDerived is true: deterministically derives a 14-char strong password per domain
 *   (anti-credential-stuffing while always reproducible and managed by RelayPrice).
 */
export function resolveManagedSitePassword(profile: UnifiedRegProfile | null | undefined, domain: string): string {
  const base = (typeof profile?.masterPassword === "string" ? profile.masterPassword : "").trim();
  if (!base) return "";
  if (!profile?.perSiteDerived) return base;
  const seed = `${base}::${String(domain ?? "").trim().toLowerCase()}::rp_site_v1`;
  // Deterministic non-empty mixing hash (FNV-1a 64-bit split across two lanes -> 14 chars mixed charset)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((ch + i * 31) & 0xff), 0x85ebca6b) >>> 0;
  }
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  let s = "";
  let x = h1;
  let y = h2;
  for (let i = 0; i < 10; i++) {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
    y = Math.imul(y ^ (y >>> 13), 0x297a2d39) >>> 0;
    const v = (x ^ y) >>> 0;
    s += all[v % all.length]!;
  }
  return `Rp${upper[(h1 >>> 0) % upper.length]}${lower[(h2 >>> 0) % lower.length]}${digits[((h1 ^ h2) >>> 0) % digits.length]}${s}!`;
}

function readLs<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Ensures primary apiKey and keys[] array are always consistent and backwards-compatible */
export function normalizeVaultEntry(raw: VaultEntry): VaultEntry {
  const rawDomain = typeof raw?.domain === "string" ? raw.domain.trim().toLowerCase() : "";
  const rawName = (typeof raw?.name === "string" ? raw.name : rawDomain).trim() || rawDomain;
  const rawBase = (typeof raw?.baseUrl === "string" && raw.baseUrl.trim()) || (rawDomain ? `https://${rawDomain}` : "");
  const rawModel = typeof raw?.model === "string" ? raw.model : "";
  const keys: VaultKeyItem[] = Array.isArray(raw?.keys)
    ? raw.keys
        .filter((k) => k && typeof k.apiKey === "string")
        .map((k, idx) => ({
          id: k.id || `k-${idx}-${Date.now()}`,
          label: k.label || (idx === 0 ? "默认 Key" : `备用 Key #${idx + 1}`),
          apiKey: k.apiKey.trim(),
          groupName: typeof k.groupName === "string" ? k.groupName : "",
          model: (typeof k.model === "string" && k.model) || rawModel || "claude-sonnet-5-5",
          protocol: k.protocol === "anthropic" ? "anthropic" : "openai",
          lastTest: k.lastTest ?? null,
          createdAt: k.createdAt || raw?.savedAt || new Date().toISOString(),
        }))
    : [];

  const primaryTrimmed = (typeof raw?.apiKey === "string" ? raw.apiKey : "").trim();
  if (keys.length === 0 && primaryTrimmed) {
    keys.push({
      id: "k-primary",
      label: raw?.tag ? `${raw.tag} Key` : "默认 Key",
      apiKey: primaryTrimmed,
      groupName: "",
      model: rawModel || "claude-sonnet-5-5",
      protocol: raw?.protocol === "anthropic" ? "anthropic" : "openai",
      lastTest: raw?.lastTest ?? null,
      createdAt: raw?.savedAt || new Date().toISOString(),
    });
  } else if (keys.length > 0 && primaryTrimmed && !keys.some((k) => k.apiKey === primaryTrimmed)) {
    keys.unshift({
      id: `k-${Date.now()}`,
      label: "默认 Key",
      apiKey: primaryTrimmed,
      groupName: "",
      model: rawModel || "claude-sonnet-5-5",
      protocol: raw?.protocol === "anthropic" ? "anthropic" : "openai",
      lastTest: raw?.lastTest ?? null,
      createdAt: raw?.savedAt || new Date().toISOString(),
    });
  }

  const usableGroups = Array.isArray(raw?.usableGroups)
    ? raw.usableGroups
        .filter((g) => g && typeof g.name === "string" && g.name.trim())
        .map((g) => ({
          name: g.name.trim(),
          ratio: typeof g.ratio === "number" && Number.isFinite(g.ratio) ? g.ratio : null,
          desc: typeof g.desc === "string" ? g.desc : "",
        }))
    : undefined;

  const head = keys[0];
  return {
    ...raw,
    domain: rawDomain,
    name: rawName,
    baseUrl: rawBase,
    usableGroups,
    apiKey: head?.apiKey ?? primaryTrimmed,
    model: head?.model ?? (rawModel || "claude-sonnet-5-5"),
    protocol: head?.protocol ?? (raw?.protocol === "anthropic" ? "anthropic" : "openai"),
    lastTest: head?.lastTest ?? raw?.lastTest ?? null,
    status: raw?.status ?? (head?.apiKey || primaryTrimmed ? "using" : "registered"),
    loginMethod: raw?.loginMethod ?? "email",
    keys,
    savedAt: raw?.savedAt || new Date().toISOString(),
  };
}

let activeVaultCryptoKey: CryptoKey | null = null;
let sessionGeneration = 0;
let storageChangedInAnotherTab = false;
const mirrorErrors = new Map<string, string>();
let pendingCloudCipher: { cipher: string; iv: string } | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
const perDomainSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function sanitizeUnifiedProfile(raw: Partial<UnifiedRegProfile> | null | undefined): UnifiedRegProfile {
  return {
    email: typeof raw?.email === "string" ? raw.email : "",
    username: typeof raw?.username === "string" ? raw.username : "",
    masterPassword: typeof raw?.masterPassword === "string" ? raw.masterPassword : "",
    perSiteDerived: Boolean(raw?.perSiteDerived),
  };
}

const storedUser = readLs<AuthUserProfile | null>(LS_USER, null);
const storedOwner = readLs<string | null>(LS_VAULT_OWNER, null) ?? storedUser?.username;
let state: AppLocalState = {
  vaultOwner: typeof storedOwner === "string" ? storedOwner.trim().toLowerCase() || null : null,
  compare: (() => {
    const raw = readLs<unknown>(LS_CMP, []);
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  })(),
  vault: (() => {
    const raw = readLs<unknown>(LS_VAULT, []);
    return Array.isArray(raw) ? raw.filter((x): x is VaultEntry => Boolean(x && typeof x === "object")).map(normalizeVaultEntry) : [];
  })(),
  unifiedProfile: sanitizeUnifiedProfile(readLs<Partial<UnifiedRegProfile>>(LS_UNIFIED, {})),
  monitorLog: (() => {
    const raw = readLs<unknown>(LS_MON, []);
    return Array.isArray(raw) ? (raw as MonitorEvent[]) : [];
  })(),
  workspaceTabs: [],
  workspaceActive: null,
  workspaceOpen: false,
  workspaceLayout: "single",
  localCaptures: readLs<LocalCapture[]>(LS_CAPS, []),
  keyTester: null,
  pendingAuthAction: null,
  realShowcase: null,
  cmdOpen: false,
  companionExtVersion: null,
  extInstallModalOpen: false,
  siteTokenMap: {},
  authUser: storedUser,
  authToken: (() => {
    try {
      return localStorage.getItem(LS_TOKEN);
    } catch {
      return null;
    }
  })(),
  authUnlocked: false,
  authModalOpen: false,
  authGateReason: null,
  authModalDefaultTab: "login",
  unfilteredMode: (() => {
    try {
      return sessionStorage.getItem("rc_v2_unfiltered") === "1";
    } catch {
      return false;
    }
  })(),
  inquiryModalOpen: false,
  inquiryModalTab: "enterprise",
  inquiryModalContext: null,
  inquiryModalBudgetTier: null,
  configModalOpen: false,
  configModalSite: null,
  preferredClient: (() => {
    try {
      const v = localStorage.getItem(LS_PREF_CLIENT);
      return v === "claude_code" || v === "codex" || v === "cursor" || v === "sdk" ? v : null;
    } catch {
      return null;
    }
  })(),
  syncStatus: "idle",
  syncError: null,
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

function persist() {
  if (storageChangedInAnotherTab) return;
  try {
    // Ownership survives lock, token expiry and explicit unbinding. Only a never-bound
    // local vault uses the original offline storage mode.
    const hidePlaintextOnDisk = Boolean(state.vaultOwner || state.authToken);
    const vaultForDisk = hidePlaintextOnDisk
      ? state.vault.slice(0, 100).map((v) => ({
          ...v,
          apiKey: "",
          accountSecret: "",
          keys: (v.keys ?? []).map((k) => ({ ...k, apiKey: "" })),
        }))
      : state.vault.slice(0, 100);
    const unifiedForDisk = hidePlaintextOnDisk
      ? { ...state.unifiedProfile, masterPassword: "" }
      : state.unifiedProfile;
    if (state.vaultOwner) localStorage.setItem(LS_VAULT_OWNER, JSON.stringify(state.vaultOwner));
    else localStorage.removeItem(LS_VAULT_OWNER);
    localStorage.setItem(LS_VAULT, JSON.stringify(vaultForDisk));
    localStorage.setItem(LS_UNIFIED, JSON.stringify(unifiedForDisk));
    if (state.authToken) localStorage.setItem(LS_TOKEN, state.authToken);
    else localStorage.removeItem(LS_TOKEN);
    if (state.authUser) localStorage.setItem(LS_USER, JSON.stringify(state.authUser));
    else localStorage.removeItem(LS_USER);
    localStorage.setItem(LS_CMP, JSON.stringify(state.compare.slice(0, 4)));
    localStorage.setItem(LS_MON, JSON.stringify(state.monitorLog.slice(0, 80)));
    localStorage.setItem(LS_CAPS, JSON.stringify(state.localCaptures.slice(0, 12)));
  } catch {
    // ignore private mode / storage quota errors
  }
}

function mergeVaultEntries(localList: VaultEntry[], cloudList: VaultEntry[]): VaultEntry[] {
  const byDom = new Map<string, VaultEntry>();
  for (const item of cloudList) {
    if (item && typeof item.domain === "string" && item.domain.includes(".")) {
      const n = normalizeVaultEntry(item);
      byDom.set(n.domain, n);
    }
  }
  for (const item of localList) {
    if (!item || typeof item.domain !== "string" || !item.domain.includes(".")) continue;
    const n = normalizeVaultEntry(item);
    const existing = byDom.get(n.domain);
    if (!existing) {
      byDom.set(n.domain, n);
    } else {
      const localTs = Date.parse(n.savedAt || "") || 0;
      const cloudTs = Date.parse(existing.savedAt || "") || 0;
      const primary = localTs >= cloudTs ? n : existing;
      const secondary = localTs >= cloudTs ? existing : n;
      // Merge unique keys from both sides so no key is ever accidentally dropped
      const keySet = new Map<string, VaultKeyItem>();
      for (const k of [...(primary.keys || []), ...(secondary.keys || [])]) {
        if (k.apiKey && !keySet.has(k.apiKey)) keySet.set(k.apiKey, k);
      }
      const primaryCleared =
        primary.detachUnified === true &&
        !primary.accountEmail &&
        !primary.accountUsername &&
        !primary.accountSecret;
      byDom.set(
        n.domain,
        normalizeVaultEntry({
          ...secondary,
          ...primary,
          accountEmail: primaryCleared ? "" : primary.accountEmail || secondary.accountEmail,
          accountUsername: primaryCleared ? "" : primary.accountUsername || secondary.accountUsername,
          accountSecret: primaryCleared ? "" : primary.accountSecret || secondary.accountSecret,
          balanceNote: primary.balanceNote || secondary.balanceNote,
          note: primary.note || secondary.note,
          detachUnified: primary.detachUnified ?? secondary.detachUnified,
          checkinSupported: primary.checkinSupported ?? secondary.checkinSupported,
          lastCheckinDate:
            primary.lastCheckinDate && secondary.lastCheckinDate
              ? primary.lastCheckinDate >= secondary.lastCheckinDate
                ? primary.lastCheckinDate
                : secondary.lastCheckinDate
              : primary.lastCheckinDate || secondary.lastCheckinDate,
          keys: Array.from(keySet.values()),
        }),
      );
    }
  }
  return Array.from(byDom.values())
    .sort((a, b) => (Date.parse(b.savedAt || "") || 0) - (Date.parse(a.savedAt || "") || 0))
    .slice(0, 100);
}

function scheduleCloudSync() {
  if (!state.authToken || !state.authUser || !activeVaultCryptoKey) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void appStore.syncCloudVaultNow();
  }, 750);
}

// The interactive bundle helper intentionally swallows errors and falls back to
// the admin vault. A read-before-write must never cross that boundary.
async function readMirror(url: string, token: string, key: CryptoKey): Promise<E2eeSitePayload | null> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("mirror_read_failed");
  const doc = await response.json() as { ok?: boolean; item?: { cipher: string; iv: string } | null };
  if (doc?.ok !== true) throw new Error("invalid_mirror_response");
  if (doc.item === null) return null;
  if (!doc.item?.cipher || !doc.item.iv) throw new Error("invalid_mirror_cipher");
  const payload = await decryptVaultJson<E2eeSitePayload>(key, doc.item.cipher, doc.item.iv);
  if (!payload?.domain || (payload.cookies != null && !Array.isArray(payload.cookies))) {
    throw new Error("invalid_mirror_payload");
  }
  return payload;
}

/**
 * Debounced per-domain E2EE mirror sync into `vault_site_items`.
 * Always fetches existing cloud bundle first to preserve any stored session cookies.
 * Fire-and-forget: never blocks UI or throws.
 */
function schedulePerDomainE2eeMirror(domain: string) {
  const dom = domain.trim().toLowerCase();
  if (!dom || !dom.includes(".") || isMaskedDomain(dom) || dom.startsWith("rp_")) return;
  if (!state.authToken || !state.authUnlocked) return;

  const prevTimer = perDomainSyncTimers.get(dom);
  if (prevTimer) clearTimeout(prevTimer);

  const timer = setTimeout(() => {
    perDomainSyncTimers.delete(dom);
    const token = state.authToken;
    const key = activeVaultCryptoKey;
    if (!token || !key || !state.authUnlocked || state.vaultOwner !== state.authUser?.username) return;
    const entry = state.vault.find((x) => x.domain === dom);
    if (!entry) return;

    const prof = state.unifiedProfile;
    const isDetached = entry.detachUnified === true;
    const email = (entry.accountEmail || (!isDetached ? prof.email : "") || "").trim();
    const username = (entry.accountUsername || (!isDetached ? prof.username : "") || "").trim();
    const password = (
      entry.accountSecret ||
      (!isDetached ? resolveManagedSitePassword(prof, dom) : "") ||
      ""
    ).trim();
    const keys = (entry.keys ?? [])
      .filter((k) => Boolean(k?.apiKey?.trim()))
      .map((k) => ({
        label: k.label,
        apiKey: k.apiKey.trim(),
        groupName: k.groupName || "",
      }));
    const apiKey = (entry.apiKey || keys[0]?.apiKey || "").trim();
    const notes = (entry.note || "").trim();

    void (async () => {
      const url = `${import.meta.env.VITE_API_BASE || "/api/v1"}/auth/vault/site/${encodeURIComponent(dom)}`;
      const current = () => state.authToken === token && activeVaultCryptoKey === key &&
        state.vault.includes(entry) && state.unifiedProfile === prof;
      let writing = false;
      try {
        const existing = await readMirror(url, token, key);
        if (!current()) return;
        if (existing && existing.domain !== dom) throw new Error("mirror_domain_mismatch");
        const encrypted = await encryptVaultJson(key, {
          ...existing, domain: dom, username, email, password, apiKey, keys, notes,
          updatedAt: new Date().toISOString(),
        });
        if (!current()) return;
        writing = true;
        const response = await fetch(url, {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            ...encrypted, hasCookies: Boolean(existing?.cookies?.length), hasKey: Boolean(apiKey || keys.length),
          }),
        });
        if (!response.ok || !(await response.json()).ok) throw new Error("mirror_write_failed");
        if (!current()) return;
        const previous = mirrorErrors.get(dom);
        mirrorErrors.delete(dom);
        if (previous && state.syncError === previous) {
          const remaining = mirrorErrors.values().next().value ?? null;
          state = { ...state, syncStatus: remaining ? "error" : "idle", syncError: remaining };
          emit();
        }
      } catch {
        if (!current()) return;
        const message = writing ? `${dom} 单站镜像写入失败，请重试` : `${dom} 单站镜像读取或解密失败，已停止覆盖，请重试`;
        mirrorErrors.set(dom, message);
        state = { ...state, syncStatus: "error", syncError: message };
        emit();
      }
    })();
  }, 900);

  perDomainSyncTimers.set(dom, timer);
}

function clearSyncTimers() {
  mirrorErrors.clear();
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  for (const t of perDomainSyncTimers.values()) clearTimeout(t);
  perDomainSyncTimers.clear();
}

function resetAuthSessionState(clearLocal: boolean, clearDisk = true) {
  sessionGeneration++;
  clearSyncTimers();
  activeVaultCryptoKey = null;
  pendingCloudCipher = null;
  clearVaultKeyFromSession();
  try {
    sessionStorage.removeItem(SS_KEY_OWNER);
    sessionStorage.removeItem("rc_v2_unfiltered");
  } catch { /* unavailable storage */ }
  state = {
    ...state,
    vaultOwner: clearLocal ? null : state.vaultOwner ?? state.authUser?.username ?? "unknown-local",
    vault: clearLocal ? [] : state.vault,
    unifiedProfile: clearLocal ? { ...DEFAULT_UNIFIED } : state.unifiedProfile,
    monitorLog: clearLocal ? [] : state.monitorLog,
    localCaptures: clearLocal ? [] : state.localCaptures,
    compare: clearLocal ? [] : state.compare,
    authToken: null,
    authUser: null,
    authUnlocked: false,
    syncStatus: "idle",
    syncError: null,
    authModalOpen: false,
    unfilteredMode: false,
    pendingAuthAction: null,
    keyTester: null,
    configModalSite: null,
    configModalOpen: false,
    workspaceTabs: [],
    workspaceOpen: false,
    workspaceActive: null,
    siteTokenMap: {},
    realShowcase: null,
  };
  if (clearDisk) {
    // Remove the session first, even if subsequent storage writes hit quota.
    const remove = [LS_TOKEN, LS_USER, LS_VAULT, LS_UNIFIED];
    if (clearLocal) remove.push(LS_VAULT_OWNER, LS_LOCAL_COPY, LS_MON, LS_CAPS, LS_CMP, "rc_v2_compare");
    for (const key of remove) {
      try { localStorage.removeItem(key); } catch { /* unavailable storage */ }
    }
    if (!clearLocal) persist();
  }
  emit();
}

// A different tab signed out or switched accounts. Never re-persist stale data
// over the new tab's storage, even on the next unrelated UI update.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || (event.key === LS_TOKEN && event.newValue !== state.authToken)) {
      storageChangedInAnotherTab = Boolean(event.newValue);
      resetAuthSessionState(true, false);
    }
  });
}

type VaultContents = { entries?: VaultEntry[]; unifiedProfile?: Partial<UnifiedRegProfile> };
type LocalCopy = { owner: string; salt: string; cipher: string; iv: string };

function localForUser(username: string, registering = false) {
  const sameOwner = !state.vaultOwner || (!registering && state.vaultOwner === username);
  return sameOwner ? { vault: state.vault, unifiedProfile: state.unifiedProfile } : {
    vault: [], unifiedProfile: { ...DEFAULT_UNIFIED }, monitorLog: [], localCaptures: [],
    keyTester: null, configModalSite: null, configModalOpen: false, realShowcase: null,
    workspaceTabs: [], workspaceActive: null, workspaceOpen: false, siteTokenMap: {},
  };
}

function mergedVault(username: string, cloud: VaultContents, copy?: VaultContents) {
  const local = localForUser(username);
  const entries = Array.isArray(cloud.entries) ? cloud.entries : [];
  const saved = copy?.unifiedProfile;
  const remote = cloud.unifiedProfile;
  const profile = local.unifiedProfile;
  return {
    ...local,
    vaultOwner: username,
    vault: mergeVaultEntries(local.vault, copy?.entries ? mergeVaultEntries(copy.entries, entries) : entries),
    unifiedProfile: {
      email: profile.email || saved?.email || remote?.email || "",
      username: profile.username || saved?.username || remote?.username || "",
      masterPassword: profile.masterPassword || saved?.masterPassword || remote?.masterPassword || "",
      perSiteDerived: saved?.perSiteDerived ?? remote?.perSiteDerived ?? profile.perSiteDerived,
    },
  };
}

async function readCloudVault(key: CryptoKey, blob: Pick<AuthVaultBlob, "cipher" | "iv">): Promise<VaultContents> {
  if (!blob.cipher && !blob.iv) return {};
  if (!blob.cipher || !blob.iv) throw new Error("云端保险箱密文不完整");
  return decryptVaultJson<VaultContents>(key, blob.cipher, blob.iv);
}

function assertCurrentSession(generation: number) {
  if (generation !== sessionGeneration) throw new Error("登录状态已变化，请重新操作");
}

async function activateVault(generation: number, key: CryptoKey, user: AuthUserProfile) {
  assertCurrentSession(generation);
  clearSyncTimers();
  activeVaultCryptoKey = null;
  clearVaultKeyFromSession();
  await cacheVaultKeyInSession(key);
  if (generation !== sessionGeneration) {
    clearVaultKeyFromSession();
    assertCurrentSession(generation);
  }
  try { sessionStorage.setItem(SS_KEY_OWNER, user.vaultSalt); } catch { /* memory only */ }
  storageChangedInAnotherTab = false;
  activeVaultCryptoKey = key;
  pendingCloudCipher = null;
}

function normalizeSiteId(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("rp_") ? trimmed : trimmed.toLowerCase();
}

function isOpaqueOrMaskedSiteId(raw: string): boolean {
  const s = raw.trim();
  return s.startsWith("rp_") || isMaskedDomain(s);
}

function isValidSiteInput(raw: string): boolean {
  const s = raw.trim();
  return Boolean(s && (s.startsWith("rp_") || s.includes(".")));
}

function sanitizeBaseUrl(baseUrl: string | undefined, resolvedDomain: string): string | undefined {
  if (!baseUrl) return undefined;
  const trimmed = baseUrl.trim();
  if (!trimmed || trimmed.includes("*") || /\brp_/.test(trimmed)) {
    return !isOpaqueOrMaskedSiteId(resolvedDomain) ? `https://${resolvedDomain}` : undefined;
  }
  return trimmed;
}

function resolveSiteTargetSync(
  rawDomainOrToken: string,
  explicitSiteToken?: string,
): {
  domain: string;
  siteToken?: string;
  cached: RevealSiteResponse | null;
  needsReveal: boolean;
} {
  const normDom = normalizeSiteId(rawDomainOrToken);
  const cleanTok = explicitSiteToken?.trim() || (normDom.startsWith("rp_") ? normDom : undefined);

  if (normDom && !isOpaqueOrMaskedSiteId(normDom)) {
    const cached = getCachedReveal(cleanTok || normDom) || getCachedReveal(normDom);
    return {
      domain: normDom,
      siteToken: cleanTok || cached?.siteToken,
      cached,
      needsReveal: false,
    };
  }

  const lookupKeys = [cleanTok, normDom].filter((k): k is string => Boolean(k));
  for (const key of lookupKeys) {
    const cached = getCachedReveal(key);
    if (cached?.domain && !isOpaqueOrMaskedSiteId(cached.domain)) {
      return {
        domain: cached.domain.trim().toLowerCase(),
        siteToken: cached.siteToken || cleanTok,
        cached,
        needsReveal: false,
      };
    }
    const mapped = state.siteTokenMap[key];
    if (mapped && !isOpaqueOrMaskedSiteId(mapped)) {
      return {
        domain: mapped,
        siteToken: cleanTok,
        cached: getCachedReveal(mapped),
        needsReveal: false,
      };
    }
  }

  const fallbackId = cleanTok || normDom;
  return {
    domain: fallbackId,
    siteToken: cleanTok,
    cached: null,
    needsReveal: Boolean(fallbackId),
  };
}

const inflightReveals = new Map<string, Promise<RevealSiteResponse | null>>();

function applyRevealToPendingState(lookupKey: string, res: RevealSiteResponse) {
  const realDom = res.domain.trim().toLowerCase();
  const nextMap: Record<string, string> = { ...state.siteTokenMap };
  if (realDom && !isOpaqueOrMaskedSiteId(realDom)) {
    nextMap[lookupKey] = realDom;
    if (res.siteToken) nextMap[res.siteToken] = realDom;
  }
  const now = Date.now();

  let changed = false;
  const seen = new Set<string>();
  const nextTabs: OpenSiteTab[] = [];
  for (const t of state.workspaceTabs) {
    const matches =
      t.domain === lookupKey || t.siteToken === lookupKey || (res.siteToken && t.siteToken === res.siteToken);
    if (matches) {
      changed = true;
      if (!seen.has(realDom)) {
        seen.add(realDom);
        nextTabs.push({
          ...t,
          domain: realDom,
          name: t.name === lookupKey || isOpaqueOrMaskedSiteId(t.name) ? realDom : t.name,
          siteToken: res.siteToken || t.siteToken || (lookupKey.startsWith("rp_") ? lookupKey : undefined),
          goUrl: res.goUrl,
          goRegisterUrl: res.goRegisterUrl,
          goTokenUrl: res.goTokenUrl,
          revealedAt: now,
          revealing: false,
          revealError: undefined,
        });
      }
    } else if (!seen.has(t.domain)) {
      seen.add(t.domain);
      nextTabs.push(t);
    }
  }

  let nextActive = state.workspaceActive;
  if (nextActive === lookupKey) {
    nextActive = realDom;
    changed = true;
  }

  let nextKeyTester = state.keyTester;
  if (
    nextKeyTester &&
    (nextKeyTester.domain === lookupKey ||
      nextKeyTester.siteToken === lookupKey ||
      (res.siteToken && nextKeyTester.siteToken === res.siteToken))
  ) {
    nextKeyTester = {
      ...nextKeyTester,
      domain: realDom,
      name: nextKeyTester.name === lookupKey || isOpaqueOrMaskedSiteId(nextKeyTester.name) ? realDom : nextKeyTester.name,
      baseUrl: res.baseUrl || `https://${realDom}`,
      siteToken: res.siteToken || nextKeyTester.siteToken,
      revealing: false,
      revealError: undefined,
    };
    changed = true;
  }

  let nextShowcase = state.realShowcase;
  if (nextShowcase && nextShowcase.sites.some((s) => s.domain === lookupKey)) {
    nextShowcase = {
      ...nextShowcase,
      sites: nextShowcase.sites.map((s) =>
        s.domain === lookupKey
          ? {
              domain: realDom,
              name: s.name === lookupKey || isOpaqueOrMaskedSiteId(s.name) ? realDom : s.name,
            }
          : s,
      ),
    };
    changed = true;
  }

  state = {
    ...state,
    siteTokenMap: nextMap,
    workspaceTabs: changed ? nextTabs : state.workspaceTabs,
    workspaceActive: nextActive,
    keyTester: nextKeyTester,
    realShowcase: nextShowcase,
  };
  emit();
}

function applyRevealErrorToPendingState(lookupKey: string, errMsg: string) {
  let changed = false;
  const nextTabs = state.workspaceTabs.map((t) => {
    if (t.domain === lookupKey || t.siteToken === lookupKey) {
      changed = true;
      return { ...t, revealing: false, revealError: errMsg };
    }
    return t;
  });
  let nextKeyTester = state.keyTester;
  if (nextKeyTester && (nextKeyTester.domain === lookupKey || nextKeyTester.siteToken === lookupKey)) {
    nextKeyTester = { ...nextKeyTester, revealing: false, revealError: errMsg };
    changed = true;
  }
  if (changed) {
    state = { ...state, workspaceTabs: nextTabs, keyTester: nextKeyTester };
    emit();
  }
}

function triggerBackgroundReveal(lookupKey: string) {
  const cleanKey = normalizeSiteId(lookupKey);
  if (!cleanKey || !isOpaqueOrMaskedSiteId(cleanKey)) return;
  if (inflightReveals.has(cleanKey)) return;
  const p = revealSite(cleanKey, "open_window")
    .then((res) => {
      applyRevealToPendingState(cleanKey, res);
      return res;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "安全解锁站点地址失败";
      applyRevealErrorToPendingState(cleanKey, msg);
      return null;
    })
    .finally(() => {
      inflightReveals.delete(cleanKey);
    });
  inflightReveals.set(cleanKey, p);
}

function upsertWorkspaceTabAndOpen(
  rawDomainOrToken: string,
  name: string,
  opts: { focus: boolean; open: boolean; unpause: boolean; siteToken?: string; quoteContext?: WorkspaceQuoteContext },
) {
  const resolved = resolveSiteTargetSync(rawDomainOrToken, opts.siteToken);
  if (!resolved.domain || !isValidSiteInput(resolved.domain)) return;

  const nextTokenMap =
    !resolved.needsReveal && resolved.siteToken && !isOpaqueOrMaskedSiteId(resolved.domain)
      ? { ...state.siteTokenMap, [resolved.siteToken]: resolved.domain }
      : state.siteTokenMap;

  const existing = state.workspaceTabs.find(
    (t) =>
      t.domain === resolved.domain ||
      (resolved.siteToken && t.siteToken === resolved.siteToken),
  );
  const now = Date.now();
  const cleanName = (name || resolved.domain).trim();
  const nextQuoteContext =
    opts.quoteContext !== undefined
      ? opts.quoteContext
      : existing?.revealError
        ? existing.quoteContext
        : undefined;
  const tabUpdate: Partial<OpenSiteTab> = {
    domain: resolved.domain,
    siteToken: resolved.siteToken || existing?.siteToken,
    goUrl: resolved.cached?.goUrl ?? existing?.goUrl,
    goRegisterUrl: resolved.cached?.goRegisterUrl ?? existing?.goRegisterUrl,
    goTokenUrl: resolved.cached?.goTokenUrl ?? existing?.goTokenUrl,
    revealedAt: resolved.cached ? now : existing?.revealedAt,
    revealing: resolved.needsReveal,
    revealError: resolved.needsReveal ? undefined : existing?.revealError,
    quoteContext: nextQuoteContext,
  };

  const nextTabs = existing
    ? state.workspaceTabs.map((t) =>
        t === existing
          ? {
              ...t,
              ...tabUpdate,
              paused: opts.unpause ? false : t.paused,
            }
          : t,
      )
    : [
        ...state.workspaceTabs,
        {
          domain: resolved.domain,
          name: cleanName,
          siteToken: resolved.siteToken,
          goUrl: resolved.cached?.goUrl,
          goRegisterUrl: resolved.cached?.goRegisterUrl,
          goTokenUrl: resolved.cached?.goTokenUrl,
          revealedAt: resolved.cached ? now : undefined,
          revealing: resolved.needsReveal,
          paused: false,
          addedAt: now,
          ...(opts.quoteContext ? { quoteContext: opts.quoteContext } : {}),
        },
      ].slice(-6);

  const shouldSplit2 =
    !existing &&
    nextTabs.length >= 2 &&
    state.workspaceLayout === "single" &&
    (opts.open ? (state.workspaceOpen || nextTabs.length === 2) : false);

  const nextLayout: WorkspaceLayout = shouldSplit2 ? "split2" : state.workspaceLayout;

  state = {
    ...state,
    siteTokenMap: nextTokenMap,
    workspaceTabs: nextTabs,
    workspaceActive: opts.focus || !state.workspaceActive ? resolved.domain : state.workspaceActive,
    workspaceOpen: opts.open ? true : state.workspaceOpen,
    workspaceLayout: nextLayout,
  };
  emit();

  if (resolved.needsReveal) {
    triggerBackgroundReveal(resolved.domain);
  }
}

const IS_LOCAL_DEV_OPEN =
  import.meta.env.DEV &&
  typeof window !== "undefined" &&
  (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost");

export const appStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): AppLocalState {
    return state;
  },
  setCompanionExtVersion(v: string | null) {
    const next = v && v.trim() ? v.trim() : null;
    if (state.companionExtVersion === next) return;
    state = { ...state, companionExtVersion: next };
    emit();
  },
  setExtInstallModalOpen(open: boolean) {
    if (state.extInstallModalOpen === open) return;
    state = { ...state, extInstallModalOpen: open };
    emit();
  },
  rememberSiteToken(tokenOrMasked: string, realDomain: string) {
    const key = normalizeSiteId(tokenOrMasked);
    const val = realDomain.trim().toLowerCase();
    if (!key || !val || isOpaqueOrMaskedSiteId(val) || state.siteTokenMap[key] === val) return;
    state = { ...state, siteTokenMap: { ...state.siteTokenMap, [key]: val } };
    emit();
  },
  toggleCompare(domain: string) {
    if (!state.authToken && !IS_LOCAL_DEV_OPEN) {
      state = { ...state, pendingAuthAction: { kind: "compare", domain } };
      appStore.openAuthGate("登录后即可加入多站并排对比与预算测算（登录后自动保留本次选中站点）", "register");
      return;
    }
    const norm = normalizeSiteId(domain);
    if (!norm) return;
    const resolved = state.siteTokenMap[norm];
    const exists = state.compare.includes(norm);
    const aliasMatch = exists
      ? null
      : state.compare.find((item) => {
          const mapped = state.siteTokenMap[item];
          if (mapped && mapped === norm) return true;
          if (resolved && (item === resolved || (mapped && mapped === resolved))) return true;
          return false;
        });
    const next = exists
      ? state.compare.filter((d) => d !== norm)
      : aliasMatch
        ? state.compare.filter((d) => d !== aliasMatch)
        : [...state.compare, norm].slice(0, 4);
    state = { ...state, compare: next };
    persist();
    emit();
  },
  clearCompare() {
    state = { ...state, compare: [] };
    persist();
    emit();
  },
  openMiniBrowser(
    domain: string,
    name: string,
    siteToken?: string,
    bypassAuthGate = false,
    quoteContext?: WorkspaceQuoteContext,
  ) {
    if (!bypassAuthGate && !state.authToken && !IS_LOCAL_DEV_OPEN) {
      state = {
        ...state,
        pendingAuthAction: { kind: "miniBrowser", domain, name, siteToken, quoteContext },
      };
      appStore.openAuthGate("登录后即可解锁真实网址并在站内小窗一键试水（登录后自动打开）", "register");
      return;
    }
    upsertWorkspaceTabAndOpen(domain, name, { focus: true, open: true, unpause: true, siteToken, quoteContext });
  },
  openMultiWorkspace(
    sites: Array<{ domain: string; name: string; siteToken?: string; quoteContext?: WorkspaceQuoteContext }>,
    layout?: WorkspaceLayout,
    bypassAuthGate = false,
  ) {
    if (!bypassAuthGate && !state.authToken && !IS_LOCAL_DEV_OPEN) {
      appStore.openAuthGate("登录后即可一键多窗同屏试水多家高稳中转站", "register");
      return;
    }
    const now = Date.now();
    const seen = new Set<string>();
    const nextTabs: OpenSiteTab[] = [];
    const nextTokenMap = { ...state.siteTokenMap };
    const revealQueue: string[] = [];

    for (const s of sites) {
      if (!isValidSiteInput(s.domain) && !(s.siteToken && s.siteToken.startsWith("rp_"))) continue;
      const resolved = resolveSiteTargetSync(s.domain, s.siteToken);
      if (!resolved.domain || seen.has(resolved.domain)) continue;
      seen.add(resolved.domain);
      if (!resolved.needsReveal && resolved.siteToken && !isOpaqueOrMaskedSiteId(resolved.domain)) {
        nextTokenMap[resolved.siteToken] = resolved.domain;
      }
      nextTabs.push({
        domain: resolved.domain,
        name: (s.name || resolved.domain).trim(),
        siteToken: resolved.siteToken,
        goUrl: resolved.cached?.goUrl,
        goRegisterUrl: resolved.cached?.goRegisterUrl,
        goTokenUrl: resolved.cached?.goTokenUrl,
        revealedAt: resolved.cached ? now : undefined,
        revealing: resolved.needsReveal,
        paused: false,
        addedAt: now + nextTabs.length,
        quoteContext: s.quoteContext,
      });
      if (resolved.needsReveal) revealQueue.push(resolved.domain);
      if (nextTabs.length >= 6) break;
    }

    if (nextTabs.length === 0) return;
    const targetLayout: WorkspaceLayout =
      layout ?? (nextTabs.length >= 3 ? "grid4" : nextTabs.length === 2 ? "split2" : "single");
    state = {
      ...state,
      siteTokenMap: nextTokenMap,
      workspaceTabs: nextTabs,
      workspaceActive: nextTabs[0]?.domain ?? null,
      workspaceOpen: true,
      workspaceLayout: targetLayout,
    };
    emit();

    for (const key of revealQueue) {
      triggerBackgroundReveal(key);
    }
  },
  openRealShowcase(req: RealShowcaseRequest) {
    const revealQueue: string[] = [];
    const seen = new Set<string>();
    const clean: Array<{ domain: string; name: string }> = [];
    for (const s of req.sites || []) {
      if (!isValidSiteInput(s.domain)) continue;
      const resolved = resolveSiteTargetSync(s.domain);
      if (!resolved.domain || seen.has(resolved.domain)) continue;
      seen.add(resolved.domain);
      clean.push({
        domain: resolved.domain,
        name: (s.name || resolved.domain).trim(),
      });
      if (resolved.needsReveal) revealQueue.push(resolved.domain);
      if (clean.length >= 4) break;
    }
    state = {
      ...state,
      realShowcase: {
        sites: clean,
        initialImage: req.initialImage ?? null,
        style: req.style ?? "frame",
        caption: req.caption,
      },
    };
    emit();
    for (const key of revealQueue) {
      triggerBackgroundReveal(key);
    }
  },
  closeRealShowcase() {
    state = { ...state, realShowcase: null };
    emit();
  },
  addWorkspaceTab(domain: string, name: string, focusAndOpen = false, siteToken?: string) {
    upsertWorkspaceTabAndOpen(domain, name, { focus: focusAndOpen, open: focusAndOpen, unpause: false, siteToken });
  },
  focusWorkspaceTab(domain: string) {
    state = { ...state, workspaceActive: domain, workspaceOpen: true };
    emit();
  },
  removeWorkspaceTab(domain: string) {
    const nextTabs = state.workspaceTabs.filter((t) => t.domain !== domain);
    const nextActive =
      state.workspaceActive === domain ? (nextTabs[nextTabs.length - 1]?.domain ?? null) : state.workspaceActive;
    state = {
      ...state,
      workspaceTabs: nextTabs,
      workspaceActive: nextActive,
      workspaceOpen: nextTabs.length > 0 ? state.workspaceOpen : false,
      workspaceLayout: nextTabs.length <= 1 ? "single" : state.workspaceLayout,
    };
    emit();
  },
  togglePauseTab(domain: string) {
    state = {
      ...state,
      workspaceTabs: state.workspaceTabs.map((t) => (t.domain === domain ? { ...t, paused: !t.paused } : t)),
    };
    emit();
  },
  setWorkspaceLayout(layout: WorkspaceLayout) {
    state = { ...state, workspaceLayout: layout };
    emit();
  },
  minimizeWorkspace() {
    state = { ...state, workspaceOpen: false };
    emit();
  },
  restoreWorkspace() {
    if (state.workspaceTabs.length === 0) return;
    state = { ...state, workspaceOpen: true };
    emit();
  },
  closeMiniBrowser() {
    state = { ...state, workspaceOpen: false };
    emit();
  },
  closeAllWorkspace() {
    state = { ...state, workspaceTabs: [], workspaceActive: null, workspaceOpen: false, workspaceLayout: "single" };
    emit();
  },
  saveLocalCapture(cap: Omit<LocalCapture, "id" | "createdAt">) {
    const entry: LocalCapture = {
      ...cap,
      id: `cap-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: new Date().toISOString(),
    };
    state = { ...state, localCaptures: [entry, ...state.localCaptures].slice(0, 12) };
    persist();
    emit();
  },
  removeLocalCapture(id: string) {
    state = { ...state, localCaptures: state.localCaptures.filter((c) => c.id !== id) };
    persist();
    emit();
  },
  openKeyTester(
    domain: string,
    name: string,
    baseUrl?: string,
    ctx?: { model?: string; rawModel?: string; group?: string; protocol?: "openai" | "anthropic" },
  ) {
    if (!state.authToken && !IS_LOCAL_DEV_OPEN) {
      state = {
        ...state,
        pendingAuthAction: {
          kind: "keyTester",
          domain,
          name,
          baseUrl,
          model: ctx?.model,
          rawModel: ctx?.rawModel,
          group: ctx?.group,
          protocol: ctx?.protocol,
        },
      };
      appStore.openAuthGate("登录后即可解锁站点地址并一键测 Key 验真（登录后自动带入刚才选的模型）", "register");
      return;
    }
    const resolved = resolveSiteTargetSync(domain);
    const cleanBase = sanitizeBaseUrl(baseUrl, resolved.domain);
    const nextMap =
      !resolved.needsReveal && resolved.siteToken && !isOpaqueOrMaskedSiteId(resolved.domain)
        ? { ...state.siteTokenMap, [resolved.siteToken]: resolved.domain }
        : state.siteTokenMap;
    state = {
      ...state,
      siteTokenMap: nextMap,
      keyTester: {
        domain: resolved.domain,
        name: (name || resolved.domain).trim(),
        baseUrl: resolved.needsReveal ? undefined : cleanBase,
        siteToken: resolved.siteToken,
        model: ctx?.model?.trim() || undefined,
        rawModel: ctx?.rawModel?.trim() || undefined,
        group: ctx?.group?.trim() || undefined,
        protocol: ctx?.protocol,
        revealing: resolved.needsReveal,
        revealError: undefined,
      },
    };
    emit();
    if (resolved.needsReveal) {
      triggerBackgroundReveal(resolved.domain);
    }
  },
  closeKeyTester() {
    state = { ...state, keyTester: null };
    emit();
  },
  saveQuickSiteToVault(site: {
    domain: string;
    name: string;
    siteToken?: string;
    baseUrl?: string;
    model?: string;
    group?: string;
  }) {
    const resolved = resolveSiteTargetSync(site.domain, site.siteToken);
    if (resolved.needsReveal && !state.authToken && !IS_LOCAL_DEV_OPEN) {
      state = {
        ...state,
        pendingAuthAction: { kind: "vaultSave", ...site },
      };
      appStore.openAuthGate("免费登录后即可解锁真实域名并收藏到我的站点库（支持跨设备加密同步）", "register");
      return false;
    }
    const target = resolved.needsReveal ? resolved.domain : resolved.domain;
    const noteParts = [site.group ? `关注分组: ${site.group}` : "", site.model ? `关注模型: ${site.model}` : ""].filter(
      Boolean,
    );
    appStore.upsertVault({
      domain: target,
      name: site.name || target,
      baseUrl: sanitizeBaseUrl(site.baseUrl, target) || (isOpaqueOrMaskedSiteId(target) ? "" : `https://${target}`),
      apiKey: "",
      model: site.model || undefined,
      note: noteParts.length > 0 ? noteParts.join(" · ") : "已加入重点关注站",
      status: "testing",
    });
    return true;
  },
  clearPendingAuthAction() {
    if (!state.pendingAuthAction) return;
    state = { ...state, pendingAuthAction: null };
    emit();
  },
  resumePendingAuthAction() {
    const act = state.pendingAuthAction;
    if (!act) return;
    state = { ...state, pendingAuthAction: null };
    emit();
    if (act.kind === "keyTester") {
      appStore.openKeyTester(act.domain, act.name, act.baseUrl, {
        model: act.model,
        rawModel: act.rawModel,
        group: act.group,
        protocol: act.protocol,
      });
    } else if (act.kind === "miniBrowser") {
      appStore.openMiniBrowser(act.domain, act.name, act.siteToken, false, act.quoteContext);
    } else if (act.kind === "compare") {
      appStore.toggleCompare(act.domain);
    } else if (act.kind === "vaultSave") {
      appStore.saveQuickSiteToVault(act);
    }
  },
  setCmdOpen(open: boolean) {
    state = { ...state, cmdOpen: open };
    emit();
  },
  setAuthModalOpen(open: boolean) {
    state = {
      ...state,
      authModalOpen: open,
      authGateReason: open ? state.authGateReason : null,
      pendingAuthAction: open ? state.pendingAuthAction : null,
    };
    emit();
  },
  setAuthModalTab(tab: "login" | "register") {
    state = { ...state, authModalDefaultTab: tab };
    emit();
  },

  updateUnifiedProfile(patch: Partial<UnifiedRegProfile>) {
    const prevProfile = state.unifiedProfile;
    const nextProfile = { ...prevProfile, ...patch };
    const prevUniEmail = prevProfile.email.trim() || prevProfile.username.trim();
    const nextUniEmail = nextProfile.email.trim() || nextProfile.username.trim();
    const prevUniUser = prevProfile.username.trim();
    const nextUniUser = nextProfile.username.trim();

    let vaultChanged = false;
    const nextVault = state.vault.map((v) => {
      if (v.detachUnified) return v;
      let nextEmail = v.accountEmail;
      let nextUsername = v.accountUsername;
      let nextSecret = v.accountSecret;
      let itemChanged = false;

      if (prevUniEmail !== nextUniEmail && v.accountEmail && v.accountEmail.trim() === prevUniEmail) {
        nextEmail = nextUniEmail;
        itemChanged = true;
      }
      if (prevUniUser !== nextUniUser && v.accountUsername && v.accountUsername.trim() === prevUniUser) {
        nextUsername = nextUniUser;
        itemChanged = true;
      }
      const prevSitePwd = resolveManagedSitePassword(prevProfile, v.domain);
      const nextSitePwd = resolveManagedSitePassword(nextProfile, v.domain);
      if (prevSitePwd !== nextSitePwd && v.accountSecret && v.accountSecret.trim() === prevSitePwd) {
        nextSecret = nextSitePwd;
        itemChanged = true;
      }

      if (!itemChanged) return v;
      vaultChanged = true;
      return {
        ...v,
        accountEmail: nextEmail,
        accountUsername: nextUsername,
        accountSecret: nextSecret,
      };
    });

    state = {
      ...state,
      unifiedProfile: nextProfile,
      vault: vaultChanged ? nextVault : state.vault,
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  /**
   * Provisions/records a batch of target relay sites under the user's unified email & password
   * so RelayPrice manages all their accounts & site passwords from the moment they open registration.
   */
  batchProvisionSites(sites: Array<{ domain: string; name: string; siteToken?: string }>) {
    const prof = state.unifiedProfile;
    const now = new Date().toISOString();
    const byDom = new Map(state.vault.map((v) => [v.domain, v]));
    const nextTokenMap = { ...state.siteTokenMap };
    const asyncPending: Array<{ rawKey: string; name: string }> = [];

    for (const s of sites) {
      const resolved = resolveSiteTargetSync(s.domain, s.siteToken);
      if (resolved.needsReveal) {
        asyncPending.push({ rawKey: resolved.domain, name: s.name });
        continue;
      }
      const dom = resolved.domain;
      if (!dom.includes(".") || isOpaqueOrMaskedSiteId(dom)) continue;
      if (resolved.siteToken) nextTokenMap[resolved.siteToken] = dom;
      const prev = byDom.get(dom);
      const isDetached = prev?.detachUnified === true;
      const sitePwd = resolveManagedSitePassword(prof, dom);
      const merged = normalizeVaultEntry({
        ...(prev ?? {
          domain: dom,
          name: s.name || dom,
          baseUrl: `https://${dom}`,
          apiKey: "",
          note: "",
          status: "registered" as SiteUsageStatus,
          loginMethod: "email" as SiteLoginMethod,
        }),
        accountEmail: isDetached ? prev?.accountEmail : prev?.accountEmail || prof.email.trim() || prof.username.trim(),
        accountUsername: isDetached ? prev?.accountUsername : prev?.accountUsername || prof.username.trim() || undefined,
        accountSecret: isDetached ? prev?.accountSecret : prev?.accountSecret || sitePwd,
        loginMethod: prev?.loginMethod || "email",
        status: prev?.status || "registered",
        savedAt: now,
      });
      byDom.set(dom, merged);
    }
    state = {
      ...state,
      siteTokenMap: nextTokenMap,
      vault: Array.from(byDom.values())
        .sort((a, b) => (Date.parse(b.savedAt || "") || 0) - (Date.parse(a.savedAt || "") || 0))
        .slice(0, 100),
    };
    persist();
    emit();
    scheduleCloudSync();

    if (asyncPending.length > 0) {
      const generation = sessionGeneration;
      void Promise.all(
        asyncPending.map((item) =>
          revealSite(item.rawKey, "register")
            .then((rev) => ({ domain: rev.domain, name: item.name, siteToken: rev.siteToken }))
            .catch(() => null),
        ),
      ).then((results) => {
        if (generation !== sessionGeneration) return;
        const ready = results.filter((r): r is { domain: string; name: string; siteToken: string } => Boolean(r));
        if (ready.length > 0) {
          appStore.batchProvisionSites(ready);
        }
      });
    }
  },

  /**
   * Unbinds a site from the unified registration identity:
   * - "detach_keep": freezes currently resolved email/username/password into independent credentials and sets detachUnified=true.
   * - "clear_creds": clears accountEmail/accountUsername/accountSecret and sets detachUnified=true while keeping API keys, notes & test logs.
   */
  unbindSiteUnified(domain: string, mode: "detach_keep" | "clear_creds") {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const now = new Date().toISOString();
    const prof = state.unifiedProfile;

    let nextEntry: VaultEntry;
    if (mode === "clear_creds") {
      nextEntry = normalizeVaultEntry({
        ...prev,
        accountEmail: "",
        accountUsername: "",
        accountSecret: "",
        detachUnified: true,
        savedAt: now,
      });
    } else {
      const resolvedEmail =
        prev.accountEmail?.trim() ||
        (!prev.detachUnified ? prof.email.trim() || prof.username.trim() : "");
      const resolvedUsername =
        prev.accountUsername?.trim() || (!prev.detachUnified ? prof.username.trim() : "");
      const resolvedSecret =
        prev.accountSecret?.trim() ||
        (!prev.detachUnified ? resolveManagedSitePassword(prof, dom) : "");
      nextEntry = normalizeVaultEntry({
        ...prev,
        accountEmail: resolvedEmail,
        accountUsername: resolvedUsername,
        accountSecret: resolvedSecret,
        detachUnified: true,
        savedAt: now,
      });
    }

    state = {
      ...state,
      vault: state.vault.map((x) => (x.domain === dom ? nextEntry : x)),
    };
    persist();
    emit();
    scheduleCloudSync();
    schedulePerDomainE2eeMirror(dom);
  },

  /**
   * Re-binds a detached site back to the unified identity and refreshes its email/username/derived password.
   */
  rebindSiteUnified(domain: string) {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const prof = state.unifiedProfile;
    const now = new Date().toISOString();
    const hasUniIdentity = Boolean(prof.email.trim() || prof.username.trim());
    const hasUniPwd = Boolean(prof.masterPassword.trim());
    const unifiedEmail = prof.email.trim() || prof.username.trim();
    const unifiedUsername = prof.username.trim();
    const unifiedSecret = resolveManagedSitePassword(prof, dom);

    const updated = normalizeVaultEntry({
      ...prev,
      detachUnified: false,
      accountEmail: hasUniIdentity ? unifiedEmail : prev.accountEmail || "",
      accountUsername: hasUniIdentity ? unifiedUsername : prev.accountUsername || "",
      accountSecret: hasUniPwd ? unifiedSecret : prev.accountSecret || "",
      savedAt: now,
    });

    state = {
      ...state,
      vault: state.vault.map((x) => (x.domain === dom ? updated : x)),
    };
    persist();
    emit();
    scheduleCloudSync();
    schedulePerDomainE2eeMirror(dom);
  },

  /**
   * Unbinds every managed site from unified password inheritance, freezing current credentials.
   */
  unbindAllUnified(): number {
    const prof = state.unifiedProfile;
    const now = new Date().toISOString();
    let detachedCount = 0;

    const nextVault = state.vault.map((v) => {
      if (v.detachUnified) return v;
      detachedCount += 1;
      const resolvedEmail = v.accountEmail?.trim() || prof.email.trim() || prof.username.trim() || "";
      const resolvedUsername = v.accountUsername?.trim() || prof.username.trim() || "";
      const resolvedSecret = v.accountSecret?.trim() || resolveManagedSitePassword(prof, v.domain) || "";
      return normalizeVaultEntry({
        ...v,
        accountEmail: resolvedEmail,
        accountUsername: resolvedUsername,
        accountSecret: resolvedSecret,
        detachUnified: true,
        savedAt: now,
      });
    });

    if (detachedCount === 0) return 0;
    state = { ...state, vault: nextVault };
    persist();
    emit();
    scheduleCloudSync();
    return detachedCount;
  },

  /**
   * Removes empty-shell registered sites that have neither API keys nor account credentials.
   */
  pruneEmptySites(): number {
    const before = state.vault.length;
    const kept = state.vault.filter((v) => {
      const hasKey = Boolean(v.apiKey?.trim()) || Boolean(v.keys?.some((k) => k.apiKey?.trim()));
      const hasAcct = Boolean(
        v.accountEmail?.trim() || v.accountUsername?.trim() || v.accountSecret?.trim(),
      );
      return hasKey || hasAcct;
    });
    const removed = before - kept.length;
    if (removed === 0) return 0;
    state = { ...state, vault: kept };
    persist();
    emit();
    scheduleCloudSync();
    return removed;
  },

  // --- Used Sites, Accounts & Multi-Key Vault Operations ---
  upsertVault(entry: Omit<VaultEntry, "savedAt">, opts?: { skipPerDomainMirror?: boolean }) {
    const resolved = resolveSiteTargetSync(entry.domain);
    if (resolved.needsReveal) {
      const generation = sessionGeneration;
      void revealSite(resolved.domain, "register")
        .then((rev) => {
          if (generation !== sessionGeneration) return;
          const realDom = rev.domain.trim().toLowerCase();
          if (!realDom || isOpaqueOrMaskedSiteId(realDom)) return;
          appStore.rememberSiteToken(resolved.domain, realDom);
          appStore.upsertVault(
            {
              ...entry,
              domain: realDom,
              baseUrl: sanitizeBaseUrl(entry.baseUrl, realDom) || `https://${realDom}`,
            },
            opts,
          );
        })
        .catch(() => {
          // ignore reveal failures for unresolvable masked entries
        });
      return;
    }
    const dom = resolved.domain.trim().toLowerCase();
    if (!dom || !dom.includes(".") || isOpaqueOrMaskedSiteId(dom)) return;
    const prev = state.vault.find((x) => x.domain === dom);
    const rest = state.vault.filter((x) => x.domain !== dom);
    const merged = normalizeVaultEntry({
      ...prev,
      ...entry,
      domain: dom,
      baseUrl: sanitizeBaseUrl(entry.baseUrl, dom) || prev?.baseUrl || `https://${dom}`,
      keys: entry.keys !== undefined ? entry.keys : prev?.keys,
      lastTest: entry.lastTest !== undefined ? entry.lastTest : prev?.lastTest ?? null,
      savedAt: new Date().toISOString(),
    });
    state = { ...state, vault: [merged, ...rest] };
    persist();
    emit();
    scheduleCloudSync();
    if (!opts?.skipPerDomainMirror) {
      schedulePerDomainE2eeMirror(dom);
    }
  },

  markSiteCheckedIn(domain: string, dateStr?: string) {
    const dom = domain.trim().toLowerCase();
    if (!dom) return;
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const cleanDate =
      dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) ? dateStr.trim() : getLocalDateStr();
    const updated = normalizeVaultEntry({
      ...prev,
      checkinSupported: true,
      lastCheckinDate: cleanDate,
      savedAt: new Date().toISOString(),
    });
    state = {
      ...state,
      vault: state.vault.map((x) => (x.domain === dom ? updated : x)),
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  toggleCheckinTracking(domain: string, enabled?: boolean) {
    const dom = domain.trim().toLowerCase();
    if (!dom) return;
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const currentlyTracked =
      prev.checkinSupported === true || (prev.checkinSupported !== false && prev.tag === "免费试");
    const nextEnabled = typeof enabled === "boolean" ? enabled : !currentlyTracked;
    const updated = normalizeVaultEntry({
      ...prev,
      checkinSupported: nextEnabled,
      savedAt: new Date().toISOString(),
    });
    state = {
      ...state,
      vault: state.vault.map((x) => (x.domain === dom ? updated : x)),
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  addVaultSite(
    domain: string,
    name: string,
    extra?: Partial<Omit<VaultEntry, "domain" | "name" | "savedAt">>,
  ) {
    const prof = state.unifiedProfile;
    const resolved = resolveSiteTargetSync(domain);
    const saveForDomain = (realDom: string) => {
      const cleanDom = realDom.trim().toLowerCase();
      if (!cleanDom.includes(".") || isOpaqueOrMaskedSiteId(cleanDom)) return;
      appStore.upsertVault({
        domain: cleanDom,
        name: (name || cleanDom).trim(),
        baseUrl: `https://${cleanDom}`,
        apiKey: "",
        note: "",
        status: "registered",
        loginMethod: "email",
        accountEmail: prof.email.trim() || prof.username.trim() || undefined,
        accountUsername: prof.username.trim() || undefined,
        accountSecret: resolveManagedSitePassword(prof, cleanDom) || undefined,
        ...extra,
      });
    };
    if (resolved.needsReveal) {
      const generation = sessionGeneration;
      void revealSite(resolved.domain, "register")
        .then((rev) => {
          if (generation !== sessionGeneration) return;
          appStore.rememberSiteToken(resolved.domain, rev.domain);
          saveForDomain(rev.domain);
        })
        .catch(() => {
          // ignore
        });
      return;
    }
    saveForDomain(resolved.domain);
  },

  addKeyToSite(
    domain: string,
    name: string,
    keyItem: Omit<VaultKeyItem, "id" | "createdAt">,
    opts?: { skipPerDomainMirror?: boolean },
  ): string {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    const trimmed = keyItem.apiKey.trim();
    const existing = (prev?.keys ?? []).find((k) => k.apiKey === trimmed);
    if (existing) {
      const needsPatch =
        (keyItem.groupName && keyItem.groupName !== existing.groupName) ||
        (keyItem.label && keyItem.label !== existing.label && existing.label === "默认 Key");
      if (needsPatch && prev) {
        const patchedKeys = (prev.keys ?? []).map((k) =>
          k.id === existing.id
            ? {
                ...k,
                groupName: keyItem.groupName || k.groupName,
                label: keyItem.label && existing.label === "默认 Key" ? keyItem.label : k.label,
              }
            : k,
        );
        appStore.upsertVault({ ...prev, keys: patchedKeys }, opts);
      } else if (!opts?.skipPerDomainMirror) {
        schedulePerDomainE2eeMirror(dom);
      }
      return existing.id;
    }
    const newItem: VaultKeyItem = {
      ...keyItem,
      id: `k-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      apiKey: trimmed,
      createdAt: new Date().toISOString(),
    };
    const nextKeys = [newItem, ...(prev?.keys ?? [])];
    appStore.upsertVault(
      {
        ...(prev ?? {
          domain: dom,
          name: name || dom,
          baseUrl: `https://${dom}`,
          apiKey: newItem.apiKey,
          note: "",
          status: "using",
        }),
        apiKey: nextKeys[0]?.apiKey || newItem.apiKey,
        model: nextKeys[0]?.model || prev?.model,
        protocol: nextKeys[0]?.protocol || prev?.protocol,
        keys: nextKeys,
      },
      opts,
    );
    return newItem.id;
  },

  updateKeyInSite(
    domain: string,
    keyId: string,
    patch: Partial<Omit<VaultKeyItem, "id" | "createdAt">>,
  ) {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const nextKeys = (prev.keys ?? []).map((k) =>
      k.id === keyId
        ? {
            ...k,
            ...patch,
            apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : k.apiKey,
            groupName: patch.groupName !== undefined ? patch.groupName.trim() : k.groupName,
          }
        : k,
    );
    const head = nextKeys[0];
    appStore.upsertVault({
      ...prev,
      apiKey: head?.apiKey ?? prev.apiKey,
      model: head?.model ?? prev.model,
      protocol: head?.protocol ?? prev.protocol,
      keys: nextKeys,
    });
  },

  updateSiteKeyGroup(domain: string, keyId: string, groupName: string) {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const nextKeys = (prev.keys ?? []).map((k) =>
      k.id === keyId ? { ...k, groupName: groupName.trim() } : k,
    );
    appStore.upsertVault({ ...prev, keys: nextKeys });
  },

  removeKeyFromSite(domain: string, keyId: string) {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    if (!prev) return;
    const nextKeys = (prev.keys ?? []).filter((k) => k.id !== keyId);
    const head = nextKeys[0];
    appStore.upsertVault({
      ...prev,
      apiKey: head?.apiKey ?? "",
      model: head?.model ?? prev.model,
      protocol: head?.protocol ?? prev.protocol,
      lastTest: head?.lastTest ?? null,
      keys: nextKeys,
    });
  },

  updateVaultTest(domain: string, test: VaultTestSnapshot, keyId?: string) {
    const dom = domain.trim().toLowerCase();
    state = {
      ...state,
      vault: state.vault.map((x) => {
        if (x.domain !== dom) return x;
        const nextKeys = (x.keys ?? []).map((k, idx) =>
          (keyId ? k.id === keyId : idx === 0) ? { ...k, lastTest: test } : k,
        );
        return {
          ...x,
          lastTest: !keyId || nextKeys[0]?.id === keyId ? test : x.lastTest,
          keys: nextKeys,
          savedAt: new Date().toISOString(),
        };
      }),
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  importVaultEntries(entries: VaultEntry[]) {
    const merged = mergeVaultEntries(entries, state.vault);
    state = { ...state, vault: merged };
    persist();
    emit();
    scheduleCloudSync();
  },

  removeVault(domain: string) {
    const dom = domain.trim().toLowerCase();
    state = { ...state, vault: state.vault.filter((x) => x.domain !== dom) };
    persist();
    emit();
    scheduleCloudSync();
  },

  logMonitor(ev: Omit<MonitorEvent, "id" | "ts">) {
    const item: MonitorEvent = {
      ...ev,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ts: new Date().toISOString(),
    };
    state = { ...state, monitorLog: [item, ...state.monitorLog].slice(0, 80) };
    persist();
    emit();
  },

  clearMonitorLog() {
    state = { ...state, monitorLog: [] };
    persist();
    emit();
  },

  // --- Zero-Knowledge Account Login, Registration & E2EE Cloud Sync ---
  openAuthGate(reason: string, defaultTab: "login" | "register" = "register") {
    state = {
      ...state,
      authModalOpen: true,
      authGateReason: reason || null,
      authModalDefaultTab: defaultTab,
    };
    emit();
  },

  async registerAccount(
    username: string,
    password: string,
    displayName?: string,
    turnstileToken?: string,
    partner?: {
      code: string;
      confirmed: boolean;
      sourcePath: string;
      landingToken: string;
      entryMode?: "link" | "manual_code";
    } | null,
  ) {
    const generation = ++sessionGeneration;
    const cleanUser = username.trim().toLowerCase();
    const vaultSalt = generateSaltHex(16);
    const [authProof, vaultKey] = await Promise.all([
      deriveAuthProof(cleanUser, password),
      deriveVaultKey(password, vaultSalt),
    ]);
    let cipher: string | null = null;
    let iv: string | null = null;
    assertCurrentSession(generation);
    // A new registration is never the previous cloud identity, even if a deleted
    // username has been recycled.
    const local = localForUser(cleanUser, true);
    if (local.vault.length > 0 || local.unifiedProfile.email || local.unifiedProfile.masterPassword) {
      const enc = await encryptVaultJson(vaultKey, {
        v: 2,
        unifiedProfile: local.unifiedProfile,
        entries: local.vault,
      });
      cipher = enc.cipher;
      iv = enc.iv;
    }
    assertCurrentSession(generation);
    const resp = await authRegister({
      username: cleanUser,
      displayName: (displayName || cleanUser.split("@")[0] || cleanUser).trim(),
      authProof,
      vaultSalt,
      vaultCipher: cipher,
      vaultIv: iv,
      siteCount: local.vault.length,
      turnstileToken,
      ...(partner && partner.confirmed && partner.code && partner.landingToken
        ? {
            partnerCode: partner.code,
            partnerConfirmed: true,
            partnerSourcePath: partner.sourcePath,
            partnerLandingToken: partner.landingToken,
            partnerEntryMode: partner.entryMode ?? "link",
          }
        : {}),
    });
    await activateVault(generation, vaultKey, resp.user);
    assertCurrentSession(generation);
    state = {
      ...state,
      ...local,
      vaultOwner: resp.user.username,
      authToken: resp.token,
      authUser: resp.user,
      authUnlocked: true,
      authGateReason: null,
      syncStatus: "synced",
      syncError: null,
    };
    persist();
    emit();
    appStore.resumePendingAuthAction();
    return resp.user;
  },

  async loginAccount(username: string, password: string, turnstileToken?: string) {
    const generation = ++sessionGeneration;
    const cleanUser = username.trim().toLowerCase();
    const authProof = await deriveAuthProof(cleanUser, password);
    const resp = await authLogin({ username: cleanUser, authProof, turnstileToken });
    const vaultKey = await deriveVaultKey(password, resp.user.vaultSalt);

    const cloud = await readCloudVault(vaultKey, resp.vault);
    const saved = readLs<LocalCopy | null>(LS_LOCAL_COPY, null);
    const copy = saved && saved.owner === resp.user.username && saved.salt === resp.user.vaultSalt
      ? await readCloudVault(vaultKey, saved) : undefined;
    await activateVault(generation, vaultKey, resp.user);
    assertCurrentSession(generation);
    const merged = mergedVault(resp.user.username, cloud, copy);
    state = {
      ...state,
      ...merged,
      authToken: resp.token,
      authUser: resp.user,
      authUnlocked: true,
      syncStatus: "synced",
      syncError: null,
    };
    persist();
    emit();

    // If local browser had additional stations not yet in cloud, push merged ciphertext back
    if (merged.vault.length > (cloud.entries?.length ?? 0) || copy) {
      await appStore.syncCloudVaultNow();
      assertCurrentSession(generation);
    }
    appStore.resumePendingAuthAction();
    return resp.user;
  },

  async unlockVaultSession(password: string) {
    const user = state.authUser;
    if (!user || !state.authToken) throw new Error("未登录账号");
    const generation = ++sessionGeneration;
    const blob = pendingCloudCipher ?? (await authMe(state.authToken)).vault;
    const vaultKey = await deriveVaultKey(password, user.vaultSalt);
    const cloud = await readCloudVault(vaultKey, blob);
    await activateVault(generation, vaultKey, user);
    assertCurrentSession(generation);
    state = { ...state, ...mergedVault(user.username, cloud), authUnlocked: true, syncStatus: "synced", syncError: null };
    persist();
    emit();
    appStore.resumePendingAuthAction();
  },

  async restoreAuthSession() {
    if (!state.authToken) return;
    const generation = ++sessionGeneration;
    try {
      const resp = await authMe(state.authToken);
      if (generation !== sessionGeneration) return;
      let cachedKey = await loadVaultKeyFromSession();
      if (generation !== sessionGeneration) return;
      if (cachedKey && sessionStorage.getItem(SS_KEY_OWNER) !== resp.user.vaultSalt) cachedKey = null;
      let cloud: VaultContents = {};
      if (cachedKey) {
        try {
          cloud = await readCloudVault(cachedKey, resp.vault);
        } catch {
          cachedKey = null;
        }
      }
      if (generation !== sessionGeneration) return;
      if (!cachedKey) clearVaultKeyFromSession();
      activeVaultCryptoKey = cachedKey;
      pendingCloudCipher = !cachedKey && resp.vault.cipher && resp.vault.iv
        ? { cipher: resp.vault.cipher, iv: resp.vault.iv } : null;
      state = {
        ...state,
        ...mergedVault(resp.user.username, cloud),
        authUser: resp.user,
        authUnlocked: Boolean(cachedKey),
        syncStatus: cachedKey ? "synced" : "locked",
        syncError: null,
      };
      persist();
      emit();
    } catch {
      // Expired or invalid session token -> cleanly revert to local mode without losing local data
      if (generation === sessionGeneration) resetAuthSessionState(false);
    }
  },

  async syncCloudVaultNow() {
    const token = state.authToken;
    const user = state.authUser;
    const key = activeVaultCryptoKey;
    if (!token || !user || !key || !state.authUnlocked || state.vaultOwner !== user.username) return;
    const entries = state.vault;
    state = { ...state, syncStatus: "syncing", syncError: mirrorErrors.values().next().value ?? null };
    emit();
    try {
      const enc = await encryptVaultJson(key, {
        v: 2,
        unifiedProfile: state.unifiedProfile,
        entries,
      });
      if (token !== state.authToken || key !== activeVaultCryptoKey) return;
      const res = await authSyncVault(token, {
        vaultCipher: enc.cipher,
        vaultIv: enc.iv,
        siteCount: entries.length,
        displayName: user.displayName,
      });
      if (!state.authUser || token !== state.authToken || key !== activeVaultCryptoKey) return;
      const saved = readLs<LocalCopy | null>(LS_LOCAL_COPY, null);
      if (saved?.owner === user.username && saved.salt === user.vaultSalt) {
        try { localStorage.removeItem(LS_LOCAL_COPY); } catch { /* unavailable storage */ }
      }
      const mirrorError = mirrorErrors.values().next().value ?? null;
      state = {
        ...state,
        authUser: {
          ...state.authUser,
          vaultVersion: res.vaultVersion,
          siteCount: res.siteCount,
          updatedAt: res.updatedAt,
        },
        syncStatus: mirrorError ? "error" : "synced",
        syncError: mirrorError,
      };
      persist();
      emit();
    } catch (e: unknown) {
      if (token !== state.authToken || key !== activeVaultCryptoKey) return;
      state = {
        ...state,
        syncStatus: "error",
        syncError: e instanceof Error ? e.message : "云端同步失败",
      };
      emit();
    }
  },

  /**
   * Disconnects the cloud session & stops auto-sync while keeping all local sites, accounts and API keys intact.
   */
  async unbindCloudKeepLocal() {
    await appStore.logoutAccount(false);
  },

  /**
   * Clears the server-side encrypted D1 vault blob while keeping the cloud account and all local data intact.
   */
  async clearCloudVaultBlob() {
    const token = state.authToken;
    const user = state.authUser;
    if (!token || !user) {
      throw new Error("当前未登录云端账号");
    }
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    pendingCloudCipher = null;
    const res = await authClearVault(token);
    if (!state.authUser || token !== state.authToken) return;
    state = {
      ...state,
      authUser: {
        ...state.authUser,
        vaultVersion: res.vaultVersion,
        siteCount: 0,
        updatedAt: new Date().toISOString(),
      },
      syncStatus: "idle",
      syncError: null,
    };
    persist();
    emit();
  },

  /**
   * Permanently deletes the cloud account, encrypted D1 vault blob, and all sessions after re-verifying the password.
   */
  async deleteCloudAccount(password: string, clearLocal: boolean) {
    const token = state.authToken;
    const user = state.authUser;
    if (!token || !user) {
      throw new Error("当前未登录云端账号");
    }
    if (!password) {
      throw new Error("请输入当前登录密码以确认注销");
    }
    const proof = await deriveAuthProof(user.username, password);
    await authDeleteAccount(token, proof);
    if (token === state.authToken) resetAuthSessionState(clearLocal);
  },

  async logoutAccount(clearLocal = true) {
    const tok = state.authToken;
    const user = state.authUser;
    const key = activeVaultCryptoKey;
    const copy = !clearLocal && key && user && user.username === state.vaultOwner
      ? encryptVaultJson(key, { v: 2, entries: state.vault, unifiedProfile: state.unifiedProfile }) : null;
    resetAuthSessionState(clearLocal);
    const generation = sessionGeneration;
    const logout = tok ? authLogout(tok).catch(() => undefined) : undefined;
    if (copy && user) {
      try {
        const encrypted = await copy;
        if (generation === sessionGeneration) {
          localStorage.setItem(LS_LOCAL_COPY, JSON.stringify({ owner: user.username, salt: user.vaultSalt, ...encrypted }));
        }
      } catch {
        throw new Error("已退出登录，但本机加密副本保存失败，凭据仅保留在当前页面");
      }
    }
    await logout;
  },

  setUnfilteredMode(enabled: boolean) {
    try {
      if (enabled) sessionStorage.setItem("rc_v2_unfiltered", "1");
      else sessionStorage.removeItem("rc_v2_unfiltered");
    } catch {
      // ignore
    }
    state = { ...state, unfilteredMode: enabled };
    emit();
  },

  openInquiryModal(
    tab: "enterprise" | "business" | "whitelist" = "enterprise",
    context?: string | null,
    budgetTier?: "standard" | "quarter" | "custom" | null,
  ) {
    state = {
      ...state,
      inquiryModalOpen: true,
      inquiryModalTab: tab,
      inquiryModalContext: context || null,
      inquiryModalBudgetTier: budgetTier || null,
    };
    emit();
  },

  closeInquiryModal() {
    state = { ...state, inquiryModalOpen: false, inquiryModalContext: null, inquiryModalBudgetTier: null };
    emit();
  },

  setPreferredClient(next: PreferredClientId | null) {
    state = { ...state, preferredClient: next };
    try {
      if (next) localStorage.setItem(LS_PREF_CLIENT, next);
      else localStorage.removeItem(LS_PREF_CLIENT);
    } catch {
      // ignore private mode
    }
    emit();
  },

  openConfigGenerator(
    site?: {
      name?: string;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
      rawModel?: string;
      group?: string;
      protocol?: "openai" | "anthropic";
      client?: PreferredClientId;
    } | null,
  ) {
    state = { ...state, configModalOpen: true, configModalSite: site || null };
    emit();
  },

  closeConfigGenerator() {
    state = { ...state, configModalOpen: false, configModalSite: null };
    emit();
  },
};

export function useAppStore() {
  return useSyncExternalStore(appStore.subscribe, appStore.getSnapshot);
}
