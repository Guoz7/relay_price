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
  kind: "browse" | "ping" | "key_test";
  ok: boolean;
  ms: number;
  detail: string;
  ts: string;
}

interface AppLocalState {
  compare: string[];
  vault: VaultEntry[];
  monitorLog: MonitorEvent[];
  miniBrowser: { domain: string; name: string } | null;
  keyTester: { domain: string; name: string; baseUrl?: string } | null;
  cmdOpen: boolean;
}

const LS_CMP = "rc_v2_cmp";
const LS_VAULT = "rc_v2_vault";
const LS_MON = "rc_v2_monitor";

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
  miniBrowser: null,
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
  } catch {
    // ignore private mode quota errors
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
    state = { ...state, miniBrowser: { domain, name } };
    emit();
  },
  closeMiniBrowser() {
    state = { ...state, miniBrowser: null };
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
