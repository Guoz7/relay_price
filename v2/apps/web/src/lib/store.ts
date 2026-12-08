import { useSyncExternalStore } from "react";
import {
  authLogin,
  authLogout,
  authMe,
  authRegister,
  authSyncVault,
  type AuthUserProfile,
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
  loginMethod?: SiteLoginMethod;
  accountSecret?: string;
  balanceNote?: string;
  keys?: VaultKeyItem[];
  lastTest?: VaultTestSnapshot | null;
  savedAt: string;
}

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

export interface OpenSiteTab {
  domain: string;
  name: string;
  paused?: boolean;
  addedAt: number;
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

export type SyncStatus = "idle" | "syncing" | "synced" | "locked" | "error";

interface AppLocalState {
  compare: string[];
  vault: VaultEntry[];
  unifiedProfile: UnifiedRegProfile;
  monitorLog: MonitorEvent[];
  workspaceTabs: OpenSiteTab[];
  workspaceActive: string | null;
  workspaceOpen: boolean;
  workspaceLayout: WorkspaceLayout;
  localCaptures: LocalCapture[];
  keyTester: { domain: string; name: string; baseUrl?: string } | null;
  realShowcase: RealShowcaseRequest | null;
  cmdOpen: boolean;
  authUser: AuthUserProfile | null;
  authToken: string | null;
  authUnlocked: boolean;
  authModalOpen: boolean;
  syncStatus: SyncStatus;
  syncError: string | null;
}

const LS_CMP = "rc_v2_cmp";
const LS_VAULT = "rc_v2_vault";
const LS_UNIFIED = "rc_v2_unified_profile";
const LS_MON = "rc_v2_monitor";
const LS_CAPS = "rc_v2_captures";
const LS_TOKEN = "rc_v2_auth_token";
const LS_USER = "rc_v2_auth_user";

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
export function resolveManagedSitePassword(profile: UnifiedRegProfile, domain: string): string {
  const base = profile.masterPassword.trim();
  if (!base) return "";
  if (!profile.perSiteDerived) return base;
  const seed = `${base}::${domain.trim().toLowerCase()}::rp_site_v1`;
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
  const keys: VaultKeyItem[] = Array.isArray(raw.keys)
    ? raw.keys
        .filter((k) => k && typeof k.apiKey === "string")
        .map((k, idx) => ({
          id: k.id || `k-${idx}-${Date.now()}`,
          label: k.label || (idx === 0 ? "默认 Key" : `备用 Key #${idx + 1}`),
          apiKey: k.apiKey.trim(),
          groupName: k.groupName || "",
          model: k.model || raw.model || "claude-sonnet-5-5",
          protocol: k.protocol === "anthropic" ? "anthropic" : "openai",
          lastTest: k.lastTest ?? null,
          createdAt: k.createdAt || raw.savedAt || new Date().toISOString(),
        }))
    : [];

  const primaryTrimmed = (raw.apiKey || "").trim();
  if (keys.length === 0 && primaryTrimmed) {
    keys.push({
      id: "k-primary",
      label: raw.tag ? `${raw.tag} Key` : "默认 Key",
      apiKey: primaryTrimmed,
      groupName: "",
      model: raw.model || "claude-sonnet-5-5",
      protocol: raw.protocol === "anthropic" ? "anthropic" : "openai",
      lastTest: raw.lastTest ?? null,
      createdAt: raw.savedAt || new Date().toISOString(),
    });
  } else if (keys.length > 0 && primaryTrimmed && !keys.some((k) => k.apiKey === primaryTrimmed)) {
    keys.unshift({
      id: `k-${Date.now()}`,
      label: "默认 Key",
      apiKey: primaryTrimmed,
      groupName: "",
      model: raw.model || "claude-sonnet-5-5",
      protocol: raw.protocol === "anthropic" ? "anthropic" : "openai",
      lastTest: raw.lastTest ?? null,
      createdAt: raw.savedAt || new Date().toISOString(),
    });
  }

  const head = keys[0];
  return {
    ...raw,
    domain: raw.domain.trim().toLowerCase(),
    name: (raw.name || raw.domain).trim(),
    baseUrl: (raw.baseUrl || `https://${raw.domain}`).trim(),
    apiKey: head?.apiKey ?? primaryTrimmed,
    model: head?.model ?? raw.model ?? "claude-sonnet-5-5",
    protocol: head?.protocol ?? (raw.protocol === "anthropic" ? "anthropic" : "openai"),
    lastTest: head?.lastTest ?? raw.lastTest ?? null,
    status: raw.status ?? (head?.apiKey || primaryTrimmed ? "using" : "registered"),
    loginMethod: raw.loginMethod ?? "email",
    keys,
    savedAt: raw.savedAt || new Date().toISOString(),
  };
}

let activeVaultCryptoKey: CryptoKey | null = null;
let pendingCloudCipher: { cipher: string; iv: string } | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

let state: AppLocalState = {
  compare: readLs<string[]>(LS_CMP, []),
  vault: readLs<VaultEntry[]>(LS_VAULT, []).map(normalizeVaultEntry),
  unifiedProfile: { ...DEFAULT_UNIFIED, ...readLs<Partial<UnifiedRegProfile>>(LS_UNIFIED, {}) },
  monitorLog: readLs<MonitorEvent[]>(LS_MON, []),
  workspaceTabs: [],
  workspaceActive: null,
  workspaceOpen: false,
  workspaceLayout: "single",
  localCaptures: readLs<LocalCapture[]>(LS_CAPS, []),
  keyTester: null,
  realShowcase: null,
  cmdOpen: false,
  authUser: readLs<AuthUserProfile | null>(LS_USER, null),
  authToken: (() => {
    try {
      return localStorage.getItem(LS_TOKEN);
    } catch {
      return null;
    }
  })(),
  authUnlocked: false,
  authModalOpen: false,
  syncStatus: "idle",
  syncError: null,
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

function persist() {
  try {
    localStorage.setItem(LS_CMP, JSON.stringify(state.compare.slice(0, 4)));
    localStorage.setItem(LS_VAULT, JSON.stringify(state.vault.slice(0, 100)));
    localStorage.setItem(LS_UNIFIED, JSON.stringify(state.unifiedProfile));
    localStorage.setItem(LS_MON, JSON.stringify(state.monitorLog.slice(0, 80)));
    localStorage.setItem(LS_CAPS, JSON.stringify(state.localCaptures.slice(0, 12)));
    if (state.authToken) localStorage.setItem(LS_TOKEN, state.authToken);
    else localStorage.removeItem(LS_TOKEN);
    if (state.authUser) localStorage.setItem(LS_USER, JSON.stringify(state.authUser));
    else localStorage.removeItem(LS_USER);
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
      byDom.set(
        n.domain,
        normalizeVaultEntry({
          ...secondary,
          ...primary,
          accountEmail: primary.accountEmail || secondary.accountEmail,
          accountSecret: primary.accountSecret || secondary.accountSecret,
          balanceNote: primary.balanceNote || secondary.balanceNote,
          note: primary.note || secondary.note,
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

export const appStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): AppLocalState {
    return state;
  },
  toggleCompare(domain: string) {
    const exists = state.compare.includes(domain);
    const next = exists ? state.compare.filter((d) => d !== domain) : [...state.compare, domain].slice(0, 4);
    state = { ...state, compare: next };
    persist();
    emit();
  },
  clearCompare() {
    state = { ...state, compare: [] };
    persist();
    emit();
  },
  openMiniBrowser(domain: string, name: string) {
    const exists = state.workspaceTabs.some((t) => t.domain === domain);
    const nextTabs = exists
      ? state.workspaceTabs.map((t) => (t.domain === domain ? { ...t, paused: false } : t))
      : [...state.workspaceTabs, { domain, name, paused: false, addedAt: Date.now() }].slice(-6);
    const nextLayout: WorkspaceLayout =
      !exists && state.workspaceOpen && nextTabs.length === 2 && state.workspaceLayout === "single"
        ? "split2"
        : state.workspaceLayout;
    state = {
      ...state,
      workspaceTabs: nextTabs,
      workspaceActive: domain,
      workspaceOpen: true,
      workspaceLayout: nextLayout,
    };
    emit();
  },
  openMultiWorkspace(sites: Array<{ domain: string; name: string }>, layout?: WorkspaceLayout) {
    const clean = sites
      .map((s) => ({
        domain: s.domain.trim().toLowerCase(),
        name: (s.name || s.domain).trim(),
      }))
      .filter((s) => s.domain.includes("."))
      .slice(0, 6);
    if (clean.length === 0) return;
    const now = Date.now();
    const nextTabs: OpenSiteTab[] = clean.map((s, idx) => ({
      domain: s.domain,
      name: s.name,
      paused: false,
      addedAt: now + idx,
    }));
    const targetLayout: WorkspaceLayout =
      layout ?? (nextTabs.length >= 3 ? "grid4" : nextTabs.length === 2 ? "split2" : "single");
    state = {
      ...state,
      workspaceTabs: nextTabs,
      workspaceActive: nextTabs[0]?.domain ?? null,
      workspaceOpen: true,
      workspaceLayout: targetLayout,
    };
    emit();
  },
  openRealShowcase(req: RealShowcaseRequest) {
    const clean = (req.sites || [])
      .map((s) => ({ domain: s.domain.trim().toLowerCase(), name: (s.name || s.domain).trim() }))
      .filter((s) => s.domain.includes("."))
      .slice(0, 4);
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
  },
  closeRealShowcase() {
    state = { ...state, realShowcase: null };
    emit();
  },
  addWorkspaceTab(domain: string, name: string, focusAndOpen = false) {
    const exists = state.workspaceTabs.some((t) => t.domain === domain);
    const nextTabs = exists
      ? state.workspaceTabs
      : [...state.workspaceTabs, { domain, name, paused: false, addedAt: Date.now() }].slice(-6);
    const nextLayout: WorkspaceLayout =
      nextTabs.length >= 2 && state.workspaceLayout === "single" && focusAndOpen ? "split2" : state.workspaceLayout;
    state = {
      ...state,
      workspaceTabs: nextTabs,
      workspaceActive: focusAndOpen || !state.workspaceActive ? domain : state.workspaceActive,
      workspaceOpen: focusAndOpen ? true : state.workspaceOpen,
      workspaceLayout: nextLayout,
    };
    emit();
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
  openKeyTester(domain: string, name: string, baseUrl?: string) {
    state = { ...state, keyTester: { domain, name, baseUrl } };
    emit();
  },
  closeKeyTester() {
    state = { ...state, keyTester: null };
    emit();
  },
  setCmdOpen(open: boolean) {
    state = { ...state, cmdOpen: open };
    emit();
  },
  setAuthModalOpen(open: boolean) {
    state = { ...state, authModalOpen: open };
    emit();
  },

  updateUnifiedProfile(patch: Partial<UnifiedRegProfile>) {
    state = {
      ...state,
      unifiedProfile: { ...state.unifiedProfile, ...patch },
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  /**
   * Provisions/records a batch of target relay sites under the user's unified email & password
   * so RelayPrice manages all their accounts & site passwords from the moment they open registration.
   */
  batchProvisionSites(sites: Array<{ domain: string; name: string }>) {
    const prof = state.unifiedProfile;
    const now = new Date().toISOString();
    const byDom = new Map(state.vault.map((v) => [v.domain, v]));
    for (const s of sites) {
      const dom = s.domain.trim().toLowerCase();
      if (!dom.includes(".")) continue;
      const prev = byDom.get(dom);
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
        accountEmail: prev?.accountEmail || prof.email.trim() || prof.username.trim(),
        accountSecret: prev?.accountSecret || sitePwd,
        loginMethod: prev?.loginMethod || "email",
        status: prev?.status || "registered",
        savedAt: now,
      });
      byDom.set(dom, merged);
    }
    state = {
      ...state,
      vault: Array.from(byDom.values())
        .sort((a, b) => (Date.parse(b.savedAt || "") || 0) - (Date.parse(a.savedAt || "") || 0))
        .slice(0, 100),
    };
    persist();
    emit();
    scheduleCloudSync();
  },

  // --- Used Sites, Accounts & Multi-Key Vault Operations ---
  upsertVault(entry: Omit<VaultEntry, "savedAt">) {
    const dom = entry.domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    const rest = state.vault.filter((x) => x.domain !== dom);
    const merged = normalizeVaultEntry({
      ...prev,
      ...entry,
      domain: dom,
      keys: entry.keys !== undefined ? entry.keys : prev?.keys,
      lastTest: entry.lastTest !== undefined ? entry.lastTest : prev?.lastTest ?? null,
      savedAt: new Date().toISOString(),
    });
    state = { ...state, vault: [merged, ...rest] };
    persist();
    emit();
    scheduleCloudSync();
  },

  addKeyToSite(domain: string, name: string, keyItem: Omit<VaultKeyItem, "id" | "createdAt">) {
    const dom = domain.trim().toLowerCase();
    const prev = state.vault.find((x) => x.domain === dom);
    const newItem: VaultKeyItem = {
      ...keyItem,
      id: `k-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      apiKey: keyItem.apiKey.trim(),
      createdAt: new Date().toISOString(),
    };
    const nextKeys = [newItem, ...(prev?.keys ?? [])];
    appStore.upsertVault({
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
    });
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
  async registerAccount(username: string, password: string, displayName?: string) {
    const cleanUser = username.trim().toLowerCase();
    const vaultSalt = generateSaltHex(16);
    const [authProof, vaultKey] = await Promise.all([
      deriveAuthProof(cleanUser, password),
      deriveVaultKey(password, vaultSalt),
    ]);
    let cipher: string | null = null;
    let iv: string | null = null;
    if (state.vault.length > 0 || state.unifiedProfile.email || state.unifiedProfile.masterPassword) {
      const enc = await encryptVaultJson(vaultKey, {
        v: 2,
        unifiedProfile: state.unifiedProfile,
        entries: state.vault,
      });
      cipher = enc.cipher;
      iv = enc.iv;
    }
    const resp = await authRegister({
      username: cleanUser,
      displayName: (displayName || cleanUser).trim(),
      authProof,
      vaultSalt,
      vaultCipher: cipher,
      vaultIv: iv,
      siteCount: state.vault.length,
    });
    activeVaultCryptoKey = vaultKey;
    pendingCloudCipher = null;
    await cacheVaultKeyInSession(vaultKey);
    state = {
      ...state,
      authToken: resp.token,
      authUser: resp.user,
      authUnlocked: true,
      syncStatus: "synced",
      syncError: null,
    };
    persist();
    emit();
    return resp.user;
  },

  async loginAccount(username: string, password: string) {
    const cleanUser = username.trim().toLowerCase();
    const authProof = await deriveAuthProof(cleanUser, password);
    const resp = await authLogin({ username: cleanUser, authProof });
    const vaultKey = await deriveVaultKey(password, resp.user.vaultSalt);

    let cloudEntries: VaultEntry[] = [];
    let cloudUnified: Partial<UnifiedRegProfile> | null = null;
    if (resp.vault.cipher && resp.vault.iv) {
      const dec = await decryptVaultJson<{
        v?: number;
        unifiedProfile?: Partial<UnifiedRegProfile>;
        entries?: VaultEntry[];
      }>(vaultKey, resp.vault.cipher, resp.vault.iv);
      if (Array.isArray(dec?.entries)) cloudEntries = dec.entries;
      if (dec?.unifiedProfile) cloudUnified = dec.unifiedProfile;
    }

    const merged = mergeVaultEntries(state.vault, cloudEntries);
    const mergedUnified: UnifiedRegProfile = {
      ...DEFAULT_UNIFIED,
      ...(cloudUnified ?? {}),
      email: state.unifiedProfile.email || cloudUnified?.email || "",
      username: state.unifiedProfile.username || cloudUnified?.username || "",
      masterPassword: state.unifiedProfile.masterPassword || cloudUnified?.masterPassword || "",
      perSiteDerived: cloudUnified?.perSiteDerived ?? state.unifiedProfile.perSiteDerived,
    };
    activeVaultCryptoKey = vaultKey;
    pendingCloudCipher = null;
    await cacheVaultKeyInSession(vaultKey);
    state = {
      ...state,
      vault: merged,
      unifiedProfile: mergedUnified,
      authToken: resp.token,
      authUser: resp.user,
      authUnlocked: true,
      syncStatus: "synced",
      syncError: null,
    };
    persist();
    emit();

    // If local browser had additional stations not yet in cloud, push merged ciphertext back
    if (merged.length > cloudEntries.length) {
      await appStore.syncCloudVaultNow();
    }
    return resp.user;
  },

  async unlockVaultSession(password: string) {
    if (!state.authUser) throw new Error("未登录账号");
    const vaultKey = await deriveVaultKey(password, state.authUser.vaultSalt);
    if (pendingCloudCipher) {
      const dec = await decryptVaultJson<{
        v?: number;
        unifiedProfile?: Partial<UnifiedRegProfile>;
        entries?: VaultEntry[];
      }>(vaultKey, pendingCloudCipher.cipher, pendingCloudCipher.iv);
      const cloudEntries = Array.isArray(dec?.entries) ? dec.entries : [];
      const merged = mergeVaultEntries(state.vault, cloudEntries);
      const cu = dec?.unifiedProfile;
      state = {
        ...state,
        vault: merged,
        unifiedProfile: cu
          ? {
              ...state.unifiedProfile,
              email: state.unifiedProfile.email || cu.email || "",
              username: state.unifiedProfile.username || cu.username || "",
              masterPassword: state.unifiedProfile.masterPassword || cu.masterPassword || "",
              perSiteDerived: cu.perSiteDerived ?? state.unifiedProfile.perSiteDerived,
            }
          : state.unifiedProfile,
      };
    }
    activeVaultCryptoKey = vaultKey;
    pendingCloudCipher = null;
    await cacheVaultKeyInSession(vaultKey);
    state = { ...state, authUnlocked: true, syncStatus: "synced", syncError: null };
    persist();
    emit();
  },

  async restoreAuthSession() {
    if (!state.authToken) return;
    try {
      const resp = await authMe(state.authToken);
      const cachedKey = await loadVaultKeyFromSession();
      if (cachedKey) {
        activeVaultCryptoKey = cachedKey;
        let merged = state.vault;
        if (resp.vault.cipher && resp.vault.iv) {
          try {
            const dec = await decryptVaultJson<{
              v?: number;
              unifiedProfile?: Partial<UnifiedRegProfile>;
              entries?: VaultEntry[];
            }>(cachedKey, resp.vault.cipher, resp.vault.iv);
            if (Array.isArray(dec?.entries)) {
              merged = mergeVaultEntries(state.vault, dec.entries);
            }
            if (dec?.unifiedProfile) {
              const cu = dec.unifiedProfile;
              state = {
                ...state,
                unifiedProfile: {
                  ...state.unifiedProfile,
                  email: state.unifiedProfile.email || cu.email || "",
                  username: state.unifiedProfile.username || cu.username || "",
                  masterPassword: state.unifiedProfile.masterPassword || cu.masterPassword || "",
                  perSiteDerived: cu.perSiteDerived ?? state.unifiedProfile.perSiteDerived,
                },
              };
            }
          } catch {
            // key mismatch -> ask to unlock
            activeVaultCryptoKey = null;
            clearVaultKeyFromSession();
          }
        }
        state = {
          ...state,
          vault: merged,
          authUser: resp.user,
          authUnlocked: Boolean(activeVaultCryptoKey),
          syncStatus: activeVaultCryptoKey ? "synced" : "locked",
          syncError: null,
        };
      } else {
        if (resp.vault.cipher && resp.vault.iv) {
          pendingCloudCipher = { cipher: resp.vault.cipher, iv: resp.vault.iv };
        }
        state = {
          ...state,
          authUser: resp.user,
          authUnlocked: false,
          syncStatus: "locked",
          syncError: null,
        };
      }
      persist();
      emit();
    } catch {
      // Expired or invalid session token -> cleanly revert to local mode without losing local data
      clearVaultKeyFromSession();
      activeVaultCryptoKey = null;
      state = {
        ...state,
        authToken: null,
        authUser: null,
        authUnlocked: false,
        syncStatus: "idle",
        syncError: null,
      };
      persist();
      emit();
    }
  },

  async syncCloudVaultNow() {
    const token = state.authToken;
    const user = state.authUser;
    const key = activeVaultCryptoKey;
    if (!token || !user || !key) return;
    state = { ...state, syncStatus: "syncing", syncError: null };
    emit();
    try {
      const enc = await encryptVaultJson(key, {
        v: 2,
        unifiedProfile: state.unifiedProfile,
        entries: state.vault,
      });
      const res = await authSyncVault(token, {
        vaultCipher: enc.cipher,
        vaultIv: enc.iv,
        siteCount: state.vault.length,
        displayName: user.displayName,
      });
      if (!state.authUser) return;
      state = {
        ...state,
        authUser: {
          ...state.authUser,
          vaultVersion: res.vaultVersion,
          siteCount: res.siteCount,
          updatedAt: res.updatedAt,
        },
        syncStatus: "synced",
        syncError: null,
      };
      persist();
      emit();
    } catch (e: unknown) {
      state = {
        ...state,
        syncStatus: "error",
        syncError: e instanceof Error ? e.message : "云端同步失败",
      };
      emit();
    }
  },

  async logoutAccount(clearLocal = false) {
    const tok = state.authToken;
    if (tok) {
      try {
        await authLogout(tok);
      } catch {
        // ignore network errors on logout
      }
    }
    if (syncTimer) clearTimeout(syncTimer);
    activeVaultCryptoKey = null;
    pendingCloudCipher = null;
    clearVaultKeyFromSession();
    state = {
      ...state,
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
    };
    persist();
    if (clearLocal) {
      try {
        localStorage.removeItem(LS_VAULT);
        localStorage.removeItem(LS_UNIFIED);
        localStorage.removeItem(LS_MON);
        localStorage.removeItem(LS_CAPS);
        localStorage.removeItem(LS_CMP);
        localStorage.removeItem("rc_v2_compare");
      } catch {
        // ignore storage errors
      }
    }
    emit();
  },
};

export function useAppStore() {
  return useSyncExternalStore(appStore.subscribe, appStore.getSnapshot);
}
