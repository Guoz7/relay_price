import { useSyncExternalStore } from "react";

export interface VaultTestSnapshot {
  ok: boolean;
  elapsedMs: number;
  httpStatus: number;
  model: string;
  returnedModel?: string | null;
  error?: string;
  testedAt: string;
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
  lastTest?: VaultTestSnapshot | null;
  savedAt: string;
}

export interface PromoPosterRequest {
  sites: Array<{ domain: string; name: string }>;
  title?: string;
  subtitle?: string;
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

interface AppLocalState {
  compare: string[];
  vault: VaultEntry[];
  monitorLog: MonitorEvent[];
  workspaceTabs: OpenSiteTab[];
  workspaceActive: string | null;
  workspaceOpen: boolean;
  workspaceLayout: WorkspaceLayout;
  localCaptures: LocalCapture[];
  keyTester: { domain: string; name: string; baseUrl?: string } | null;
  promoPoster: PromoPosterRequest | null;
  cmdOpen: boolean;
}

const LS_CMP = "rc_v2_cmp";
const LS_VAULT = "rc_v2_vault";
const LS_MON = "rc_v2_monitor";
const LS_CAPS = "rc_v2_captures";

function readLs<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

let state: AppLocalState = {
  compare: readLs<string[]>(LS_CMP, []),
  vault: readLs<VaultEntry[]>(LS_VAULT, []),
  monitorLog: readLs<MonitorEvent[]>(LS_MON, []),
  workspaceTabs: [],
  workspaceActive: null,
  workspaceOpen: false,
  workspaceLayout: "single",
  localCaptures: readLs<LocalCapture[]>(LS_CAPS, []),
  keyTester: null,
  promoPoster: null,
  cmdOpen: false,
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

function persist() {
  try {
    localStorage.setItem(LS_CMP, JSON.stringify(state.compare.slice(0, 4)));
    localStorage.setItem(LS_VAULT, JSON.stringify(state.vault.slice(0, 50)));
    localStorage.setItem(LS_MON, JSON.stringify(state.monitorLog.slice(0, 80)));
    localStorage.setItem(LS_CAPS, JSON.stringify(state.localCaptures.slice(0, 12)));
  } catch {
    // ignore private mode / storage quota errors
  }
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
  openPromoPoster(sites: Array<{ domain: string; name: string }>, title?: string, subtitle?: string) {
    const clean = sites
      .map((s) => ({ domain: s.domain.trim().toLowerCase(), name: (s.name || s.domain).trim() }))
      .filter((s) => s.domain.includes("."))
      .slice(0, 4);
    if (clean.length === 0) return;
    state = { ...state, promoPoster: { sites: clean, title, subtitle } };
    emit();
  },
  closePromoPoster() {
    state = { ...state, promoPoster: null };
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
  upsertVault(entry: Omit<VaultEntry, "savedAt">) {
    const prev = state.vault.find((x) => x.domain === entry.domain);
    const rest = state.vault.filter((x) => x.domain !== entry.domain);
    state = {
      ...state,
      vault: [
        {
          ...prev,
          ...entry,
          lastTest: entry.lastTest !== undefined ? entry.lastTest : prev?.lastTest ?? null,
          savedAt: new Date().toISOString(),
        },
        ...rest,
      ],
    };
    persist();
    emit();
  },
  updateVaultTest(domain: string, test: VaultTestSnapshot) {
    state = {
      ...state,
      vault: state.vault.map((x) => (x.domain === domain ? { ...x, lastTest: test } : x)),
    };
    persist();
    emit();
  },
  importVaultEntries(entries: VaultEntry[]) {
    const byDom = new Map(state.vault.map((v) => [v.domain, v]));
    for (const e of entries) {
      if (e && typeof e.domain === "string" && e.domain.includes(".") && typeof e.apiKey === "string") {
        byDom.set(e.domain.trim().toLowerCase(), {
          domain: e.domain.trim().toLowerCase(),
          name: String(e.name || e.domain).slice(0, 64),
          baseUrl: String(e.baseUrl || `https://${e.domain}`).slice(0, 180),
          apiKey: e.apiKey.trim(),
          note: String(e.note || "").slice(0, 120),
          model: e.model ? String(e.model).slice(0, 80) : undefined,
          protocol: e.protocol === "anthropic" ? "anthropic" : "openai",
          tag: e.tag ? String(e.tag).slice(0, 20) : undefined,
          lastTest: e.lastTest ?? null,
          savedAt: e.savedAt || new Date().toISOString(),
        });
      }
    }
    state = { ...state, vault: Array.from(byDom.values()).slice(0, 50) };
    persist();
    emit();
  },
  removeVault(domain: string) {
    state = { ...state, vault: state.vault.filter((x) => x.domain !== domain) };
    persist();
    emit();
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
};

export function useAppStore() {
  return useSyncExternalStore(appStore.subscribe, appStore.getSnapshot);
}
