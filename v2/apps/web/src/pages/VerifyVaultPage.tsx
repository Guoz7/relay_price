import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  BellRing,
  CalendarCheck,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Grid2x2,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Unlink,
  Upload,
  UserPlus,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  classifyTimestampFreshness,
  fmtMoney,
  fmtRank,
  fmtSecZh,
  formatRelativeTime,
  RADAR_TICKET_RE,
  type SiteDetailResponse,
} from "@relay/shared";
import {
  checkVaultAlerts,
  fetchLeaderboard,
  fetchSiteDetail,
  fetchVaultAlertPrefs,
  getCachedReveal,
  isMaskedDomain,
  type KeyVerifyResult,
  revealSite,
  verifyApiKey,
  type WelfareWebhookStatus,
} from "../lib/api";
import {
  appStore,
  getLocalDateStr,
  resolveManagedSitePassword,
  type SiteLoginMethod,
  type SiteUsageStatus,
  useAppStore,
  type VaultEntry,
  type VaultKeyItem,
} from "../lib/store";
import { reliableAlternativesHref, VaultAlertsPanel } from "../components/VaultAlertsPanel";
import { DisposableSandboxPanel } from "../components/DisposableSandboxPanel";
import { VaultExportHelper } from "../components/VaultExportHelper";
import { ToolsSubNav } from "../components/ToolsSubNav";
import { downloadCsvFile } from "../lib/csv";
import {
  V3EmptyState,
  V3PageHeader,
  V3SegmentedControl,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
import { HeartbeatBarChart, LatencyBadge, ScoreRingGauge } from "../components/MarketDataVisuals";
import {
  copyTextSafe,
  getEntryKeys,
  LOGIN_METHODS,
  maskCompactKey,
  productionAltHref,
  STATUS_META,
  VAULT_TAGS,
  VaultInspectorPanel,
  type HealthyFallbackKey,
  type InspectorFocusIntent,
} from "../components/VaultInspectorPanel";

type PresetId = "recommend" | "free" | "claude" | "scale";
type VaultSortBy = "default" | "fastest" | "score" | "updated";
type VerifyPageMode = "vault" | "disposable";

const PRESETS: Array<{
  id: PresetId;
  label: string;
  desc: string;
  query: { sort: string; onlyFree?: boolean; onlyClaudeCode?: boolean };
}> = [
  {
    id: "recommend",
    label: "稳妥推荐 Top 4",
    desc: "30天在线率高 + 综合口碑稳，适合作为主力与备用组合",
    query: { sort: "recommend" },
  },
  {
    id: "free",
    label: "免费试水 4 站",
    desc: "带免费额度或白嫖模型，先 4 窗开号测速再决定充值",
    query: { sort: "recommend", onlyFree: true },
  },
  {
    id: "claude",
    label: "Claude Code 专享",
    desc: "支持 Anthropic 原生协议，适配 Claude Code / Cursor",
    query: { sort: "recommend", onlyClaudeCode: true },
  },
  {
    id: "scale",
    label: "全球热度大站",
    desc: "按 Tranco / CrUX 流量规模排序，高并发老牌站点",
    query: { sort: "scale" },
  },
];

const FREE_STATION_L0_PRESETS = ["glm-5.3", "deepseek-v4.1-flash", "kimi-k3", "glm-5.3-flash"] as const;

function hasPlaintextApiKey(raw?: string | null): boolean {
  const s = (raw || "").trim();
  if (!s || s.length < 8) return false;
  if (/[•*]/.test(s)) return false;
  return true;
}

interface PatrolItemResult {
  domain: string;
  name: string;
  ok: boolean;
  elapsedMs: number;
  httpStatus: number;
  model: string;
  error?: string;
}

function verifyKeyWithAbort(
  body: Parameters<typeof verifyApiKey>[0],
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; result: KeyVerifyResult }> {
  if (signal.aborted) return Promise.resolve({ aborted: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    verifyApiKey(body).then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        resolve(signal.aborted ? { aborted: true } : { aborted: false, result });
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        if (signal.aborted) resolve({ aborted: true });
        else reject(err);
      },
    );
  });
}

function parsePageModeFromSearch(search: string): VerifyPageMode {
  try {
    const sp = new URLSearchParams(search);
    if (sp.get("mode") === "disposable" || sp.get("sandbox") === "1") {
      return "disposable";
    }
  } catch {
    // Ignore malformed query strings
  }
  return "vault";
}

function parseInitialRadarTicket(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = (new URLSearchParams(window.location.search).get("ticket") || "").trim();
    return RADAR_TICKET_RE.test(raw) ? raw : "";
  } catch {
    return "";
  }
}

function mergeRadarWebhook(
  prev: WelfareWebhookStatus | null,
  next: WelfareWebhookStatus | undefined,
): WelfareWebhookStatus | null {
  if (!next || !next.sent) return prev;
  if (prev?.sent && prev.delivered && !next.delivered) return prev;
  return next;
}

