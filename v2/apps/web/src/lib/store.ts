import { useSyncExternalStore } from "react";

export interface VaultEntry {
  domain: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  note: string;
  savedAt: string;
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
    const rest = state.vault.filter((x) => x.domain !== entry.domain);
    state = {
      ...state,
      vault: [{ ...entry, savedAt: new Date().toISOString() }, ...rest],
    };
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