/** Matches Tailwind `xl` (1280px) so only one Inspector Panel instance mounts at a time. */
function useXlViewport() {
  const [isXl, setIsXl] = useState(
    () => typeof window === "undefined" || window.matchMedia("(min-width: 80rem)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 80rem)");
    const update = () => setIsXl(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isXl;
}

function useLgViewport() {
  const [isLg, setIsLg] = useState(
    () => typeof window === "undefined" || window.matchMedia("(min-width: 64rem)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 64rem)");
    const update = () => setIsLg(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isLg;
}

function isRowInteractiveClick(event: MouseEvent<HTMLElement>): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.detail > 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  if (
    target.closest(
      'a,button,input,label,select,textarea,summary,details,[contenteditable],[role="button"],[role="link"],[role="menu"],[role="menuitem"]',
    )
  ) {
    return false;
  }
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
    const anchorInRow = sel.anchorNode ? event.currentTarget.contains(sel.anchorNode) : false;
    const focusInRow = sel.focusNode ? event.currentTarget.contains(sel.focusNode) : false;
    if (anchorInRow || focusInRow) return false;
  }
  return true;
}

export function VerifyVaultPage() {
  const routeSearch = useSearch();
  const isXl = useXlViewport();
  const isLg = useLgViewport();

  const [pageMode, setPageMode] = useState<VerifyPageMode>(() =>
    parsePageModeFromSearch(routeSearch || (typeof window !== "undefined" ? window.location.search : "")),
  );
  const initialRadarTicket = useMemo(() => parseInitialRadarTicket(), []);
  const [radarTicket] = useState<string>(initialRadarTicket);
  const [radarWebhook, setRadarWebhook] = useState<WelfareWebhookStatus | null>(null);

  const {
    vault,
    unifiedProfile,
    monitorLog,
    authUser,
    authToken,
    authUnlocked,
    syncStatus,
    companionExtVersion,
    siteTokenMap,
    authModalOpen,
    configModalOpen,
    inquiryModalOpen,
    cmdOpen,
    workspaceOpen,
    extInstallModalOpen,
    keyTester,
    realShowcase,
  } = useAppStore();

  const hasGlobalOverlayOpen = Boolean(
    authModalOpen ||
      configModalOpen ||
      inquiryModalOpen ||
      cmdOpen ||
      workspaceOpen ||
      extInstallModalOpen ||
      keyTester ||
      realShowcase,
  );

  useEffect(() => {
    const sp = new URLSearchParams(routeSearch);
    if (sp.get("mode") === "disposable" || sp.get("sandbox") === "1") {
      setPageMode("disposable");
    } else if (sp.get("mode") === "vault") {
      setPageMode("vault");
    }
  }, [routeSearch]);

  const switchPageMode = (next: VerifyPageMode) => {
    setPageMode(next);
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      if (next === "disposable") {
        url.searchParams.set("mode", "disposable");
        url.searchParams.delete("sandbox");
      } else {
        url.searchParams.delete("mode");
        url.searchParams.delete("sandbox");
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Ignore history errors
    }
  };

  // Collapsible workspace drawers (all 0px height when closed -> table starts above the fold!)
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [criticalBannerDismissed, setCriticalBannerDismissed] = useState(false);
  const [checkinExpanded, setCheckinExpanded] = useState(false);
  const [manualFormOpen, setManualFormOpen] = useState<boolean>(() => Boolean(initialRadarTicket));
  const [showSpeedChart, setShowSpeedChart] = useState(false);
  const [showMasterPwd, setShowMasterPwd] = useState(false);
  const hasUnifiedConfig = Boolean(
    unifiedProfile.email.trim() || unifiedProfile.username.trim() || unifiedProfile.masterPassword.trim(),
  );
  const [unifiedExpanded, setUnifiedExpanded] = useState(false);
  const [monitorLogOpen, setMonitorLogOpen] = useState<boolean>(() => vault.length === 0);
  const prevVaultLenRef = useRef<number>(vault.length);

  // Master-Detail Inspector selection
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const [inspectorFocus, setInspectorFocus] = useState<InspectorFocusIntent>("default");
  const [inspectorFocusSeq, setInspectorFocusSeq] = useState(0);

  // Top-4 launchpad preset
  const [presetId, setPresetId] = useState<PresetId>("recommend");
  const [revealingMap, setRevealingMap] = useState<Record<string, boolean>>({});
  const [batchRevealing, setBatchRevealing] = useState(false);
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]!;

  useEffect(() => {
    if (prevVaultLenRef.current === 0 && vault.length > 0) {
      setMonitorLogOpen(false);
    }
    prevVaultLenRef.current = vault.length;
  }, [vault.length]);

  // Live recommended top-4 stations for selected preset
  const { data: presetLb, isLoading: presetLoading } = useQuery({
    queryKey: ["verify-preset-lb", preset.id],
    queryFn: () => fetchLeaderboard({ ...preset.query, page: 1 }),
    enabled: pageMode === "vault" && Boolean(authToken),
    staleTime: 120_000,
  });
  const top4 = useMemo(() => (presetLb?.rows ?? []).slice(0, 4), [presetLb]);

  // Live telemetry for every station in user's vault
  const vaultDetailQueries = useQueries({
    queries:
      pageMode === "vault"
        ? vault.map((v) => ({
            queryKey: ["site-detail", v.domain],
            queryFn: () => fetchSiteDetail(v.domain),
            enabled: Boolean(v.domain && !isMaskedDomain(v.domain) && !v.domain.startsWith("rp_")),
            staleTime: 180_000,
            retry: false,
          }))
        : [],
  });

  const detailByDomain = useMemo(() => {
    const map = new Map<string, SiteDetailResponse>();
    vault.forEach((v, idx) => {
      const d = vaultDetailQueries[idx]?.data;
      if (d) map.set(v.domain, d);
    });
    return map;
  }, [vault, vaultDetailQueries]);

  // Shared React Query keys with VaultAlertsPanel (zero duplicate network calls!)
  const alertTargets = useMemo(
    () =>
      vault
        .map((v) => ({ domain: v.domain, name: v.name }))
        .filter((v) => Boolean(v.domain)),
    [vault],
  );
  const alertTargetsKey = useMemo(() => alertTargets.map((t) => t.domain).join(","), [alertTargets]);

  const alertPrefsQ = useQuery({
    queryKey: ["vault-alert-prefs", authUser?.username],
    queryFn: fetchVaultAlertPrefs,
    enabled: pageMode === "vault" && Boolean(authToken),
    staleTime: 60_000,
  });

  const alertThresholdPct = alertPrefsQ.data?.prefs?.hikeThresholdPct || 10;

  const alertsCheckQ = useQuery({
    queryKey: ["vault-alerts", authUser?.username, alertTargetsKey, alertThresholdPct],
    queryFn: () => checkVaultAlerts(alertTargets, alertThresholdPct),
    enabled: pageMode === "vault" && Boolean(authToken),
    staleTime: 60_000,
  });

  const alertCounts = alertsCheckQ.data?.counts ?? { total: 0, priceHikes: 0, outageRisks: 0, priceDrops: 0 };
  const allAlerts = alertsCheckQ.data?.alerts ?? [];
  const stationHealthMap = alertsCheckQ.data?.stationHealth ?? {};
  const urgentAlertCount = alertCounts.outageRisks + alertCounts.priceHikes;
  const criticalAlerts = useMemo(
    () => allAlerts.filter((a) => a.kind === "outage_risk" || (a.severity === "high" && a.kind !== "price_drop")),
    [allAlerts],
  );

  // Vault filters & sort
  const [statusFilter, setStatusFilter] = useState<"all" | SiteUsageStatus>("all");
  const [vaultQuery, setVaultQuery] = useState("");
  const [sortBy, setSortBy] = useState<VaultSortBy>("default");

  const getBestLatencyMs = (v: VaultEntry): number | null => {
    const ks = getEntryKeys(v);
    let bestLive: number | null = null;
    for (const k of ks) {
      if (k.lastTest?.ok && k.lastTest.elapsedMs > 0) {
        if (bestLive == null || k.lastTest.elapsedMs < bestLive) bestLive = k.lastTest.elapsedMs;
      }
    }
    if (bestLive != null) return bestLive;
    const probeMs = detailByDomain.get(v.domain)?.station?.medianMs ?? null;
    return probeMs != null && probeMs > 0 ? probeMs : null;
  };

  const filteredVault = useMemo(() => {
    const q = vaultQuery.trim().toLowerCase();
    const list = vault.filter((v) => {
      const st = v.status ?? (v.apiKey ? "using" : "registered");
      if (statusFilter !== "all" && st !== statusFilter) return false;
      if (!q) return true;
      return (
        v.domain.toLowerCase().includes(q) ||
        v.name.toLowerCase().includes(q) ||
        (detailByDomain.get(v.domain)?.station?.name || "").toLowerCase().includes(q) ||
        (v.accountEmail || "").toLowerCase().includes(q) ||
        (v.accountUsername || "").toLowerCase().includes(q) ||
        (v.note || "").toLowerCase().includes(q) ||
        (v.balanceNote || "").toLowerCase().includes(q) ||
        (v.tag || "").toLowerCase().includes(q)
      );
    });
    if (sortBy === "default") return list;
    return [...list].sort((a, b) => {
      if (sortBy === "fastest") {
        const am = getBestLatencyMs(a);
        const bm = getBestLatencyMs(b);
        if (am == null && bm == null) return 0;
        if (am == null) return 1;
        if (bm == null) return -1;
        return am - bm;
      }
      if (sortBy === "score") {
        const as = detailByDomain.get(a.domain)?.station?.score ?? -1;
        const bs = detailByDomain.get(b.domain)?.station?.score ?? -1;
        return bs - as;
      }
      // updated
      return (Date.parse(b.savedAt || "") || 0) - (Date.parse(a.savedAt || "") || 0);
    });
  }, [vault, statusFilter, vaultQuery, sortBy, detailByDomain]);

  // Resolve selection strictly against filteredVault so Inspector is never orphaned
  const selectedEntry = useMemo(
    () => (selectedDomain ? filteredVault.find((v) => v.domain === selectedDomain) ?? null : null),
    [filteredVault, selectedDomain],
  );

  useEffect(() => {
    if (selectedDomain && !selectedEntry) {
      setSelectedDomain(null);
    }
  }, [selectedDomain, selectedEntry]);

  // Add-site form state
  const [baseUrl, setBaseUrl] = useState(() => (initialRadarTicket ? "https://free.agentied.top" : "https://"));
  const [siteStatus, setSiteStatus] = useState<SiteUsageStatus>("using");
  const [loginMethod, setLoginMethod] = useState<SiteLoginMethod>("email");
  const [accountEmail, setAccountEmail] = useState("");
  const [accountSecret, setAccountSecret] = useState("");
  const [balanceNote, setBalanceNote] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(() => (initialRadarTicket ? "glm-5.3" : "claude-sonnet-5-5"));
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [tag, setTag] = useState("主力");
  const [note, setNote] = useState("");
  const [saveOnTest, setSaveOnTest] = useState(true);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);

  // Testing, patrol, clipboard, menus
  const [testingMap, setTestingMap] = useState<Record<string, boolean>>({});
  const [batchTesting, setBatchTesting] = useState(false);
  const [patrolRunning, setPatrolRunning] = useState(false);
  const [patrolCurrentName, setPatrolCurrentName] = useState<string | null>(null);
  const [patrolProgress, setPatrolProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [patrolResults, setPatrolResults] = useState<PatrolItemResult[]>([]);
  const [patrolStopped, setPatrolStopped] = useState(false);
  const patrolAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);
  const manageMenuRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const patrolByDomain = useMemo(() => {
    const map = new Map<string, PatrolItemResult>();
    for (const r of patrolResults) map.set(r.domain, r);
    return map;
  }, [patrolResults]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      patrolAbortRef.current?.abort();
      patrolAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    patrolAbortRef.current?.abort();
    patrolAbortRef.current = null;
    setPatrolRunning(false);
    setPatrolCurrentName(null);
    setPatrolResults([]);
    setPatrolProgress({ done: 0, total: 0 });
    setPatrolStopped(false);
    setCriticalBannerDismissed(false);
  }, [authUser?.username, authUnlocked]);

  useEffect(() => {
    if (!manageMenuOpen) return;
    const onMouseDown = (e: globalThis.MouseEvent) => {
      if (manageMenuRef.current && !manageMenuRef.current.contains(e.target as Node)) {
        setManageMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setManageMenuOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [manageMenuOpen]);

  const showToast = (msg: string, ms = 4000) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), ms);
  };

  /** Honest clipboard copy — never claims success when write fails. */
  const copyText = async (id: string, text: string, hint?: string) => {
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      if (hint) showToast(hint, 2400);
    } else {
      showToast("浏览器拒绝自动复制，请手动选中复制", 3200);
    }
  };

  const openInspector = (domain: string, focus: InspectorFocusIntent = "default") => {
    if (selectedDomain === domain && focus === "default") {
      setSelectedDomain(null);
      return;
    }
    setSelectedDomain(domain);
    setInspectorFocus(focus);
    setInspectorFocusSeq((n) => n + 1);
  };

  useEffect(() => {
    if (!selectedDomain || manageMenuOpen || hasGlobalOverlayOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable) return;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      setSelectedDomain(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectedDomain, manageMenuOpen, hasGlobalOverlayOpen]);

  const openRealShowcaseWithCapture = (sites: Array<{ domain: string; name: string }>, caption: string) => {
    appStore.openRealShowcase({
      sites,
      style: "frame",
      caption,
    });
  };

  const getKnownRealDomain = (site: { domain: string; siteToken?: string }): string | null => {
    const dom = site.domain.trim();
    if (dom && !isMaskedDomain(dom) && !dom.startsWith("rp_")) return dom.toLowerCase();
    const tok = site.siteToken?.trim();
    const cached = (tok ? getCachedReveal(tok) : null) || getCachedReveal(dom);
    if (cached?.domain && !isMaskedDomain(cached.domain) && !cached.domain.startsWith("rp_")) {
      return cached.domain.trim().toLowerCase();
    }
    const mapped = (tok ? siteTokenMap[tok] : undefined) || siteTokenMap[dom];
    if (mapped && !isMaskedDomain(mapped) && !mapped.startsWith("rp_")) {
      return mapped.toLowerCase();
    }
    return null;
  };

  const getVaultBaseUrl = (v: VaultEntry): string | null => {
    const domain = getKnownRealDomain(v);
    if (!domain || /\brp_/i.test(domain) || !domain.includes(".")) return null;
    const saved = v.baseUrl?.trim();
    return saved && !isMaskedDomain(saved) && !/\brp_/i.test(saved) ? saved : `https://${domain}`;
  };

  const openClientConfigForEntry = (entry: VaultEntry, key?: VaultKeyItem) => {
    const configBaseUrl = getVaultBaseUrl(entry);
    if (!configBaseUrl) {
      showToast("该站点尚未解锁真实域名，暂无法生成配置");
      return;
    }
    const keys = getEntryKeys(entry);
    const activeKey = key ?? keys[0];
    const activeModel = activeKey?.model?.trim() || entry.model?.trim();
    appStore.openConfigGenerator({
      name: detailByDomain.get(entry.domain)?.station?.name || entry.name,
      baseUrl: configBaseUrl,
      apiKey: (activeKey?.apiKey ?? entry.apiKey).trim(),
      model: activeModel,
      rawModel: activeModel,
      group: activeKey?.groupName?.trim() || undefined,
      protocol: activeKey?.protocol ?? entry.protocol ?? "openai",
    });
  };

  const resolveRealSite = async (
    site: { domain: string; name: string; siteToken?: string },
    intent: "register" | "visit" | "open_window" = "register",
  ): Promise<{
    domain: string;
    name: string;
    siteToken?: string;
    registerUrl: string;
    goRegisterUrl: string;
  } | null> => {
    const known = getKnownRealDomain(site);
    const key = (site.siteToken || site.domain).trim();
    const needsReveal = isMaskedDomain(site.domain) || site.domain.startsWith("rp_") || Boolean(site.siteToken);
    if (!needsReveal && known) {
      return {
        domain: known,
        name: site.name,
        siteToken: site.siteToken,
        registerUrl: `https://${known}/register`,
        goRegisterUrl: `https://${known}/register`,
      };
    }
    if (known && intent === "open_window") {
      return {
        domain: known,
        name: site.name,
        siteToken: site.siteToken,
        registerUrl: `https://${known}/register`,
        goRegisterUrl: `https://${known}/register`,
      };
    }
    try {
      const rev = await revealSite(key, intent);
      const realDom = rev.domain.trim().toLowerCase();
      appStore.rememberSiteToken(key, realDom);
      if (site.domain) appStore.rememberSiteToken(site.domain, realDom);
      if (rev.siteToken) appStore.rememberSiteToken(rev.siteToken, realDom);
      return {
        domain: realDom,
        name: site.name,
        siteToken: rev.siteToken || site.siteToken,
        registerUrl: rev.registerUrl || `https://${realDom}/register`,
        goRegisterUrl: rev.goRegisterUrl || rev.registerUrl || `https://${realDom}/register`,
      };
    } catch (err) {
      showToast(err instanceof Error ? err.message : "解锁真实站点地址失败，请稍后再试", 4200);
      return null;
    }
  };

  const tileRegisterPopups = async (sites: Array<{ domain: string; name: string; siteToken?: string }>) => {
    const targets = sites.slice(0, 4);
    if (targets.length === 0) return [];
    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const availLeft = Number.isFinite(scr.availLeft) ? Number(scr.availLeft) : 0;
    const availTop = Number.isFinite(scr.availTop) ? Number(scr.availTop) : 0;
    const sw = Math.max(800, window.screen.availWidth || 1440);
    const sh = Math.max(600, window.screen.availHeight || 900);
    const edgePad = 12;
    const bottomReserve = 24;
    const gap = 10;
    const cols = targets.length <= 1 ? 1 : 2;
    const rows = targets.length <= 2 ? 1 : 2;
    const w = Math.max(420, Math.floor((sw - edgePad * 2 - gap * (cols - 1)) / cols));
    const h = Math.max(360, Math.floor((sh - edgePad - bottomReserve - gap * (rows - 1)) / rows));

    const placeholders = targets.map((t, idx) => {
      const left = Math.round(availLeft + edgePad + (idx % cols) * (w + gap));
      const top = Math.round(availTop + edgePad + Math.floor(idx / cols) * (h + gap));
      const known = getKnownRealDomain(t);
      const features = `popup=yes,width=${w},height=${h},left=${left},top=${top}`;
      if (known && !t.siteToken && !isMaskedDomain(t.domain)) {
        window.open(`https://${known}/register`, `rc_reg_${known}`, `${features},noopener`);
        return null;
      }
      return window.open("about:blank", `rc_reg_${t.siteToken || known || t.domain}`, features);
    });

    const resolvedList = await Promise.all(targets.map((t) => resolveRealSite(t, "register")));
    let navigated = 0;
    resolvedList.forEach((resolved, idx) => {
      const win = placeholders[idx];
      if (!resolved) {
        if (win && !win.closed) win.close();
        return;
      }
      const targetUrl = resolved.goRegisterUrl || resolved.registerUrl || `https://${resolved.domain}/register`;
      if (win && !win.closed) {
        try {
          win.opener = null;
        } catch {
          // ignore
        }
        win.location.replace(targetUrl);
        navigated += 1;
      } else if (!win) {
        navigated += 1;
      }
    });

    if (navigated < targets.length) {
      showToast(`已尝试并排打开 ${targets.length} 个注册页；若浏览器拦截弹窗，请允许弹窗或逐卡点「注册↗」`, 5600);
    } else {
      showToast(`已并排弹出 ${navigated} 个官方注册页，注册完即可登记账号与 Key`, 4200);
    }
    return resolvedList.filter((r): r is NonNullable<typeof r> => Boolean(r));
  };

  const runKeyTest = async (entry: VaultEntry, keyItem?: VaultKeyItem) => {
    const rawKey = (keyItem?.apiKey ?? entry.apiKey).trim();
    if (!rawKey) {
      showToast(`${entry.name} 尚未填写 API Key`, 2800);
      return false;
    }
    const useModel = (keyItem?.model ?? entry.model)?.trim() || "claude-sonnet-5-5";
    const useProto = keyItem?.protocol ?? entry.protocol ?? "openai";
    const testKeyId = keyItem?.id ? `${entry.domain}:${keyItem.id}` : entry.domain;
    setTestingMap((p) => ({ ...p, [testKeyId]: true }));
    try {
      const out = await verifyApiKey({
        baseUrl: entry.baseUrl || `https://${entry.domain}`,
        apiKey: rawKey,
        model: useModel,
        protocol: useProto,
        radarTicket: radarTicket || undefined,
      });
      if (out.welfare_webhook) {
        setRadarWebhook((prev) => mergeRadarWebhook(prev, out.welfare_webhook));
        if (out.welfare_webhook.delivered) {
          showToast(
            out.welfare_webhook.already_unlocked
              ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁"
              : "✓ 已异步解锁公益黑卡 L2 + 海外体验金！",
            5200,
          );
        }
      }
      appStore.updateVaultTest(
        entry.domain,
        {
          ok: out.ok,
          elapsedMs: out.elapsedMs,
          httpStatus: out.httpStatus,
          model: useModel,
          returnedModel: out.returnedModel ?? null,
          error: out.error,
          testedAt: out.checkedAt || new Date().toISOString(),
        },
        keyItem?.id,
      );
      appStore.logMonitor({
        domain: entry.domain,
        name: entry.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${keyItem?.label ? `[${keyItem.label}] ` : ""}${useModel} 通畅 (${fmtSecZh(out.elapsedMs)})`
          : `失败 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
      });
      return out.ok;
    } catch (err) {
      appStore.updateVaultTest(
        entry.domain,
        {
          ok: false,
          elapsedMs: 0,
          httpStatus: 0,
          model: useModel,
          error: err instanceof Error ? err.message : "测试失败",
          testedAt: new Date().toISOString(),
        },
        keyItem?.id,
      );
      return false;
    } finally {
      setTestingMap((p) => ({ ...p, [testKeyId]: false }));
    }
  };

  const handleBatchTestAll = async () => {
    if (patrolRunning) return;
    const tasks: Array<{ entry: VaultEntry; keyItem?: VaultKeyItem }> = [];
    for (const v of filteredVault) {
      const ks = (v.keys ?? []).filter((k) => k.apiKey.trim().length > 0);
      if (ks.length > 0) {
        for (const k of ks) tasks.push({ entry: v, keyItem: k });
      } else if (v.apiKey.trim()) {
        tasks.push({ entry: v });
      }
    }
    if (tasks.length === 0) {
      showToast("当前列表里还没有可测的 API Key，请先为站点录入 Key");
      return;
    }
    setBatchTesting(true);
    try {
      const results = await Promise.all(tasks.map((t) => runKeyTest(t.entry, t.keyItem)));
      const pass = results.filter(Boolean).length;
      showToast(`并发实测完成：${pass}/${tasks.length} 把 Key 连通正常`, 4600);
    } finally {
      setBatchTesting(false);
    }
  };

  const inspectableVaultSites = useMemo(() => {
    const out: Array<{
      entry: VaultEntry;
      keyItem?: VaultKeyItem;
      baseUrl: string;
      apiKey: string;
      model: string;
      protocol: "openai" | "anthropic";
      siteName: string;
    }> = [];
    for (const v of vault) {
      const base = getVaultBaseUrl(v);
      if (!base) continue;
      const plainKeyItem = (v.keys ?? []).find((k) => hasPlaintextApiKey(k.apiKey));
      const rawKey = plainKeyItem ? plainKeyItem.apiKey.trim() : hasPlaintextApiKey(v.apiKey) ? v.apiKey.trim() : "";
      if (!rawKey) continue;
      out.push({
        entry: v,
        keyItem: plainKeyItem,
        baseUrl: base,
        apiKey: rawKey,
        model: (plainKeyItem?.model || v.model || "claude-sonnet-5-5").trim() || "claude-sonnet-5-5",
        protocol: plainKeyItem?.protocol || v.protocol || "openai",
        siteName: detailByDomain.get(v.domain)?.station?.name || v.name,
      });
    }
    return out;
  }, [vault, detailByDomain, siteTokenMap]);

  const handleStopPatrol = () => {
    patrolAbortRef.current?.abort();
    patrolAbortRef.current = null;
    setPatrolStopped(true);
    setPatrolRunning(false);
    setPatrolCurrentName(null);
  };

  const runBatchPatrol = async () => {
    const targets = [...inspectableVaultSites];
    if (targets.length === 0) {
      await handleBatchTestAll();
      return;
    }
    patrolAbortRef.current?.abort();
    const controller = new AbortController();
    patrolAbortRef.current = controller;
    setPatrolRunning(true);
    setPatrolStopped(false);
    setPatrolResults([]);
    setPatrolProgress({ done: 0, total: targets.length });
    setPatrolCurrentName(targets[0]!.siteName);

    let done = 0;
    try {
      for (const target of targets) {
        if (controller.signal.aborted || !mountedRef.current) break;
        setPatrolCurrentName(target.siteName);
        const testKeyId = target.keyItem?.id ? `${target.entry.domain}:${target.keyItem.id}` : target.entry.domain;
        setTestingMap((p) => ({ ...p, [testKeyId]: true }));
        try {
          const outcome = await verifyKeyWithAbort(
            {
              baseUrl: target.baseUrl,
              apiKey: target.apiKey,
              model: target.model,
              protocol: target.protocol,
              radarTicket: radarTicket || undefined,
            },
            controller.signal,
          );
          if (outcome.aborted || controller.signal.aborted || !mountedRef.current) break;
          const out = outcome.result;
          if (out.welfare_webhook) {
            setRadarWebhook((prev) => mergeRadarWebhook(prev, out.welfare_webhook));
          }
          appStore.updateVaultTest(
            target.entry.domain,
            {
              ok: out.ok,
              elapsedMs: out.elapsedMs,
              httpStatus: out.httpStatus,
              model: target.model,
              returnedModel: out.returnedModel ?? null,
              error: out.error,
              testedAt: out.checkedAt || new Date().toISOString(),
            },
            target.keyItem?.id,
          );
          appStore.logMonitor({
            domain: target.entry.domain,
            name: target.siteName,
            kind: "key_test",
            ok: out.ok,
            ms: out.elapsedMs,
            detail: out.ok
              ? `[全库巡检] ${target.model} 通畅 (${fmtSecZh(out.elapsedMs)})`
              : `[全库巡检] 异常 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
          });
          done += 1;
          setPatrolResults((prev) => [
            ...prev,
            {
              domain: target.entry.domain,
              name: target.siteName,
              ok: out.ok,
              elapsedMs: out.elapsedMs,
              httpStatus: out.httpStatus,
              model: target.model,
              error: out.ok
                ? undefined
                : (out.error || out.replyPreview || (out.httpStatus ? `HTTP ${out.httpStatus}` : "连接失败")).slice(
                    0,
                    90,
                  ),
            },
          ]);
          setPatrolProgress({ done, total: targets.length });
        } catch (err) {
          if (controller.signal.aborted || !mountedRef.current) break;
          const errMsg = err instanceof Error ? err.message : "检测失败";
          appStore.updateVaultTest(
            target.entry.domain,
            {
              ok: false,
              elapsedMs: 0,
              httpStatus: 0,
              model: target.model,
              error: errMsg,
              testedAt: new Date().toISOString(),
            },
            target.keyItem?.id,
          );
          done += 1;
          setPatrolResults((prev) => [
            ...prev,
            {
              domain: target.entry.domain,
              name: target.siteName,
              ok: false,
              elapsedMs: 0,
              httpStatus: 0,
              model: target.model,
              error: errMsg.slice(0, 90),
            },
          ]);
          setPatrolProgress({ done, total: targets.length });
        } finally {
          if (mountedRef.current) {
            setTestingMap((p) => ({ ...p, [testKeyId]: false }));
          }
        }
      }
    } finally {
      if (patrolAbortRef.current === controller) patrolAbortRef.current = null;
      if (mountedRef.current) {
        setPatrolRunning(false);
        setPatrolCurrentName(null);
      }
    }
  };

  const patrolOkCount = useMemo(() => patrolResults.filter((r) => r.ok).length, [patrolResults]);
  const patrolFailedItems = useMemo(() => patrolResults.filter((r) => !r.ok), [patrolResults]);

  const parseHost = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    try {
      return new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`).hostname.toLowerCase();
    } catch {
      return trimmed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
    }
  };

  const handleSaveManualOnly = () => {
    const host = parseHost(baseUrl);
    if (!host || !host.includes(".")) {
      showToast("请填写有效的中转站域名或接口地址");
      return;
    }
    const cleanUrl = baseUrl.trim().startsWith("http") ? baseUrl.trim() : `https://${host}`;
    appStore.upsertVault({
      domain: host,
      name: host,
      baseUrl: cleanUrl,
      apiKey: apiKey.trim(),
      status: siteStatus,
      loginMethod,
      accountEmail: accountEmail.trim(),
      accountSecret: accountSecret.trim(),
      balanceNote: balanceNote.trim(),
      note: note.trim(),
      model: model.trim() || "claude-sonnet-5-5",
      protocol,
      tag,
    });
    setSelectedDomain(host);
    setManualFormOpen(false);
    showToast(
      authUser && authUnlocked
        ? `已保存 ${host} 并自动端到端加密同步至云端`
        : `已存入本地密码本：${host}`,
    );
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    const host = parseHost(baseUrl);
    if (!host || !host.includes(".")) {
      showToast("请输入有效的站点地址");
      return;
    }
    if (!apiKey.trim()) {
      handleSaveManualOnly();
      return;
    }
    const cleanUrl = baseUrl.trim().startsWith("http") ? baseUrl.trim() : `https://${host}`;
    setLoading(true);
    setRes(null);
    try {
      const out = await verifyApiKey({
        baseUrl: cleanUrl,
        apiKey: apiKey.trim(),
        model: model.trim(),
        protocol,
        radarTicket: radarTicket || undefined,
      });
      setRes(out);
      if (out.welfare_webhook) {
        setRadarWebhook((prev) => mergeRadarWebhook(prev, out.welfare_webhook));
        if (out.welfare_webhook.delivered) {
          showToast(
            out.welfare_webhook.already_unlocked
              ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁"
              : "✓ 已异步解锁公益黑卡 L2 + 海外体验金！",
            5200,
          );
        }
      }
      const snap = {
        ok: out.ok,
        elapsedMs: out.elapsedMs,
        httpStatus: out.httpStatus,
        model: model.trim() || "claude-sonnet-5-5",
        returnedModel: out.returnedModel ?? null,
        error: out.error,
        testedAt: out.checkedAt || new Date().toISOString(),
      };
      if (saveOnTest) {
        appStore.upsertVault({
          domain: host,
          name: host,
          baseUrl: cleanUrl,
          apiKey: apiKey.trim(),
          status: siteStatus,
          loginMethod,
          accountEmail: accountEmail.trim(),
          accountSecret: accountSecret.trim(),
          balanceNote: balanceNote.trim(),
          note: note.trim(),
          model: snap.model,
          protocol,
          tag,
          lastTest: snap,
        });
      }
      appStore.logMonitor({
        domain: host,
        name: host,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok ? `${snap.model} 通过 (${fmtSecZh(out.elapsedMs)})` : `失败 (${out.httpStatus || "超时"})`,
      });
    } catch (err) {
      setRes({
        ok: false,
        httpStatus: 0,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : "测试失败",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setLoading(false);
    }
  };

  const handleExportJson = () => {
    if (vault.length === 0) {
      showToast("暂无可导出的站点/账号/Key 记录");
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      source: "中转雷达 Personal Vault (Sites + Accounts + Keys)",
      warning: "含个人中转账号与 API Key，请妥善保存在私密本地目录",
      entries: vault,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `relayprice-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${vault.length} 家站点备份 JSON`);
  };

  /** 免费台账 CSV：仅导出站点名/域名/备注/标签/最近验真结果等台账列，绝不含 API Key、账号或密码。 */
  const handleExportCsv = () => {
    if (vault.length === 0) {
      showToast("暂无可导出的站点台账记录");
      return;
    }
    const statusLabel: Record<SiteUsageStatus, string> = {
      using: "使用中",
      registered: "已注册",
      testing: "测试中",
      paused: "已暂停",
    };
    const headers = [
      "站点名",
      "域名",
      "备注",
      "标签",
      "使用状态",
      "协议",
      "Key 数量",
      "最近验真状态",
      "HTTP 状态",
      "延迟(ms)",
      "验真模型",
      "最近验真时间",
      "收藏时间",
    ] as const;
    const rows = vault.map((v) => {
      const snaps = [v.lastTest, ...(v.keys ?? []).map((k) => k.lastTest)].filter(
        (s): s is NonNullable<typeof s> => !!s,
      );
      const last = snaps.sort((a, b) => Date.parse(b.testedAt) - Date.parse(a.testedAt))[0];
      const keyCount = v.keys?.length ?? (v.apiKey ? 1 : 0);
      return [
        v.name,
        v.domain,
        v.note ?? "",
        v.tag ?? "",
        statusLabel[v.status ?? (keyCount > 0 ? "using" : "registered")],
        v.protocol ?? "",
        keyCount,
        last ? (last.ok ? "通过" : "失败") : "未验真",
        last ? last.httpStatus : "",
        last ? Math.round(last.elapsedMs) : "",
        last?.model ?? "",
        last?.testedAt ?? "",
        v.savedAt ?? "",
      ];
    });
    downloadCsvFile(`relayprice-vault-ledger-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    showToast(`已导出 ${vault.length} 家站点台账 CSV（不含 API Key）`);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.entries) ? parsed.entries : [];
        if (list.length === 0) {
          showToast("未识别到有效的站点记录");
          return;
        }
        appStore.importVaultEntries(list);
        showToast(`已导入并合并 ${list.length} 家站点记录`);
      } catch {
        showToast("JSON 文件格式无效");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  // Daily Check-in tracking
  const todayStr = getLocalDateStr();
  const isCheckinTracked = (v: VaultEntry) =>
    v.checkinSupported === true || (v.checkinSupported !== false && v.tag === "免费试");
  const checkinTrackedSites = useMemo(
    () => vault.filter((v) => v.checkinSupported === true || (v.checkinSupported !== false && v.tag === "免费试")),
    [vault],
  );
  const pendingCheckinSites = useMemo(
    () => checkinTrackedSites.filter((v) => v.lastCheckinDate !== todayStr),
    [checkinTrackedSites, todayStr],
  );
  const checkedInSites = useMemo(
    () => checkinTrackedSites.filter((v) => v.lastCheckinDate === todayStr),
    [checkinTrackedSites, todayStr],
  );

  const handleBatchCheckin = () => {
    if (pendingCheckinSites.length === 0) return;
    const isMobile = typeof window !== "undefined" && window.innerWidth < 768;
    if (isMobile) {
      const next = pendingCheckinSites[0]!;
      const stName = detailByDomain.get(next.domain)?.station?.name || next.name;
      appStore.openMiniBrowser(next.domain, stName);
      showToast(`已打开待签到站 ${stName}，签到后点「标已签」即可打卡`);
      return;
    }
    const batch = pendingCheckinSites.slice(0, 4).map((v) => ({
      domain: v.domain,
      name: detailByDomain.get(v.domain)?.station?.name || v.name,
    }));
    appStore.openMultiWorkspace(
      batch,
      batch.length >= 3 ? "grid4" : batch.length === 2 ? "split2" : "single",
    );
    showToast(`已打开 ${batch.length} 个待签到站同屏签到，签完点「标已签」即可打卡`);
  };

  // Precomputed healthy Keys across vault for dead-key fallback routing
  const healthyFallbackKeys = useMemo<HealthyFallbackKey[]>(() => {
    const out: HealthyFallbackKey[] = [];
    for (const v of vault) {
      const siteName = detailByDomain.get(v.domain)?.station?.name || v.name;
      const base = getVaultBaseUrl(v);
      if (!base) continue;
      const ks = v.keys && v.keys.length > 0 ? v.keys : [];
      for (const k of ks) {
        if (k.apiKey.trim() && k.lastTest?.ok) {
          out.push({
            domain: v.domain,
            siteName,
            baseUrl: base,
            keyId: k.id,
            model: k.model || v.model || "claude-sonnet-5-5",
            protocol: k.protocol || v.protocol || "openai",
            elapsedMs: k.lastTest.elapsedMs || 9999,
          });
        }
      }
      if (ks.length === 0 && v.apiKey.trim() && v.lastTest?.ok) {
        out.push({
          domain: v.domain,
          siteName,
          baseUrl: base,
          keyId: "k-primary",
          model: v.model || "claude-sonnet-5-5",
          protocol: v.protocol || "openai",
          elapsedMs: v.lastTest.elapsedMs || 9999,
        });
      }
    }
    return out.sort((a, b) => a.elapsedMs - b.elapsedMs);
  }, [vault, detailByDomain, siteTokenMap]);

  const totalKeyCount = useMemo(
    () => vault.reduce((sum, v) => sum + ((v.keys?.length || 0) > 0 ? v.keys!.length : v.apiKey ? 1 : 0), 0),
    [vault],
  );

  // Telemetry & Speed Comparison Metrics
  const consoleMetrics = useMemo(() => {
    const usingCnt = vault.filter((v) => (v.status ?? (v.apiKey ? "using" : "registered")) === "using").length;
    const managedAcctCnt = vault.filter((v) => {
      if (v.detachUnified) {
        return Boolean(v.accountEmail?.trim() || v.accountUsername?.trim() || v.accountSecret?.trim());
      }
      const email =
        v.accountEmail?.trim() ||
        v.accountUsername?.trim() ||
        unifiedProfile.email.trim() ||
        unifiedProfile.username.trim();
      const secret = v.accountSecret?.trim() || resolveManagedSitePassword(unifiedProfile, v.domain);
      return Boolean(email || secret);
    }).length;

    let passedKeys = 0;
    let testedKeys = 0;
    const speedRows: Array<{
      entry: VaultEntry;
      name: string;
      ms: number | null;
      source: "live" | "probe";
      ok: boolean | null;
      uptime: number | null;
    }> = [];

    for (const v of vault) {
      const det = detailByDomain.get(v.domain);
      const ks = v.keys && v.keys.length > 0 ? v.keys : [];
      let bestLiveMs: number | null = null;
      let anyLiveOk: boolean | null = null;
      for (const k of ks) {
        if (k.lastTest) {
          testedKeys += 1;
          if (k.lastTest.ok) {
            passedKeys += 1;
            anyLiveOk = true;
            if (bestLiveMs == null || k.lastTest.elapsedMs < bestLiveMs) bestLiveMs = k.lastTest.elapsedMs;
          } else if (anyLiveOk == null) {
            anyLiveOk = false;
          }
        }
      }
      if (ks.length === 0 && v.lastTest) {
        testedKeys += 1;
        if (v.lastTest.ok) {
          passedKeys += 1;
          anyLiveOk = true;
          bestLiveMs = v.lastTest.elapsedMs;
        } else {
          anyLiveOk = false;
        }
      }
      const probeMs = det?.station?.medianMs ?? null;
      speedRows.push({
        entry: v,
        name: det?.station?.name || v.name,
        ms: bestLiveMs ?? probeMs,
        source: bestLiveMs != null ? "live" : "probe",
        ok: anyLiveOk,
        uptime: det?.station?.uptime30d ?? null,
      });
    }

    speedRows.sort((a, b) => {
      if (a.ms == null && b.ms == null) return 0;
      if (a.ms == null) return 1;
      if (b.ms == null) return -1;
      return a.ms - b.ms;
    });
    const validMs = speedRows.map((r) => r.ms).filter((m): m is number => m != null && m > 0);
    const avgMs = validMs.length > 0 ? Math.round(validMs.reduce((a, b) => a + b, 0) / validMs.length) : null;
    const maxMs = Math.max(1500, ...validMs);

    return {
      usingCnt,
      managedAcctCnt,
      passedKeys,
      testedKeys,
      avgMs,
      maxMs,
      speedRows,
    };
  }, [vault, detailByDomain, unifiedProfile]);

  const rowQuoteModel = useMemo((): "claude" | "gpt" | "deepseek" => {
    if (presetId === "claude") return "claude";
    if (top4.length === 0) return "claude";
    if (top4.every((r) => Boolean(r.claude))) return "claude";
    if (top4.every((r) => Boolean(r.gpt))) return "gpt";
    if (top4.every((r) => Boolean(r.deepseek))) return "deepseek";
    const claudeCnt = top4.filter((r) => Boolean(r.claude)).length;
    const gptCnt = top4.filter((r) => Boolean(r.gpt)).length;
    const dsCnt = top4.filter((r) => Boolean(r.deepseek)).length;
    if (claudeCnt >= gptCnt && claudeCnt >= dsCnt) return "claude";
    if (gptCnt >= dsCnt) return "gpt";
    return "deepseek";
  }, [presetId, top4]);

  const handleUnifiedBatchRegister = async (
    sites: Array<{ domain: string; name: string; siteToken?: string }>,
    openPopups: boolean,
  ) => {
    if (sites.length === 0) return;
    if (!unifiedProfile.email.trim() && !unifiedProfile.masterPassword.trim()) {
      setToolsExpanded(true);
      setUnifiedExpanded(true);
      showToast("请先在顶部展开的「统一开号身份」填一次邮箱和密码，即可自动托管并批量开号", 4600);
      return;
    }
    setBatchRevealing(true);
    try {
      let provisionedTargets: Array<{ domain: string; name: string; siteToken?: string }>;
      if (openPopups) {
        const resolved = await tileRegisterPopups(sites);
        provisionedTargets = resolved.map((r) => ({ domain: r.domain, name: r.name, siteToken: r.siteToken }));
      } else {
        const resolved = await Promise.all(
          sites.map(async (s) => {
            const known = getKnownRealDomain(s);
            if (known) return { domain: known, name: s.name, siteToken: s.siteToken };
            const r = await resolveRealSite(s, "register");
            return r ? { domain: r.domain, name: r.name, siteToken: r.siteToken } : null;
          }),
        );
        provisionedTargets = resolved.filter((r): r is NonNullable<typeof r> => Boolean(r));
        if (provisionedTargets.length > 0) {
          appStore.openMultiWorkspace(
            provisionedTargets,
            provisionedTargets.length >= 3 ? "grid4" : provisionedTargets.length === 2 ? "split2" : "single",
          );
        }
      }
      if (provisionedTargets.length > 0) {
        appStore.batchProvisionSites(provisionedTargets);
        showToast(
          `已用统一身份为 ${provisionedTargets.length} 家站点自动建档并托管密码（${unifiedProfile.perSiteDerived ? "每站独立派生强密码" : "统一密码"}）`,
          4800,
        );
      }
    } finally {
      setBatchRevealing(false);
    }
  };

  const modeSwitchControl = (
    <V3SegmentedControl<VerifyPageMode>
      ariaLabel="切换密码本或一次性验真沙盒"
      value={pageMode}
      onChange={switchPageMode}
      options={[
        { value: "vault", label: "我的密码本" },
        { value: "disposable", label: "一次性验真沙盒" },
      ]}
    />
  );

  if (pageMode === "disposable") {
    return (
      <div className="min-w-0 space-y-2 pb-10">
        <V3WorkspaceFrame overflowVisible>
          <V3PageHeader
            leading={<ToolsSubNav />}
            title="一次性验真沙盒"
            subtitle="单次透传测 Key，不写密码本，不自动上报"
            actions={modeSwitchControl}
          />
          <DisposableSandboxPanel />
        </V3WorkspaceFrame>
      </div>
    );
  }

  const isSplitOpen = Boolean(isXl && selectedEntry);
  const firstCriticalAlert = criticalAlerts[0] ?? null;

  const renderInspector = (entry: VaultEntry) => {
    const health = stationHealthMap[entry.domain];
    return (
      <VaultInspectorPanel
        key={entry.domain}
        entry={entry}
        detail={detailByDomain.get(entry.domain)}
        unifiedProfile={unifiedProfile}
        hasUnifiedConfig={hasUnifiedConfig}
        configBaseUrl={getVaultBaseUrl(entry)}
        isFlagged={Boolean(health?.isFlagged)}
        flagReason={health?.flagReason}
        todayStr={todayStr}
        isTrackedCheckin={isCheckinTracked(entry)}
        testingMap={testingMap}
        copiedId={copiedId}
        healthyFallbackKeys={healthyFallbackKeys}
        focusIntent={inspectorFocus}
        focusSeq={inspectorFocusSeq}
        onFocusConsumed={() => setInspectorFocus("default")}
        onClose={() => setSelectedDomain(null)}
        onCopy={copyText}
        onRunKeyTest={runKeyTest}
        onOpenClientConfig={openClientConfigForEntry}
        onToast={showToast}
        onDeleted={(dom) => {
          if (selectedDomain === dom) setSelectedDomain(null);
        }}
      />
    );
  };

  const statusFilterOptions = [
    { value: "all" as const, label: "全部", count: vault.length },
    ...(Object.keys(STATUS_META) as SiteUsageStatus[]).map((value) => ({
      value,
      label: STATUS_META[value].label,
      count: vault.filter((v) => (v.status ?? (v.apiKey ? "using" : "registered")) === value).length,
    })),
  ];

  return (
    <div className="min-w-0 space-y-3 pb-10">
      <V3WorkspaceFrame overflowVisible>
        {/* ROW 1 · Compact SaaS Workspace Header */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 dark:border-slate-800">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <ToolsSubNav />
            <h1 className="text-[15.5px] font-semibold tracking-tight text-slate-900 sm:text-[16.5px] dark:text-white">
              密码本与 Key
            </h1>
            {modeSwitchControl}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setManualFormOpen((o) => !o)}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
            >
              {manualFormOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {manualFormOpen ? "收起录入" : "添加站点"}
            </button>

            {patrolRunning ? (
              <button
                type="button"
                onClick={handleStopPatrol}
                className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[12px] font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
              >
                <Square className="h-3 w-3 fill-current" />
                停止测速 ({patrolProgress.done}/{patrolProgress.total})
              </button>
            ) : (
              <button
                type="button"
                disabled={vault.length === 0 || batchTesting}
                onClick={() => void runBatchPatrol()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {batchTesting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Activity className="h-3.5 w-3.5 text-emerald-600" />
                )}
                {batchTesting ? "测速中…" : "批量测速"}
              </button>
            )}

            <button
              type="button"
              aria-expanded={toolsExpanded}
              onClick={() => setToolsExpanded((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                toolsExpanded
                  ? "border-blue-300 bg-blue-50/80 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  authUser && authUnlocked
                    ? "bg-emerald-500"
                    : authUser
                      ? "bg-amber-500"
                      : "bg-slate-300 dark:bg-slate-600"
                }`}
              />
              工具与同步
              {toolsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <Link
              href="/free?tab=invoke"
              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200/90 bg-slate-50/80 px-2.5 py-1.5 text-[12px] font-semibold text-blue-600 transition-colors hover:border-blue-300 hover:bg-blue-50/70 dark:border-slate-700 dark:bg-slate-800/70 dark:text-blue-300"
            >
              聚合直调 ↗
            </Link>
          </div>
        </header>

        {/* ROW 2 · Unified High-Density Telemetry & Action Strip */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-slate-100 bg-slate-50/50 px-3.5 py-1.5 text-[12px] tnum sm:px-4 dark:border-slate-800 dark:bg-slate-950/40">
          {/* Left: Inline compact metrics (zero items cleanly hidden) */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-slate-600 dark:text-slate-300">
            {vault.length > 0 ? (
              <>
                <span>
                  共 <strong className="font-semibold text-slate-900 dark:text-white">{vault.length}</strong> 站
                </span>
                {consoleMetrics.usingCnt > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      主力 <strong className="font-semibold text-emerald-700 dark:text-emerald-400">{consoleMetrics.usingCnt}</strong>
                    </span>
                  </>
                )}
                {consoleMetrics.managedAcctCnt > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      账号 <strong className="font-semibold text-slate-800 dark:text-slate-100">{consoleMetrics.managedAcctCnt}</strong>
                    </span>
                  </>
                )}
                {totalKeyCount > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      Key <strong className="font-semibold text-slate-800 dark:text-slate-100">{totalKeyCount}</strong>
                    </span>
                  </>
                )}
                {consoleMetrics.avgMs != null && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      均响{" "}
                      <strong className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                        {fmtSecZh(consoleMetrics.avgMs)}
                      </strong>
                    </span>
                  </>
                )}
              </>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">本地加密密码本 · 添加站点即可管理账号与 Key</span>
            )}

            <span className="hidden text-slate-300 sm:inline dark:text-slate-700">|</span>
            {authUser && authUnlocked ? (
              <button
                type="button"
                disabled={syncStatus === "syncing"}
                onClick={() => void appStore.syncCloudVaultNow()}
                title={`AES-256 已同步 v${authUser.vaultVersion} (${formatRelativeTime(authUser.updatedAt)})，点击立即同步`}
                className="hidden items-center gap-1 text-[11.5px] text-emerald-700 hover:underline sm:inline-flex dark:text-emerald-400"
              >
                <Cloud className="h-3 w-3 shrink-0" />
                {syncStatus === "syncing" ? "同步中…" : `已同步 v${authUser.vaultVersion}`}
              </button>
            ) : authUser && !authUnlocked ? (
              <button
                type="button"
                onClick={() => appStore.setAuthModalOpen(true)}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-amber-700 hover:underline dark:text-amber-300"
              >
                <Lock className="h-3 w-3" />
                解锁云端
              </button>
            ) : (
              <button
                type="button"
                onClick={() => appStore.setAuthModalOpen(true)}
                className="hidden items-center gap-1 text-[11.5px] text-slate-500 hover:text-blue-600 sm:inline-flex dark:text-slate-400"
              >
                仅本地 · 登录同步
              </button>
            )}
          </div>

          {/* Right: Interactive status pills */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {/* Alerts Pill */}
            <button
              type="button"
              aria-expanded={alertsExpanded}
              onClick={() => setAlertsExpanded((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors ${
                urgentAlertCount > 0
                  ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200/90 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                  : alertCounts.priceDrops > 0
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/90 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                    : alertsExpanded
                      ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900"
                      : "bg-white text-slate-600 ring-1 ring-slate-200/90 hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
              }`}
            >
              {urgentAlertCount > 0 ? (
                <AlertTriangle className="h-3 w-3 shrink-0" />
              ) : (
                <BellRing className="h-3 w-3 shrink-0" />
              )}
              <span>
                {urgentAlertCount > 0
                  ? `异动提醒 (${alertCounts.total})`
                  : alertCounts.priceDrops > 0
                    ? `降价提醒 (${alertCounts.priceDrops})`
                    : "异动监控"}
              </span>
              {alertsExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            {/* Daily Check-In Pill + Direct 4-Window Button */}
            {checkinTrackedSites.length > 0 && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  aria-expanded={checkinExpanded}
                  onClick={() => setCheckinExpanded((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors ${
                    pendingCheckinSites.length > 0
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/90 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                      : "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  <CalendarCheck className="h-3 w-3 shrink-0" />
                  <span>
                    {pendingCheckinSites.length > 0
                      ? `今日待签到 ${pendingCheckinSites.length}/${checkinTrackedSites.length}`
                      : `已全签 ${checkinTrackedSites.length}/${checkinTrackedSites.length}`}
                  </span>
                  {checkinExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
                {pendingCheckinSites.length > 0 && (
                  <button
                    type="button"
                    onClick={handleBatchCheckin}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-700"
                    title="同屏打开最多 4 个待签到站"
                  >
                    <Grid2x2 className="h-3 w-3" />
                    4窗签到
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* SLIM 1-LINE CRITICAL ALERT BANNER (only for risk-isolated / outage / high-severity alerts!) */}
        {firstCriticalAlert && !criticalBannerDismissed && !alertsExpanded && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200/80 bg-rose-50/75 px-3.5 py-1.5 text-[12px] sm:px-4 dark:border-rose-900/70 dark:bg-rose-950/35"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
              <span className="truncate font-semibold text-rose-800 dark:text-rose-200">
                {firstCriticalAlert.title}
              </span>
              <span className="hidden truncate font-mono text-[11px] text-rose-600/80 sm:inline dark:text-rose-300/80">
                {firstCriticalAlert.domain}
              </span>
              {criticalAlerts.length > 1 && (
                <span className="shrink-0 rounded bg-rose-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-900/60 dark:text-rose-200">
                  +{criticalAlerts.length - 1} 项高危
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2 text-[11.5px]">
              <Link
                href={reliableAlternativesHref(firstCriticalAlert.modelSlug?.trim() || firstCriticalAlert.modelName)}
                className="font-medium text-blue-600 hover:underline dark:text-blue-300"
              >
                找更稳平替 →
              </Link>
              <button
                type="button"
                onClick={() => appStore.openConfigGenerator({ name: "Agentied API", baseUrl: "https://agentied.top" })}
                className="rounded-md bg-rose-600 px-2 py-0.5 font-semibold text-white hover:bg-rose-700"
              >
                一键切备用配置 →
              </button>
              <button
                type="button"
                onClick={() => setAlertsExpanded(true)}
                className="font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300"
              >
                全部异动
              </button>
              <button
                type="button"
                onClick={() => setCriticalBannerDismissed(true)}
                aria-label="收起高危提示"
                className="rounded p-0.5 text-rose-400 hover:bg-rose-100 hover:text-rose-700 dark:hover:bg-rose-950"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* COLLAPSIBLE ALERTS PANEL (0px when closed) */}
        {alertsExpanded && (
          <div className="border-b border-slate-100 bg-white dark:border-slate-800 dark:bg-slate-900">
            <VaultAlertsPanel />
          </div>
        )}

        {/* COLLAPSIBLE CHECK-IN QUEUE (0px when closed) */}
        {checkinExpanded && checkinTrackedSites.length > 0 && (
          <div className="border-b border-slate-100 bg-emerald-50/25 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-emerald-950/15">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {pendingCheckinSites.map((v) => {
                  const stName = detailByDomain.get(v.domain)?.station?.name || v.name;
                  return (
                    <div
                      key={v.domain}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200/85 bg-white py-0.5 pl-2 pr-1 text-[11.5px] dark:border-emerald-900/70 dark:bg-slate-900"
                    >
                      <span className="max-w-[120px] truncate font-semibold text-slate-800 dark:text-slate-100" title={v.domain}>
                        {stName}
                      </span>
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(v.domain, stName)}
                        className="rounded px-1.5 py-0.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950/50"
                      >
                        去签到
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          appStore.markSiteCheckedIn(v.domain);
                          showToast(`✓ 已标记 ${stName} 今日签到完成`);
                        }}
                        className="rounded bg-emerald-600 px-1.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
                      >
                        标已签
                      </button>
                    </div>
                  );
                })}
                {checkedInSites.map((v) => {
                  const stName = detailByDomain.get(v.domain)?.station?.name || v.name;
                  return (
                    <span
                      key={v.domain}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
                    >
                      <Check className="h-3 w-3 text-emerald-600" />
                      <span className="max-w-[110px] truncate">{stName}</span>
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={pendingCheckinSites.length === 0}
                onClick={handleBatchCheckin}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
              >
                <Grid2x2 className="h-3.5 w-3.5" />
                4 窗批量签到
              </button>
            </div>
          </div>
        )}

        {/* COLLAPSIBLE TOOLS, SYNC, BACKUP & UNIFIED IDENTITY DRAWER (0px when closed) */}
        {toolsExpanded && (
          <div className="divide-y divide-slate-100 border-b border-slate-100 bg-slate-50/40 px-3.5 py-2.5 text-[12px] sm:px-4 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/35">
            {/* Sync + Quick Tools */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                {authUser && authUnlocked ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <Cloud className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {syncStatus === "syncing"
                        ? "云端同步中…"
                        : `AES-256 已同步 v${authUser.vaultVersion} (${formatRelativeTime(authUser.updatedAt)})`}
                    </span>
                    <button
                      type="button"
                      disabled={syncStatus === "syncing"}
                      onClick={() => void appStore.syncCloudVaultNow()}
                      className="font-semibold text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                    >
                      立即同步
                    </button>
                  </span>
                ) : authUser && !authUnlocked ? (
                  <button
                    type="button"
                    onClick={() => appStore.setAuthModalOpen(true)}
                    className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline dark:text-amber-300"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {authUser.username} 待解锁云端密钥
                  </button>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400">仅本地存储 · 登录后 AES-256 跨端同步</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setUnifiedExpanded((v) => !v)}
                  aria-expanded={unifiedExpanded}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-semibold transition-colors ${
                    unifiedExpanded || hasUnifiedConfig
                      ? "border-indigo-200 bg-indigo-50/80 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  }`}
                >
                  <ShieldCheck className="h-3 w-3" />
                  {hasUnifiedConfig ? "统一开号身份 (已设)" : "统一开号身份"}
                </button>

                <button
                  type="button"
                  onClick={() => appStore.openConfigGenerator()}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <Terminal className="h-3 w-3" />
                  一键配客户端
                </button>

                <button
                  type="button"
                  onClick={() => appStore.setExtInstallModalOpen(true)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-medium ${
                    companionExtVersion
                      ? "border-emerald-200 bg-emerald-50/80 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  }`}
                >
                  {companionExtVersion ? "⚡ 4窗伴侣已连" : "⚡ 安装 4 窗伴侣"}
                </button>

                <Link
                  href="/free"
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-1 text-[11.5px] font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                >
                  + 领免费站
                </Link>

                <button
                  type="button"
                  onClick={() => appStore.setAuthModalOpen(true)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold ${
                    authUser && authUnlocked
                      ? "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      : "bg-blue-600 text-white hover:bg-blue-700"
                  }`}
                >
                  <Settings2 className="h-3 w-3" />
                  {authUser ? (authUnlocked ? "同步设置" : "解锁云端") : "登录同步"}
                </button>
              </div>
            </div>

            {/* Backup, Multi-Window & Batch Unbind Actions */}
            <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
              <button
                type="button"
                disabled={filteredVault.length === 0 || batchTesting || patrolRunning}
                onClick={() => void handleBatchTestAll()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Zap className="h-3 w-3 text-blue-600" />
                并发测全部 Key
              </button>

              <button
                type="button"
                disabled={filteredVault.length === 0}
                onClick={() =>
                  appStore.openMultiWorkspace(
                    filteredVault.slice(0, 4).map((v) => ({ domain: v.domain, name: v.name })),
                    filteredVault.length >= 3 ? "grid4" : filteredVault.length === 2 ? "split2" : "single",
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Grid2x2 className="h-3 w-3" />
                同屏开窗
              </button>

              <button
                type="button"
                disabled={vault.length === 0}
                onClick={() =>
                  void openRealShowcaseWithCapture(
                    filteredVault.slice(0, 4).map((v) => ({ domain: v.domain, name: v.name })),
                    `自用 ${Math.min(4, filteredVault.length)} 家中转站实机稳定性与测速展示`,
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Camera className="h-3 w-3 text-indigo-600" />
                实机截图
              </button>

              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                导出 JSON 备份
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                导出台账 CSV
              </button>

              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Upload className="h-3 w-3" />
                导入 JSON
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportJson}
                className="hidden"
              />

              {/* Batch Unbind & Prune Dropdown */}
              <div className="relative" ref={manageMenuRef}>
                <button
                  type="button"
                  onClick={() => setManageMenuOpen((o) => !o)}
                  aria-expanded={manageMenuOpen}
                  aria-haspopup="menu"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Unlink className="h-3 w-3 text-slate-500" />
                  管理 / 解绑
                  <ChevronDown className={`h-3 w-3 transition-transform ${manageMenuOpen ? "rotate-180" : ""}`} />
                </button>

                {manageMenuOpen && (
                  <div
                    role="menu"
                    aria-label="资产解绑与批处理"
                    className="absolute right-0 z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      disabled={vault.length === 0}
                      onClick={() => {
                        setManageMenuOpen(false);
                        const cnt = appStore.unbindAllUnified();
                        showToast(
                          cnt > 0
                            ? `已将 ${cnt} 家站点解绑统一密码继承，全部转为独立凭据`
                            : "当前所有站点均已为独立凭据",
                        );
                      }}
                      className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100 disabled:opacity-45 dark:hover:bg-slate-800"
                    >
                      <Unlink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                      <div>
                        <div className="font-semibold text-slate-800 dark:text-slate-100">全部解绑统一密码继承</div>
                        <div className="text-[10.5px] text-slate-500">转为独立凭据，修改统一密码不影响已存站</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      disabled={vault.length === 0}
                      onClick={() => {
                        setManageMenuOpen(false);
                        const pruned = appStore.pruneEmptySites();
                        showToast(
                          pruned > 0
                            ? `已清理 ${pruned} 个无账号且无 Key 的空登记站点`
                            : "没有无账号且无 Key 的空登记站点可清理",
                        );
                      }}
                      className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100 disabled:opacity-45 dark:hover:bg-slate-800"
                    >
                      <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <div>
                        <div className="font-semibold text-slate-800 dark:text-slate-100">清理无账号无 Key 空登记站</div>
                        <div className="text-[10.5px] text-slate-500">仅移除空壳站，有账号或 Key 的站完整保留</div>
                      </div>
                    </button>

                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setManageMenuOpen(false);
                        appStore.setAuthModalOpen(true);
                      }}
                      className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <div>
                        <div className="font-semibold text-slate-800 dark:text-slate-100">云端同步与账号解绑设置</div>
                        <div className="text-[10.5px] text-slate-500">断开同步、清空云端备份或注销账号</div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Unified Registration Identity Sub-panel */}
            {unifiedExpanded && (
              <div className="pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px]">
                    <ShieldCheck className="h-3.5 w-3.5 text-indigo-600" />
                    <span className="font-semibold text-slate-800 dark:text-slate-100">统一开号身份</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      一套邮箱与主密码托管多站，可按域名派生 14 位独立强密
                    </span>
                  </div>
                  {unifiedProfile.email.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          "uni:head-email",
                          unifiedProfile.email.trim(),
                          `已复制邮箱 ${unifiedProfile.email.trim()}`,
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copiedId === "uni:head-email" ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      复制邮箱
                    </button>
                  )}
                </div>

                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[1.2fr_0.9fr_1.2fr_auto]">
                  <input
                    type="email"
                    value={unifiedProfile.email}
                    onChange={(e) => appStore.updateUnifiedProfile({ email: e.target.value })}
                    placeholder="统一注册邮箱（如 myname@gmail.com）"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                  <input
                    type="text"
                    value={unifiedProfile.username}
                    onChange={(e) => appStore.updateUnifiedProfile({ username: e.target.value })}
                    placeholder="统一用户名（选填）"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                  <div className="relative flex items-center">
                    <input
                      type={showMasterPwd ? "text" : "password"}
                      value={unifiedProfile.masterPassword}
                      onChange={(e) => appStore.updateUnifiedProfile({ masterPassword: e.target.value })}
                      placeholder="统一注册密码（加密托管）"
                      className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-2.5 pr-8 font-mono text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMasterPwd((s) => !s)}
                      title={showMasterPwd ? "隐藏密码" : "查看密码"}
                      className="absolute right-2 text-slate-400 hover:text-slate-700"
                    >
                      {showMasterPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={unifiedProfile.perSiteDerived}
                      onChange={(e) => appStore.updateUnifiedProfile({ perSiteDerived: e.target.checked })}
                      className="accent-indigo-600"
                    />
                    按站派生独立强密
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {/* LIVE MULTI-SITE PATROL SUMMARY (0px when idle) */}
        {(patrolRunning || patrolResults.length > 0) && (
          <div
            aria-live="polite"
            className="border-b border-slate-100 bg-slate-50/70 px-3.5 py-2 text-[12px] sm:px-4 dark:border-slate-800 dark:bg-slate-950/50"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 tnum">
                {patrolRunning ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      测速中 {patrolProgress.done}/{patrolProgress.total}
                      {patrolCurrentName ? ` · ${patrolCurrentName}` : ""}
                    </span>
                  </>
                ) : (
                  <>
                    {patrolFailedItems.length === 0 ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                    )}
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      {patrolStopped ? "批量测速已停止" : "批量测速完成"}
                    </span>
                  </>
                )}
                <span className="font-semibold text-emerald-700 dark:text-emerald-300">正常 {patrolOkCount}</span>
                <span className="text-slate-300 dark:text-slate-600">/</span>
                <span
                  className={
                    patrolFailedItems.length > 0
                      ? "font-semibold text-rose-600 dark:text-rose-400"
                      : "text-slate-500 dark:text-slate-400"
                  }
                >
                  异常 {patrolFailedItems.length}
                </span>
              </div>

              {!patrolRunning && (
                <button
                  type="button"
                  aria-label="收起测速摘要"
                  onClick={() => {
                    setPatrolResults([]);
                    setPatrolProgress({ done: 0, total: 0 });
                    setPatrolStopped(false);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {patrolFailedItems.length > 0 && (
              <div className="mt-2 divide-y divide-rose-100/80 dark:divide-rose-950/60">
                {patrolFailedItems.map((item) => (
                  <div
                    key={item.domain}
                    className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-rose-500 bg-rose-50/50 px-2.5 py-1 text-[11.5px] dark:bg-rose-950/25"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-semibold text-rose-700 dark:text-rose-300">{item.name}</span>
                      <span className="ml-1.5 font-mono text-[10.5px] text-slate-500">{item.domain}</span>
                      <span className="ml-2 text-rose-600/90 dark:text-rose-300/90">
                        {item.httpStatus ? `HTTP ${item.httpStatus}` : "检测失败"}
                        {item.error ? ` · ${item.error}` : ""}
                      </span>
                    </div>
                    <Link
                      href={productionAltHref(item.model)}
                      className="shrink-0 whitespace-nowrap font-semibold text-blue-600 hover:underline dark:text-blue-300"
                    >
                      找同稳平替 →
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* WELFARE RADAR TICKET STATUS BANNER (preserved for black-card unlock flow) */}
        {(radarTicket || radarWebhook) && (
          <div
            id="v-receipt-banner"
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-[12px] sm:px-4 ${
              radarWebhook?.sent && radarWebhook.delivered
                ? "border-emerald-200 bg-emerald-50/80 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                : radarWebhook?.sent && !radarWebhook.delivered
                  ? "border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                  : "border-emerald-200/80 bg-emerald-50/50 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/25 dark:text-emerald-200"
            }`}
          >
            <div className="min-w-0 flex-1 font-medium">
              {radarWebhook?.sent && radarWebhook.delivered ? (
                radarWebhook.already_unlocked
                  ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁，可直接返回黑卡控制台。"
                  : "✓ 已异步解锁公益黑卡 L2 + 海外体验金！"
              ) : radarWebhook?.sent ? (
                `验真通过，自动回传暂超时（HTTP ${radarWebhook.http_status || "网络"}），请稍候 3 秒或刷新公益黑卡控制台确认。`
              ) : (
                "✓ 已携带公益黑卡验真凭证 · 在下方填入 free.agentied.top API Key（任选 L0 模型）测试通过后自动解锁"
              )}
            </div>
            {radarWebhook?.sent ? (
              <a
                href="https://free.agentied.top/"
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-emerald-700"
              >
                返回黑卡控制台 ↗
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setManualFormOpen(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-[11.5px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
              >
                展开录入测速
              </button>
            )}
          </div>
        )}

        {/* TOAST BANNER */}
        {toast && (
          <div className="flex items-center justify-between gap-2 border-b border-blue-200/80 bg-blue-50/80 px-3.5 py-1.5 text-[12px] font-medium text-blue-800 sm:px-4 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-200">
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="关闭提示"
              className="rounded p-0.5 text-blue-500 hover:bg-blue-100 dark:hover:bg-blue-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* COLLAPSIBLE ADD-SITE FORM (toggled by + 添加站点) */}
        {manualFormOpen && (
          <div className="border-b border-blue-200/80 bg-blue-50/25 px-3.5 py-3 sm:px-4 dark:border-blue-900/70 dark:bg-blue-950/15">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-white">
                <ShieldCheck className="h-4 w-4 shrink-0 text-blue-600" />
                <span>录入中转站点 · 账号与 API Key（支持现场测速）</span>
              </div>
              <button
                type="button"
                onClick={() => setManualFormOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-slate-800"
                aria-label="收起录入表单"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleTest} className="mt-2.5 space-y-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[1.4fr_0.8fr_0.8fr_1fr]">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    站点域名或接口地址
                  </label>
                  <input
                    type="text"
                    required
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">使用状态</label>
                  <select
                    value={siteStatus}
                    onChange={(e) => setSiteStatus(e.target.value as SiteUsageStatus)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="using">主力在用</option>
                    <option value="registered">已注册</option>
                    <option value="testing">试水中</option>
                    <option value="paused">已停用</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">登录方式</label>
                  <select
                    value={loginMethod}
                    onChange={(e) => setLoginMethod(e.target.value as SiteLoginMethod)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    {LOGIN_METHODS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    注册邮箱 / 账号名
                  </label>
                  <input
                    type="text"
                    value={accountEmail}
                    onChange={(e) => setAccountEmail(e.target.value)}
                    placeholder="me@gmail.com"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    账号密码 / 2FA 备忘
                  </label>
                  <input
                    type="password"
                    value={accountSecret}
                    onChange={(e) => setAccountSecret(e.target.value)}
                    placeholder="选填 · 本机端到端加密"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    充值与余额备注
                  </label>
                  <input
                    type="text"
                    value={balanceNote}
                    onChange={(e) => setBalanceNote(e.target.value)}
                    placeholder="如 已充 ¥20 / 免费送 $1"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    API Key（选填 · 填入后可直接测速验真）
                  </label>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-...（可先留空只登记站点和账号）"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">测试模型</label>
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-900"
                  />
                  {(radarTicket || baseUrl.toLowerCase().includes("free.agentied.top")) && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {FREE_STATION_L0_PRESETS.map((presetModel) => (
                        <button
                          key={presetModel}
                          type="button"
                          onClick={() => {
                            setModel(presetModel);
                            if (protocol === "anthropic") setProtocol("openai");
                          }}
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            model.trim() === presetModel
                              ? "bg-emerald-600 text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {presetModel}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">协议格式</label>
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="openai">OpenAI 兼容</option>
                    <option value="anthropic">Anthropic 原生</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">标签</label>
                  <select
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
                  >
                    {VAULT_TAGS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">使用备注</label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="如 官转缓存稳"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={saveOnTest}
                    onChange={(e) => setSaveOnTest(e.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 accent-blue-600"
                  />
                  <span>测速后自动存入密码本（已登录自动 AES-256 同步）</span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveManualOnly}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    直接保存
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    {loading ? "测速中…" : apiKey.trim() ? "测速并入库" : "登记站点与账号"}
                  </button>
                </div>
              </div>
            </form>

            {res && (
              <div
                className={`mt-3 border-l-2 px-3 py-2 text-[12px] ${
                  res.ok
                    ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35"
                    : "border-rose-500 bg-rose-50/70 dark:bg-rose-950/35"
                }`}
              >
                <div className="flex items-center justify-between font-semibold">
                  <span className={`inline-flex items-center gap-1.5 ${res.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                    {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                    {res.ok ? "测试通过" : `测试失败 (HTTP ${res.httpStatus || "超时"})`}
                  </span>
                  <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
                </div>
                {res.returnedModel && (
                  <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                    实际返回模型：<code className="font-mono font-semibold">{res.returnedModel}</code>
                  </div>
                )}
                <div className="mt-1.5 max-w-full overflow-x-auto rounded bg-white/80 px-2 py-1.5 font-mono text-[11px] break-all dark:bg-slate-950/70">
                  {res.error || res.replyPreview}
                </div>
                {res.welfare_webhook?.sent && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      {res.welfare_webhook.delivered
                        ? res.welfare_webhook.already_unlocked
                          ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁"
                          : "✓ 已异步解锁公益黑卡 L2 + 海外体验金"
                        : `验真通过，自动回传暂超时（HTTP ${res.welfare_webhook.http_status || "网络"}），请稍候刷新公益站`}
                    </span>
                    <a
                      href="https://free.agentied.top/"
                      className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700"
                    >
                      返回黑卡控制台 ↗
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* UNIFIED FILTER & SORT TOOLBAR (matches MarketPage.tsx crisp 1-line toolbar) */}
        {vault.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-white px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
            <V3SegmentedControl<typeof statusFilter>
              ariaLabel="按使用状态筛选站点"
              value={statusFilter}
              onChange={setStatusFilter}
              options={statusFilterOptions}
            />

            <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
              <div className="relative min-w-0 flex-1 sm:flex-initial">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={vaultQuery}
                  onChange={(e) => setVaultQuery(e.target.value)}
                  placeholder="搜站点 / 域名 / 账号 / 备注…"
                  className="w-full rounded-md border border-slate-200 bg-slate-50/70 py-1 pl-8 pr-7 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none sm:w-52 dark:border-slate-700 dark:bg-slate-950/70 dark:focus:bg-slate-900"
                />
                {vaultQuery && (
                  <button
                    type="button"
                    onClick={() => setVaultQuery("")}
                    aria-label="清空搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="inline-flex items-center rounded-md border border-slate-200 bg-white px-1.5 text-[11.5px] dark:border-slate-700 dark:bg-slate-900">
                <ArrowUpDown className="mr-1 h-3 w-3 shrink-0 text-slate-400" />
                <select
                  aria-label="排序方式"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as VaultSortBy)}
                  className="bg-transparent py-1 pr-1 text-[11.5px] font-medium text-slate-700 focus:outline-none dark:text-slate-200"
                >
                  <option value="default">默认排序</option>
                  <option value="fastest">响应最快</option>
                  <option value="score">综合分最高</option>
                  <option value="updated">最近更新</option>
                </select>
              </div>

              <button
                type="button"
                onClick={() => setShowSpeedChart((v) => !v)}
                aria-expanded={showSpeedChart}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-semibold transition-colors ${
                  showSpeedChart
                    ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                <BarChart3 className="h-3 w-3" />
                测速对比
              </button>
            </div>
          </div>
        )}

        {/* COLLAPSIBLE SPEED COMPARISON STRIP */}
        {vault.length > 0 && showSpeedChart && (
          <div className="border-b border-slate-100 bg-slate-50/45 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                实时测速 & 30 天在线率横向对比（越短越快 · 优先本机实测）
              </span>
              <button
                type="button"
                onClick={() => setShowSpeedChart(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                收起
              </button>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 xl:grid-cols-2">
              {consoleMetrics.speedRows.slice(0, 8).map((row) => {
                const pct =
                  row.ms != null ? Math.min(100, Math.max(8, Math.round((row.ms / consoleMetrics.maxMs) * 100))) : 12;
                const barCls =
                  row.ok === false
                    ? "bg-rose-500"
                    : row.ms == null
                      ? "bg-slate-300 dark:bg-slate-700"
                      : row.ms <= 1000
                        ? "bg-emerald-500"
                        : row.ms <= 2200
                          ? "bg-blue-500"
                          : "bg-amber-500";
                return (
                  <div
                    key={row.entry.domain}
                    className="grid grid-cols-[110px_1fr_80px_46px] items-center gap-2 text-[11.5px]"
                  >
                    <button
                      type="button"
                      onClick={() => openInspector(row.entry.domain)}
                      className="truncate text-left font-semibold text-slate-800 hover:text-blue-600 dark:text-slate-100"
                      title={row.entry.domain}
                    >
                      {row.name}
                    </button>
                    <div className="flex items-center gap-1.5">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                        <div className={`h-full rounded-full ${barCls}`} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="w-12 shrink-0 text-right font-mono text-[11px] font-semibold text-slate-700 tnum dark:text-slate-200">
                        {row.ok === false ? "失败" : row.ms != null ? fmtSecZh(row.ms) : "待测"}
                      </span>
                    </div>
                    <div className="flex items-center justify-end gap-1 text-[10.5px] tnum">
                      <span
                        className={`rounded px-1 py-0.5 font-medium ${
                          row.source === "live"
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {row.source === "live" ? "实测" : "巡检"}
                      </span>
                      {row.uptime != null && <span className="text-slate-400">{Math.round(row.uptime)}%</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => void runKeyTest(row.entry, row.entry.keys?.[0])}
                      className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      测速
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* CORE SAAS WORKSPACE: HIGH-DENSITY BUSINESS TABLE + SPLIT / INLINE INSPECTOR */}
        {vault.length === 0 ? (
          <V3EmptyState
            icon={<KeyRound className="h-6 w-6" />}
            title="密码本还是空的"
            description="添加常用中转站后，可在此一屏管理账号、API Key、实测响应与客户端配置。"
            action={
              <button
                type="button"
                onClick={() => setManualFormOpen(true)}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                + 添加第一个站点
              </button>
            }
          />
        ) : filteredVault.length === 0 ? (
          <V3EmptyState
            icon={<Search className="h-5 w-5" />}
            title="没有匹配的站点"
            description="当前状态筛选或搜索词下没有符合条件的记录。"
            action={
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("all");
                  setVaultQuery("");
                }}
                className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                重置筛选
              </button>
            }
          />
        ) : (
          <div className={isSplitOpen ? "grid grid-cols-1 xl:grid-cols-12 items-start" : "block"}>
            {/* Left / Full-Width Table Pane */}
            <div
              className={
                isSplitOpen
                  ? "min-w-0 xl:col-span-7 xl:border-r xl:border-slate-100 dark:xl:border-slate-800"
                  : "min-w-0"
              }
            >
              {/* Desktop High-Density Business Table (lg+, zero horizontal overflow at 1280px split) */}
              {isLg ? (
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full table-fixed border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/45 dark:text-slate-400">
                        <th className="py-2 pl-3.5 pr-2">站点</th>
                        <th className={isSplitOpen ? "w-[84px] py-2 px-1.5" : "w-[92px] py-2 px-2"}>状态</th>
                        <th className={isSplitOpen ? "w-[152px] py-2 px-1.5" : "w-[236px] py-2 px-2"}>账号 · API Key</th>
                        <th className={isSplitOpen ? "w-[104px] py-2 px-1.5" : "w-[164px] py-2 px-2"}>在线 · 响应</th>
                        <th
                          className={`py-2 pr-3 text-right whitespace-nowrap ${
                            isSplitOpen ? "w-[116px] pl-1" : "w-[224px] pl-2"
                          }`}
                        >
                          快捷操作
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[12px] dark:divide-slate-800/80">
                      {filteredVault.map((v) => {
                        const det = detailByDomain.get(v.domain);
                        const st = det?.station;
                        const displayName = st?.name || v.name;
                        const muted =
                          classifyTimestampFreshness(st?.fetchedAt, { staleAfterHours: 12, expiredAfterHours: 48 })
                            .state !== "fresh";
                        const inf = ((st?.deepProfile || {}) as Record<string, Record<string, string | undefined>>)
                          .infra || {};
                        const curStatus: SiteUsageStatus = v.status ?? (v.apiKey ? "using" : "registered");
                        const statusMeta = STATUS_META[curStatus];
                        const siteKeys = getEntryKeys(v);
                        const primaryKey = siteKeys[0];
                        const primaryApiKey = (primaryKey?.apiKey || v.apiKey || "").trim();
                        const configBaseUrl = getVaultBaseUrl(v);

                        const isDetached = v.detachUnified === true;
                        const resolvedEmail = isDetached
                          ? (v.accountEmail || v.accountUsername || "").trim()
                          : (
                              v.accountEmail ||
                              v.accountUsername ||
                              unifiedProfile.email ||
                              unifiedProfile.username ||
                              ""
                            ).trim();
                        const methodLabel =
                          LOGIN_METHODS.find((m) => m.id === (v.loginMethod || "email"))?.label || "邮箱密码";

                        const isSelected = selectedDomain === v.domain;
                        const testId = primaryKey ? `${v.domain}:${primaryKey.id}` : v.domain;
                        const isTesting = Boolean(testingMap[testId]);
                        const patrolItem = patrolByDomain.get(v.domain);
                        const liveSnap = primaryKey?.lastTest ?? v.lastTest ?? null;
                        const health = stationHealthMap[v.domain];
                        const isFlagged = Boolean(health?.isFlagged);

                        const infraLabel = [inf.countryLabel, inf.cdn].filter(Boolean).join(" · ");

                        return (
                          <Fragment key={v.domain}>
                            <tr
                              onClick={(e) => {
                                if (!isRowInteractiveClick(e)) return;
                                openInspector(v.domain);
                              }}
                              className={`cursor-pointer transition-colors ${
                                isSelected
                                  ? "border-l-2 border-l-blue-600 bg-blue-50/45 dark:bg-blue-950/30"
                                  : "border-l-2 border-l-transparent hover:bg-slate-50/80 dark:hover:bg-slate-800/35"
                              }`}
                            >
                              {/* Col 1 · 站点 */}
                              <td className="py-2 pl-3 pr-2 align-middle">
                                <div className="flex min-w-0 items-center gap-2">
                                  {st ? (
                                    <ScoreRingGauge score={st.score} isWarn={isFlagged} size={26} />
                                  ) : (
                                    <span className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-bold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                      {(displayName[0] || "S").toUpperCase()}
                                    </span>
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate font-semibold text-slate-900 dark:text-white">
                                        {displayName}
                                      </span>
                                      {isFlagged && (
                                        <span
                                          className="shrink-0 rounded bg-rose-50 px-1 py-[0.5px] text-[9.5px] font-semibold text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                                          title={health?.flagReason || "风险隔离"}
                                        >
                                          隔离
                                        </span>
                                      )}
                                      {!isSplitOpen && v.tag && (
                                        <span className="shrink-0 rounded bg-slate-100 px-1 py-[0.5px] text-[9.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                          {v.tag}
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight text-slate-400">
                                      <span className="truncate font-mono">{v.domain}</span>
                                      {!isSplitOpen && infraLabel && (
                                        <span className="hidden shrink-0 text-[10px] text-slate-400 lg:inline">
                                          · {infraLabel}
                                        </span>
                                      )}
                                      {!isSplitOpen && st?.trafficRank != null && (
                                        <span className="hidden shrink-0 font-mono text-[10px] text-indigo-600/80 xl:inline dark:text-indigo-400">
                                          · {fmtRank(st.trafficRank)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              {/* Col 2 · 状态 */}
                              <td className={isSplitOpen ? "py-2 px-1.5 align-middle" : "py-2 px-2 align-middle"}>
                                <select
                                  aria-label={`${displayName} 使用状态`}
                                  value={curStatus}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    appStore.upsertVault({
                                      ...v,
                                      status: e.target.value as SiteUsageStatus,
                                    })
                                  }
                                  className={`w-full rounded-md border py-0.5 text-[11px] font-semibold focus:outline-none ${
                                    isSplitOpen ? "px-1" : "px-1.5"
                                  } ${statusMeta.selectCls}`}
                                >
                                  <option value="using">主力在用</option>
                                  <option value="registered">已注册</option>
                                  <option value="testing">试水中</option>
                                  <option value="paused">已停用</option>
                                </select>
                              </td>

                              {/* Col 3 · 账号 · API Key */}
                              <td className={isSplitOpen ? "py-2 px-1.5 align-middle" : "py-2 px-2 align-middle"}>
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-1 text-[11.5px] leading-tight">
                                    {resolvedEmail ? (
                                      <span
                                        className="truncate font-mono text-slate-700 dark:text-slate-200"
                                        title={resolvedEmail}
                                      >
                                        {resolvedEmail}
                                      </span>
                                    ) : v.loginMethod && v.loginMethod !== "email" ? (
                                      <span className="text-slate-600 dark:text-slate-300">{methodLabel}</span>
                                    ) : (
                                      <span className="text-slate-400">未填账号</span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1 text-[11px] leading-tight">
                                    {primaryApiKey ? (
                                      <>
                                        <span className="truncate font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                                          {maskCompactKey(primaryApiKey)}
                                        </span>
                                        {siteKeys.length > 1 && (
                                          <span className="shrink-0 rounded bg-slate-100 px-1 py-[0.5px] font-mono text-[9.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                            +{siteKeys.length - 1}
                                          </span>
                                        )}
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void copyText(
                                              `row-key:${v.domain}`,
                                              primaryApiKey,
                                              `已复制 ${displayName} 主 Key`,
                                            );
                                          }}
                                          title="复制主 API Key"
                                          aria-label={`复制 ${displayName} 主 API Key`}
                                          className="inline-flex shrink-0 items-center rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-blue-600 dark:hover:bg-slate-800"
                                        >
                                          {copiedId === `row-key:${v.domain}` ? (
                                            <Check className="h-3 w-3 text-emerald-600" />
                                          ) : (
                                            <Copy className="h-3 w-3" />
                                          )}
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openInspector(v.domain, "add-key");
                                        }}
                                        className="text-[11px] font-medium text-blue-600/85 hover:text-blue-700 hover:underline dark:text-blue-400"
                                      >
                                        + 录入 Key
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </td>

                              {/* Col 4 · 在线 · 响应 */}
                              <td className={isSplitOpen ? "py-2 px-1.5 align-middle tnum" : "py-2 px-2 align-middle tnum"}>
                                <div className="space-y-1">
                                  <div className="flex items-center gap-1">
                                    <HeartbeatBarChart
                                      hbStrip={(st?.hbStrip || "")
                                        .replace(/1/g, "o")
                                        .replace(/0/g, "x")
                                        .replace(/W/g, "s")}
                                      muted={muted}
                                      size="sm"
                                    />
                                    <span className="truncate text-[10.5px] font-semibold text-slate-700 dark:text-slate-200">
                                      {st?.uptime30d != null ? `${Math.round(st.uptime30d)}%` : "待采样"}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    {patrolItem ? (
                                      <span
                                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-[0.5px] font-mono text-[10px] font-semibold ${
                                          patrolItem.ok
                                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                            : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                        }`}
                                        title={patrolItem.error || `巡检模型 ${patrolItem.model}`}
                                      >
                                        {patrolItem.ok
                                          ? fmtSecZh(patrolItem.elapsedMs)
                                          : `HTTP ${patrolItem.httpStatus || "错"}`}
                                      </span>
                                    ) : liveSnap ? (
                                      <span
                                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-[0.5px] font-mono text-[10px] font-semibold ${
                                          liveSnap.ok
                                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                            : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                        }`}
                                        title={liveSnap.error || `实测模型 ${liveSnap.model}`}
                                      >
                                        {liveSnap.ok
                                          ? fmtSecZh(liveSnap.elapsedMs)
                                          : `HTTP ${liveSnap.httpStatus || "错"}`}
                                      </span>
                                    ) : st?.medianMs != null ? (
                                      <LatencyBadge medianMs={st.medianMs} muted={muted} />
                                    ) : (
                                      <span className="text-[10.5px] text-slate-400">待测速</span>
                                    )}
                                  </div>
                                </div>
                              </td>

                              {/* Col 5 · 快捷操作 */}
                              <td
                                className={`py-2 pr-3 align-middle text-right whitespace-nowrap ${
                                  isSplitOpen ? "pl-1" : "pl-2"
                                }`}
                              >
                                <div
                                  className="inline-flex items-center justify-end gap-1"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {!isSplitOpen && (
                                    <button
                                      type="button"
                                      disabled={!primaryApiKey}
                                      onClick={() =>
                                        void copyText(
                                          `act-key:${v.domain}`,
                                          primaryApiKey,
                                          `已复制 ${displayName} 主 Key`,
                                        )
                                      }
                                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
                                    >
                                      {copiedId === `act-key:${v.domain}` ? (
                                        <Check className="h-3 w-3 text-emerald-600" />
                                      ) : (
                                        <Copy className="h-3 w-3" />
                                      )}
                                      复制
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    disabled={!primaryApiKey || isTesting}
                                    onClick={() => void runKeyTest(v, primaryKey)}
                                    aria-label={`测速 ${displayName}`}
                                    className={`inline-flex items-center gap-0.5 rounded py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-blue-950/50 dark:hover:text-blue-300 ${
                                      isSplitOpen ? "px-1" : "px-1.5"
                                    }`}
                                    title={primaryApiKey ? "立即实测主 Key" : "请先录入 API Key"}
                                  >
                                    {isTesting ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                                    ) : (
                                      <Zap className="h-3.5 w-3.5" />
                                    )}
                                    {!isSplitOpen && <span>测速</span>}
                                  </button>

                                  <button
                                    type="button"
                                    disabled={!configBaseUrl}
                                    onClick={() => openClientConfigForEntry(v, primaryKey)}
                                    aria-label={`配端 ${displayName}`}
                                    className={`inline-flex items-center gap-0.5 rounded py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-indigo-950/50 dark:hover:text-indigo-300 ${
                                      isSplitOpen ? "px-1" : "px-1.5"
                                    }`}
                                    title={configBaseUrl ? "生成客户端配置" : "请先解锁真实域名"}
                                  >
                                    <Terminal className="h-3.5 w-3.5" />
                                    {!isSplitOpen && <span>配端</span>}
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => openInspector(v.domain)}
                                    aria-expanded={isSelected}
                                    className={`inline-flex items-center gap-0.5 rounded-md py-1 text-[11px] font-semibold transition-colors ${
                                      isSplitOpen ? "px-1.5" : "px-2"
                                    } ${
                                      isSelected
                                        ? "bg-blue-600 text-white hover:bg-blue-700"
                                        : "border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                    }`}
                                  >
                                    {isSelected ? "收起" : "管理"}
                                    {!isSelected && !isSplitOpen && <ChevronRight className="h-3 w-3" />}
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* Inline Expanded Inspector for md..lg (< xl) */}
                            {!isXl && isSelected && (
                              <tr className="bg-slate-50/40 dark:bg-slate-950/35">
                                <td
                                  colSpan={5}
                                  className="border-l-2 border-l-blue-600 p-0"
                                >
                                  {renderInspector(v)}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* Mobile & Tablet Compact Rows (< lg) */
                <div className="lg:hidden divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredVault.map((v) => {
                    const det = detailByDomain.get(v.domain);
                    const st = det?.station;
                    const displayName = st?.name || v.name;
                    const curStatus: SiteUsageStatus = v.status ?? (v.apiKey ? "using" : "registered");
                    const statusMeta = STATUS_META[curStatus];
                    const siteKeys = getEntryKeys(v);
                    const primaryKey = siteKeys[0];
                    const primaryApiKey = (primaryKey?.apiKey || v.apiKey || "").trim();
                    const isSelected = selectedDomain === v.domain;
                    const testId = primaryKey ? `${v.domain}:${primaryKey.id}` : v.domain;
                    const isTesting = Boolean(testingMap[testId]);
                    const liveSnap = primaryKey?.lastTest ?? v.lastTest ?? null;

                    return (
                      <div key={v.domain} className="min-w-0">
                        <div
                          onClick={(e) => {
                            if (!isRowInteractiveClick(e)) return;
                            openInspector(v.domain);
                          }}
                          className={`px-3.5 py-2.5 transition-colors ${
                            isSelected
                              ? "border-l-2 border-l-blue-600 bg-blue-50/40 dark:bg-blue-950/25"
                              : "border-l-2 border-l-transparent"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              {st && <ScoreRingGauge score={st.score} size={24} />}
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                                  {displayName}
                                </div>
                                <div className="truncate font-mono text-[10.5px] text-slate-400">{v.domain}</div>
                              </div>
                            </div>

                            <select
                              aria-label={`${displayName} 使用状态`}
                              value={curStatus}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                appStore.upsertVault({
                                  ...v,
                                  status: e.target.value as SiteUsageStatus,
                                })
                              }
                              className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${statusMeta.selectCls}`}
                            >
                              <option value="using">主力</option>
                              <option value="registered">已注册</option>
                              <option value="testing">试水</option>
                              <option value="paused">停用</option>
                            </select>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                            <div className="flex min-w-0 items-center gap-1.5 font-mono text-slate-500">
                              {primaryApiKey ? (
                                <>
                                  <span>{maskCompactKey(primaryApiKey)}</span>
                                  {siteKeys.length > 1 && (
                                    <span className="rounded bg-slate-100 px-1 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                      +{siteKeys.length - 1}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span className="font-sans text-slate-400">未存 Key</span>
                              )}
                              {liveSnap && (
                                <span
                                  className={`rounded px-1 py-[0.5px] text-[10px] font-semibold ${
                                    liveSnap.ok
                                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                      : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                  }`}
                                >
                                  {liveSnap.ok ? fmtSecZh(liveSnap.elapsedMs) : `HTTP ${liveSnap.httpStatus || "错"}`}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              {primaryApiKey && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyText(`m-key:${v.domain}`, primaryApiKey, `已复制 ${displayName} 主 Key`)
                                  }
                                  className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                >
                                  {copiedId === `m-key:${v.domain}` ? "已复制" : "复制 Key"}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={!primaryApiKey || isTesting}
                                onClick={() => void runKeyTest(v, primaryKey)}
                                className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                              >
                                {isTesting ? "测速中" : "测速"}
                              </button>
                              <button
                                type="button"
                                onClick={() => openInspector(v.domain)}
                                className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                                  isSelected
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                }`}
                              >
                                {isSelected ? "收起" : "管理"}
                              </button>
                            </div>
                          </div>
                        </div>

                        {isSelected && (
                          <div className="border-t border-slate-100 border-l-2 border-l-blue-600 dark:border-slate-800">
                            {renderInspector(v)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sticky Right SaaS Inspector Panel (xl+) */}
            {isSplitOpen && selectedEntry && (
              <div className="min-w-0 xl:col-span-5 xl:sticky xl:top-14 xl:max-h-[calc(100vh-4.5rem)] xl:overflow-y-auto">
                {renderInspector(selectedEntry)}
              </div>
            )}
          </div>
        )}
      </V3WorkspaceFrame>

      {/* SECONDARY SECTION 1: Recommended Top-4 Multi-Window Launchpad */}
      <V3WorkspaceFrame>
        {!authToken ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px]">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600 text-[10px] font-bold text-white">
                RP
              </span>
              <span className="font-semibold text-slate-900 dark:text-white">
                官方推荐组合 · 4 窗开号与实测
              </span>
              <div className="hidden items-center gap-1 text-[11px] text-slate-500 md:flex dark:text-slate-400">
                {PRESETS.map((p, idx) => (
                  <span key={p.id}>
                    {idx > 0 ? "· " : ""}
                    {p.label}
                  </span>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => appStore.openAuthGate("登录后解锁官方推荐组合与一键 4 窗并排试水", "login")}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/75 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800"
            >
              <Lock className="h-3 w-3" />
              登录解锁 Top 4
            </button>
          </div>
        ) : (
          <div className="p-3.5 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600 text-[10px] font-bold text-white">
                  RP
                </span>
                <h2 className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  官方推荐组合 · 一键并行 4 窗注册与实测
                </h2>
                <span className="hidden text-[11px] text-slate-500 xl:inline dark:text-slate-400">{preset.desc}</span>
              </div>

              <V3SegmentedControl<PresetId>
                ariaLabel="推荐组合"
                value={presetId}
                options={PRESETS.map((p) => ({ value: p.id, label: p.label, title: p.desc }))}
                onChange={setPresetId}
              />
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {presetLoading && top4.length === 0
                ? Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-28 animate-pulse motion-reduce:animate-none rounded-xl border border-slate-200/75 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
                    />
                  ))
                : top4.map((row, idx) => {
                    const knownDom = getKnownRealDomain(row);
                    const vaultMatchDom = knownDom || row.domain;
                    const saved = vault.find((v) => v.domain === vaultMatchDom);
                    const unifiedQuote = row[rowQuoteModel];
                    const unifiedModelLabel =
                      rowQuoteModel === "claude" ? "Claude" : rowQuoteModel === "gpt" ? "GPT" : "DeepSeek";
                    const cardEmail = saved?.detachUnified
                      ? (saved.accountEmail || saved.accountUsername || "").trim()
                      : (
                          saved?.accountEmail ||
                          saved?.accountUsername ||
                          unifiedProfile.email ||
                          unifiedProfile.username ||
                          ""
                        ).trim();
                    const cardPwd = saved?.detachUnified
                      ? (saved.accountSecret || "").trim()
                      : (
                          saved?.accountSecret ||
                          (knownDom ? resolveManagedSitePassword(unifiedProfile, knownDom) : "") ||
                          ""
                        ).trim();
                    const showDerivedCopy = Boolean(
                      cardPwd || (!saved?.detachUnified && unifiedProfile.masterPassword.trim()),
                    );
                    const cardBusyKey = row.siteToken || row.domain;
                    const isCardBusy = Boolean(revealingMap[cardBusyKey]);

                    const setCardBusy = (busy: boolean) =>
                      setRevealingMap((prev) => ({ ...prev, [cardBusyKey]: busy }));

                    return (
                      <div
                        key={row.siteToken || row.domain}
                        className="flex min-w-0 flex-col justify-between rounded-xl border border-slate-200/85 bg-slate-50/45 p-2.5 transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950/45 dark:hover:border-blue-700"
                      >
                        <div className="min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-900 font-mono text-[10px] font-bold text-white dark:bg-blue-600">
                                  #{idx + 1}
                                </span>
                                <Link
                                  href={`/s/${encodeURIComponent(row.siteToken || row.domain)}`}
                                  className="truncate text-[12.5px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white"
                                >
                                  {row.name}
                                </Link>
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-400">
                                {knownDom || row.domain}
                              </div>
                            </div>
                            <ScoreRingGauge score={row.score} size={26} />
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] tnum">
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                (row.uptime30d ?? 0) >= 98
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                              }`}
                            >
                              30天 {row.uptime30d != null ? `${Math.round(row.uptime30d)}%` : "监测中"}
                            </span>
                            {row.medianMs != null && (
                              <span className="rounded bg-white px-1.5 py-0.5 font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                                {fmtSecZh(row.medianMs)}
                              </span>
                            )}
                            {row.trafficRank != null && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                {fmtRank(row.trafficRank)}
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 flex items-center justify-between text-[11px] tnum">
                            <span className="text-slate-500">{unifiedModelLabel} 单价</span>
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                              {unifiedQuote?.inCny != null ? `${fmtMoney(unifiedQuote.inCny)}/M起` : "暂无报价"}
                            </span>
                          </div>

                          {(cardEmail || showDerivedCopy) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-slate-200/60 pt-1.5 dark:border-slate-800">
                              {cardEmail && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyText(`rec-mail:${cardBusyKey}`, cardEmail, `已复制邮箱 ${cardEmail}`)
                                  }
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                >
                                  {copiedId === `rec-mail:${cardBusyKey}` ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  复制邮箱
                                </button>
                              )}
                              {showDerivedCopy && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (cardPwd) {
                                      await copyText(`rec-pwd:${cardBusyKey}`, cardPwd, `已复制 ${row.name} 专属密码`);
                                      return;
                                    }
                                    setCardBusy(true);
                                    try {
                                      const resolved = await resolveRealSite(row, "register");
                                      if (!resolved) return;
                                      const pwd = resolveManagedSitePassword(unifiedProfile, resolved.domain);
                                      if (pwd) {
                                        await copyText(`rec-pwd:${cardBusyKey}`, pwd, `已复制 ${row.name} 专属密码`);
                                      }
                                    } finally {
                                      setCardBusy(false);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                                >
                                  {copiedId === `rec-pwd:${cardBusyKey}` ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <KeyRound className="h-3 w-3" />
                                  )}
                                  复制密码
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="mt-2 flex items-center gap-1 border-t border-slate-200/60 pt-1.5 dark:border-slate-800">
                          <button
                            type="button"
                            disabled={isCardBusy}
                            onClick={async () => {
                              if (!isMaskedDomain(row.domain) && !row.domain.startsWith("rp_") && !row.siteToken) {
                                window.open(
                                  `https://${row.domain}/register`,
                                  `rc_reg_${row.domain}`,
                                  "width=1080,height=760,noopener",
                                );
                                return;
                              }
                              const placeholder = window.open(
                                "about:blank",
                                `rc_reg_${row.siteToken || row.domain}`,
                                "width=1080,height=760",
                              );
                              setCardBusy(true);
                              try {
                                const resolved = await resolveRealSite(row, "register");
                                if (!resolved) {
                                  if (placeholder && !placeholder.closed) placeholder.close();
                                  return;
                                }
                                const targetUrl =
                                  resolved.goRegisterUrl ||
                                  resolved.registerUrl ||
                                  `https://${resolved.domain}/register`;
                                if (placeholder && !placeholder.closed) {
                                  try {
                                    placeholder.opener = null;
                                  } catch {
                                    // ignore
                                  }
                                  placeholder.location.replace(targetUrl);
                                } else {
                                  window.open(targetUrl, `rc_reg_${resolved.domain}`, "width=1080,height=760,noopener");
                                }
                              } finally {
                                setCardBusy(false);
                              }
                            }}
                            className="inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60 dark:bg-blue-950/60 dark:text-blue-300"
                          >
                            <UserPlus className="h-3 w-3" />
                            注册↗
                          </button>

                          <button
                            type="button"
                            disabled={isCardBusy}
                            onClick={async () => {
                              if (knownDom) {
                                appStore.openMiniBrowser(knownDom, row.name, row.siteToken);
                                return;
                              }
                              setCardBusy(true);
                              try {
                                const resolved = await resolveRealSite(row, "register");
                                if (resolved) {
                                  appStore.openMiniBrowser(resolved.domain, row.name, resolved.siteToken);
                                }
                              } finally {
                                setCardBusy(false);
                              }
                            }}
                            className="inline-flex shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            开窗
                          </button>

                          <button
                            type="button"
                            disabled={isCardBusy}
                            onClick={async () => {
                              if (saved) {
                                appStore.openKeyTester(saved.domain, row.name, saved.baseUrl || `https://${saved.domain}`);
                                return;
                              }
                              let realDom = knownDom;
                              if (!realDom) {
                                setCardBusy(true);
                                try {
                                  const resolved = await resolveRealSite(row, "register");
                                  if (!resolved) return;
                                  realDom = resolved.domain;
                                } finally {
                                  setCardBusy(false);
                                }
                              }
                              const existing = appStore.getSnapshot().vault.find((v) => v.domain === realDom);
                              if (existing) {
                                appStore.openKeyTester(
                                  existing.domain,
                                  row.name,
                                  existing.baseUrl || `https://${existing.domain}`,
                                );
                                return;
                              }
                              const regEmail = (unifiedProfile.email || unifiedProfile.username || "").trim();
                              const regPwd = resolveManagedSitePassword(unifiedProfile, realDom).trim();
                              appStore.upsertVault({
                                domain: realDom,
                                name: row.name,
                                baseUrl: `https://${realDom}`,
                                apiKey: "",
                                note: "",
                                status: "registered",
                                loginMethod: "email",
                                accountEmail: regEmail || undefined,
                                accountSecret: regPwd || undefined,
                              });
                              showToast(
                                regEmail || regPwd
                                  ? `已登记 ${row.name}（${realDom}）并同步托管邮箱与密码`
                                  : `已登记 ${row.name}（${realDom}）到密码本`,
                              );
                            }}
                            className="inline-flex shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            {isCardBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : saved ? (
                              saved.lastTest?.ok ? (
                                "✓ 已测"
                              ) : (
                                "测Key"
                              )
                            ) : (
                              "+ 登记"
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <div className="flex items-center gap-1.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                <span>
                  当前组合：<strong className="font-semibold text-slate-900 dark:text-white">{preset.label}</strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={top4.length === 0 || batchRevealing}
                  onClick={() =>
                    void handleUnifiedBatchRegister(
                      top4.map((r) => ({ domain: r.domain, name: r.name, siteToken: r.siteToken })),
                      true,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {batchRevealing ? <Loader2 className="h-3 w-3 animate-spin" /> : <UserPlus className="h-3 w-3" />}
                  统一身份批量开 4 站并托管
                </button>
                <button
                  type="button"
                  disabled={top4.length === 0 || batchRevealing}
                  onClick={async () => {
                    setBatchRevealing(true);
                    try {
                      const resolved = await Promise.all(
                        top4.map(async (r) => {
                          const known = getKnownRealDomain(r);
                          if (known) return { domain: known, name: r.name, siteToken: r.siteToken };
                          const rev = await resolveRealSite(r, "register");
                          return rev ? { domain: rev.domain, name: r.name, siteToken: rev.siteToken } : null;
                        }),
                      );
                      const ready = resolved.filter((x): x is NonNullable<typeof x> => Boolean(x));
                      if (ready.length === 0) return;
                      if (unifiedProfile.email.trim() || unifiedProfile.masterPassword.trim()) {
                        appStore.batchProvisionSites(ready);
                      }
                      appStore.openMultiWorkspace(ready, "grid4");
                    } finally {
                      setBatchRevealing(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Grid2x2 className="h-3 w-3 text-slate-500" />
                  4 窗同屏打开
                </button>
                <button
                  type="button"
                  disabled={top4.length === 0}
                  onClick={() =>
                    openRealShowcaseWithCapture(
                      top4.map((r) => ({ domain: getKnownRealDomain(r) || r.siteToken || r.domain, name: r.name })),
                      `中转雷达实机展示 · ${preset.label}`,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Camera className="h-3 w-3 text-blue-600" />
                  实机截图
                </button>
              </div>
            </div>
          </div>
        )}
      </V3WorkspaceFrame>

      {/* SECONDARY SECTION 2: Zero-Knowledge Probe Targets Exporter */}
      <VaultExportHelper />

      {/* SECONDARY SECTION 3: Local Browser Monitor Log */}
      {monitorLog.length > 0 && (
        <details
          open={monitorLogOpen}
          className="group overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-slate-800 dark:bg-slate-900"
        >
          <summary
            onClick={(e) => {
              e.preventDefault();
              setMonitorLogOpen((v) => !v);
            }}
            className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2 select-none hover:bg-slate-50/70 dark:hover:bg-slate-800/40 [&::-webkit-details-marker]:hidden"
          >
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span className="truncate font-semibold text-slate-900 dark:text-white">本机最近操作记录</span>
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                {monitorLog.length}
              </span>
              <span className="hidden truncate text-[11px] text-slate-400 md:inline">仅存当前设备</span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <span>{monitorLogOpen ? "收起" : "展开"}</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${monitorLogOpen ? "rotate-180" : ""}`} />
            </span>
          </summary>

          <div className="border-t border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
            <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>仅记录本机开窗与测 Key 结果，不上传服务器。</span>
              <button
                type="button"
                onClick={() => {
                  appStore.clearMonitorLog();
                  showToast("已清空本机操作记录");
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 dark:border-slate-700 dark:text-slate-300"
              >
                <Trash2 className="h-3 w-3" />
                清空
              </button>
            </div>
            <ul className="max-h-[240px] divide-y divide-slate-100 overflow-y-auto pr-1 dark:divide-slate-800">
              {monitorLog.slice(0, 25).map((ev) => (
                <li
                  key={ev.id}
                  className="flex min-w-0 items-center justify-between gap-2 py-1.5 text-[11.5px]"
                >
                  <span className="min-w-0 truncate">
                    <span className={ev.ok ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>
                      {ev.ok ? "●" : "✕"}
                    </span>{" "}
                    <strong className="text-slate-800 dark:text-slate-100">{ev.name}</strong> ·{" "}
                    <span className="text-slate-600 dark:text-slate-300">{ev.detail}</span>
                  </span>
                  <span className="ml-2 shrink-0 font-mono text-[10.5px] text-slate-400 tnum">
                    {new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </div>
  );
}
