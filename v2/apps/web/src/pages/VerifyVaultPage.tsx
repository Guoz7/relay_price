import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  Activity,
  BarChart3,
  BellRing,
  CalendarCheck,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  Edit3,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  Grid2x2,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Unlink,
  Upload,
  User,
  UserPlus,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { classifyTimestampFreshness, fmtMoney, fmtRank, fmtSecZh, formatRelativeTime, RADAR_TICKET_RE, type SiteDetailResponse } from "@relay/shared";
import {
  fetchLeaderboard,
  fetchSiteDetail,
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
import { buildClaudeCodeQuickEnv, buildOpenAiQuickEnv } from "../lib/clientConfigTemplates";
import { downloadCsvFile } from "../lib/csv";
import { V3EmptyState, V3KpiStrip, V3PageHeader, V3SegmentedControl, V3SectionHeader, V3Toolbar, V3WorkspaceFrame } from "../components/V3Primitives";
import { HeartbeatBarChart, LatencyBadge, ScoreRingGauge } from "../components/MarketDataVisuals";

type PresetId = "recommend" | "free" | "claude" | "scale";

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

const STATUS_META: Record<SiteUsageStatus, { label: string; cls: string }> = {
  using: {
    label: "主力在用",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
  registered: {
    label: "已注册",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  testing: {
    label: "试水中",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  paused: {
    label: "已停用",
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
  },
};

const LOGIN_METHODS: Array<{ id: SiteLoginMethod; label: string }> = [
  { id: "email", label: "邮箱密码" },
  { id: "github", label: "GitHub" },
  { id: "linuxdo", label: "Linux.do" },
  { id: "google", label: "Google" },
  { id: "wechat", label: "微信/QQ" },
  { id: "other", label: "其他方式" },
];

const VAULT_TAGS = ["主力", "备用", "低价", "免费试"];

function maskSecret(raw: string): string {
  const s = raw.trim();
  if (!s) return "未填写";
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 7)}••••••${s.slice(-4)}`;
}

function hasPlaintextApiKey(raw?: string | null): boolean {
  const s = (raw || "").trim();
  if (!s || s.length < 8) return false;
  if (/[•*]/.test(s)) return false;
  return true;
}

function productionAltHref(model?: string | null, fallbackRoot = false): string {
  const m = (model || "").trim();
  if (m) return `/?model=${encodeURIComponent(m)}&scene=production`;
  return fallbackRoot ? "/" : "/?scene=production";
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

type VerifyPageMode = "vault" | "disposable";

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

const FREE_STATION_L0_PRESETS = ["glm-5.3", "deepseek-v4.1-flash", "kimi-k3", "glm-5.3-flash"] as const;

export function VerifyVaultPage() {
  const routeSearch = useSearch();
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
  } = useAppStore();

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
  const [presetId, setPresetId] = useState<PresetId>("recommend");
  const [revealingMap, setRevealingMap] = useState<Record<string, boolean>>({});
  const [batchRevealing, setBatchRevealing] = useState(false);
  const [showMasterPwd, setShowMasterPwd] = useState(false);
  const hasUnifiedConfig = Boolean(
    unifiedProfile.email.trim() || unifiedProfile.username.trim() || unifiedProfile.masterPassword.trim(),
  );
  const [unifiedExpanded, setUnifiedExpanded] = useState<boolean>(() => hasUnifiedConfig);
  const [manualFormOpen, setManualFormOpen] = useState<boolean>(() => Boolean(initialRadarTicket));
  const [radarPreviewOpen, setRadarPreviewOpen] = useState<boolean>(false);
  const [monitorLogOpen, setMonitorLogOpen] = useState<boolean>(() => vault.length === 0);
  const prevVaultLenRef = useRef<number>(vault.length);
  const [showSpeedChart, setShowSpeedChart] = useState<boolean>(false);
  const [showEditSecret, setShowEditSecret] = useState<boolean>(false);
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]!;

  useEffect(() => {
    if (prevVaultLenRef.current === 0 && vault.length > 0) {
      setMonitorLogOpen(false);
    }
    prevVaultLenRef.current = vault.length;
  }, [vault.length]);

  // Live recommended top-4 stations for selected preset (requires login; disabled in disposable sandbox)
  const { data: presetLb, isLoading: presetLoading } = useQuery({
    queryKey: ["verify-preset-lb", preset.id],
    queryFn: () => fetchLeaderboard({ ...preset.query, page: 1 }),
    enabled: pageMode === "vault" && Boolean(authToken),
    staleTime: 120_000,
  });
  const top4 = useMemo(() => (presetLb?.rows ?? []).slice(0, 4), [presetLb]);

  // Live telemetry for every station in user's vault (never preloaded in disposable sandbox mode)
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

  // Vault filters
  const [statusFilter, setStatusFilter] = useState<"all" | SiteUsageStatus>("all");
  const [vaultQuery, setVaultQuery] = useState("");

  const filteredVault = useMemo(() => {
    const q = vaultQuery.trim().toLowerCase();
    return vault.filter((v) => {
      const st = v.status ?? (v.apiKey ? "using" : "registered");
      if (statusFilter !== "all" && st !== statusFilter) return false;
      if (!q) return true;
      return (
        v.domain.toLowerCase().includes(q) ||
        v.name.toLowerCase().includes(q) ||
        (v.accountEmail || "").toLowerCase().includes(q) ||
        (v.accountUsername || "").toLowerCase().includes(q) ||
        (v.note || "").toLowerCase().includes(q) ||
        (v.balanceNote || "").toLowerCase().includes(q)
      );
    });
  }, [vault, statusFilter, vaultQuery]);

  // Inline editing state per station (account editor & add-key form)
  const [editingAccountDom, setEditingAccountDom] = useState<string | null>(null);
  const [acctForm, setAcctForm] = useState<{
    accountEmail: string;
    loginMethod: SiteLoginMethod;
    accountSecret: string;
    balanceNote: string;
    note: string;
  }>({ accountEmail: "", loginMethod: "email", accountSecret: "", balanceNote: "", note: "" });

  const [addingKeyDom, setAddingKeyDom] = useState<string | null>(null);
  const [newKeyForm, setNewKeyForm] = useState<{
    label: string;
    apiKey: string;
    groupName: string;
    model: string;
    protocol: "openai" | "anthropic";
  }>({ label: "", apiKey: "", groupName: "", model: "claude-sonnet-5-5", protocol: "openai" });

  // Bottom form: Add Used Site + Account + Optional API Key + Live Test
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

  // UI toggles
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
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
  }, [authUser?.username, authUnlocked]);

  useEffect(() => {
    if (!manageMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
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

  const showToast = (msg: string, ms = 4200) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), ms);
  };

  const copyText = async (id: string, text: string, hint?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      if (hint) showToast(hint, 2600);
    } catch {
      showToast("浏览器拒绝自动复制，请手动全选复制", 3200);
    }
  };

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

    // Synchronously reserve popup slots during the click gesture before awaiting revealSite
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
      showToast(`已尝试并排打开 ${targets.length} 个注册页；若浏览器拦截弹窗，请点地址栏「允许弹窗」或逐卡点「注册↗」`, 6000);
    } else {
      showToast(`已并排弹出 ${navigated} 个官方注册页！注册完即可登记账号与 Key 并云端加密同步`, 4500);
    }
    return resolvedList.filter((r): r is NonNullable<typeof r> => Boolean(r));
  };

  const runKeyTest = async (entry: VaultEntry, keyItem?: VaultKeyItem) => {
    const rawKey = (keyItem?.apiKey ?? entry.apiKey).trim();
    if (!rawKey) {
      showToast(`${entry.name} 尚未填写 API Key`, 3000);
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
      showToast("当前列表里还没有可测的 API Key，请先添加 Key 或从上方 4 窗开号拿令牌");
      return;
    }
    setBatchTesting(true);
    try {
      const results = await Promise.all(tasks.map((t) => runKeyTest(t.entry, t.keyItem)));
      const pass = results.filter(Boolean).length;
      showToast(`并发实测完成：${pass}/${tasks.length} 把 Key 连通正常，已更新实测延迟并同步保存`, 5000);
    } finally {
      setBatchTesting(false);
    }
  };

  // Eligible sites for 1-click multi-site key patrol (real domain + plaintext primary Key; zero-hidden!)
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

  const handlePatrolAllKeys = async () => {
    const targets = [...inspectableVaultSites];
    if (targets.length === 0) return;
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
          if (outcome.aborted || controller.signal.aborted || !mountedRef.current) {
            break;
          }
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
          const itemResult: PatrolItemResult = {
            domain: target.entry.domain,
            name: target.siteName,
            ok: out.ok,
            elapsedMs: out.elapsedMs,
            httpStatus: out.httpStatus,
            model: target.model,
            error: out.ok
              ? undefined
              : (out.error || out.replyPreview || (out.httpStatus ? `HTTP ${out.httpStatus}` : "连接失败")).slice(0, 90),
          };
          setPatrolResults((prev) => [...prev, itemResult]);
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
      if (patrolAbortRef.current === controller) {
        patrolAbortRef.current = null;
      }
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
    showToast(
      authUser && authUnlocked
        ? `已保存 ${host} 并自动端到端加密同步至云端`
        : `已存入本机管理舱：${host}（登录右上角账号即可跨设备加密同步）`,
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

  const startEditAccount = (v: VaultEntry) => {
    const isDetached = v.detachUnified === true;
    setEditingAccountDom(v.domain);
    setShowEditSecret(false);
    setAcctForm({
      accountEmail: isDetached
        ? v.accountEmail || v.accountUsername || ""
        : v.accountEmail || unifiedProfile.email.trim() || unifiedProfile.username.trim() || "",
      loginMethod: v.loginMethod || "email",
      accountSecret: isDetached
        ? v.accountSecret || ""
        : v.accountSecret || resolveManagedSitePassword(unifiedProfile, v.domain) || "",
      balanceNote: v.balanceNote || "",
      note: v.note || "",
    });
  };

  const saveEditAccount = (v: VaultEntry) => {
    const nextEmail = acctForm.accountEmail.trim();
    const nextSecret = acctForm.accountSecret.trim();
    const uniEmail = unifiedProfile.email.trim() || unifiedProfile.username.trim();
    const uniSecret = resolveManagedSitePassword(unifiedProfile, v.domain);
    const divergedFromUnified =
      hasUnifiedConfig &&
      ((Boolean(uniEmail) && nextEmail !== uniEmail) || (Boolean(uniSecret) && nextSecret !== uniSecret));

    appStore.upsertVault({
      ...v,
      accountEmail: nextEmail,
      accountUsername: nextEmail ? v.accountUsername : "",
      loginMethod: acctForm.loginMethod,
      accountSecret: nextSecret,
      balanceNote: acctForm.balanceNote.trim(),
      note: acctForm.note.trim(),
      detachUnified: v.detachUnified || divergedFromUnified ? true : v.detachUnified,
    });
    setEditingAccountDom(null);
    showToast(
      !v.detachUnified && divergedFromUnified
        ? `已更新 ${v.name} 的独立账号档案（已自动转为独立凭据）`
        : `已更新 ${v.name} 的账号档案`,
    );
  };

  const handleConfirmAddKey = (v: VaultEntry) => {
    if (!newKeyForm.apiKey.trim()) {
      showToast("请输入 API Key");
      return;
    }
    appStore.addKeyToSite(v.domain, v.name, {
      label: newKeyForm.label.trim() || `Key #${(v.keys?.length || 0) + 1}`,
      apiKey: newKeyForm.apiKey.trim(),
      groupName: newKeyForm.groupName.trim(),
      model: newKeyForm.model.trim() || "claude-sonnet-5-5",
      protocol: newKeyForm.protocol,
    });
    setNewKeyForm({ label: "", apiKey: "", groupName: "", model: "claude-sonnet-5-5", protocol: "openai" });
    setAddingKeyDom(null);
    showToast(`已为 ${v.name} 新增一把 API Key`);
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
    showToast(`已导出 ${vault.length} 家站点（含账号与全部 Key）备份 JSON`);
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

  const totalKeyCount = useMemo(
    () => vault.reduce((sum, v) => sum + ((v.keys?.length || 0) > 0 ? v.keys!.length : v.apiKey ? 1 : 0), 0),
    [vault],
  );

  // Daily Check-in Queue tracking (sites explicitly tracked or tagged "免费试" unless explicitly disabled)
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
      showToast(`已打开待签到站 ${stName}，签到后点「✓ 今日已签」即可打卡`);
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
    showToast(`已打开 ${batch.length} 个待签到站同屏签到，签完点「✓ 标已签」即可打卡`);
  };

  // Precomputed healthy Keys across vault for instant dead-key fallback routing
  const healthyFallbackKeys = useMemo(() => {
    const out: Array<{
      domain: string;
      siteName: string;
      baseUrl: string;
      keyId: string;
      model: string;
      protocol: "openai" | "anthropic";
      elapsedMs: number;
    }> = [];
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

  const buildFallbackSetupHref = (fb: {
    domain: string;
    siteName: string;
    baseUrl: string;
    model: string;
    protocol: "openai" | "anthropic";
  }) => {
    const qs = new URLSearchParams();
    qs.set("mode", fb.domain.includes("agentied.top") ? "onekey" : "custom");
    qs.set("baseUrl", fb.baseUrl);
    qs.set("name", fb.siteName);
    if (fb.model) qs.set("model", fb.model);
    if (fb.protocol) qs.set("protocol", fb.protocol);
    return `/setup?${qs.toString()}`;
  };

  // Visual Console KPI & Latency Chart metrics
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
      fastest: speedRows.find((r) => r.ms != null) ?? null,
      speedRows,
    };
  }, [vault, detailByDomain, unifiedProfile]);

  // Unified quote model across all 4 cards in the current preset row (apples-to-apples pricing!)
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
      setUnifiedExpanded(true);
      showToast("请先在上方展开的「统一开号身份」填一次邮箱和密码，即可自动托管并批量开号！", 4800);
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
          `已用统一身份为 ${provisionedTargets.length} 家站点自动建档并托管密码（${unifiedProfile.perSiteDerived ? "每站独立派生强密码" : "统一密码"}）！`,
          5200,
        );
      }
    } finally {
      setBatchRevealing(false);
    }
  };

  const modeSwitchControl = (
    <V3SegmentedControl<VerifyPageMode>
      ariaLabel="切换密码本或一次性验真沙箱"
      value={pageMode}
      onChange={switchPageMode}
      options={[
        { value: "vault", label: "我的密码本" },
        { value: "disposable", label: "一次性验真沙箱（不存 Key）" },
      ]}
    />
  );

  if (pageMode === "disposable") {
    return (
      <div className="min-w-0 space-y-2 pb-10">
        <V3WorkspaceFrame overflowVisible>
          <V3PageHeader
            leading={<ToolsSubNav />}
            title="一次性验真沙箱"
            subtitle="单次透传测 Key，不写密码本，不自动上报"
            actions={modeSwitchControl}
          />
          <DisposableSandboxPanel />
        </V3WorkspaceFrame>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2 pb-10">
      <V3WorkspaceFrame overflowVisible>
      <V3PageHeader leading={<ToolsSubNav />} title="密码本与 Key" subtitle="管理站点账号、密钥与实测状态" actions={<>{modeSwitchControl}<button type="button" onClick={() => setManualFormOpen((o) => !o)} className="rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white">{manualFormOpen ? "收起录入" : "添加站点"}</button><button type="button" disabled={vault.length === 0 || batchTesting} onClick={handleBatchTestAll} className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">{batchTesting ? "测速中…" : "批量测速"}</button></>} />
      <V3Toolbar>
        {inspectableVaultSites.length > 0 && (
          patrolRunning ? (
            <button
              type="button"
              onClick={handleStopPatrol}
              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
            >
              <Square className="h-3 w-3 fill-current" />
              停止巡检 ({patrolProgress.done}/{patrolProgress.total})
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handlePatrolAllKeys()}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Activity className="h-3.5 w-3.5" />
              一键巡检全部在用 Key ({inspectableVaultSites.length})
            </button>
          )
        )}
        <Link href="/free?tab=invoke" className="text-xs font-semibold text-blue-600 dark:text-blue-300">多站聚合直调</Link><details className="min-w-0"><summary className="cursor-pointer text-xs font-semibold">工具与同步</summary>
          <div className="mt-2 text-xs">
            {authUser && authUnlocked ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                <Cloud className="h-3 w-3 shrink-0" />
                <span>
                  {syncStatus === "syncing"
                    ? "云端同步中…"
                    : `AES-256 已同步 v${authUser.vaultVersion} (${formatRelativeTime(authUser.updatedAt)})`}
                </span>
                <button
                  type="button"
                  disabled={syncStatus === "syncing"}
                  onClick={() => void appStore.syncCloudVaultNow()}
                  className="ml-0.5 font-semibold text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                >
                  同步
                </button>
              </span>
            ) : authUser && !authUnlocked ? (
              <button
                type="button"
                onClick={() => appStore.setAuthModalOpen(true)}
                className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline dark:text-amber-300"
              >
                <Lock className="h-3 w-3" />
                <span>{authUser.username} 待解锁云端密钥</span>
              </button>
            ) : (
              <span>仅本地存储 · 登录后 AES-256 跨端同步</span>
            )}
          </div>

          <div className="mt-2 flex flex-wrap gap-2">
          <Link
            href="/free"
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50/85 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 sm:min-h-0 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
          >
            + 去公益专区领免费站
          </Link>
          <button
            type="button"
            onClick={() => appStore.setExtInstallModalOpen(true)}
            className={
              companionExtVersion
                ? "inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50/80 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 sm:min-h-0 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11.5px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 sm:min-h-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }
          >
            {companionExtVersion ? "⚡ 4窗伴侣已连" : "⚡ 安装 4 窗伴侣"}
          </button>
          <button
            type="button"
            onClick={() => appStore.openConfigGenerator()}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-blue-200 bg-blue-50/75 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-100 sm:min-h-0 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            title="一键生成 Claude Code / Codex / Cursor / Cherry Studio 配置"
          >
            <Terminal className="h-3 w-3 shrink-0" />
            <span>一键配客户端</span>
          </button>
          <button
            type="button"
            onClick={() => setUnifiedExpanded((v) => !v)}
            aria-expanded={unifiedExpanded}
            className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors sm:min-h-0 ${
              unifiedExpanded || hasUnifiedConfig
                ? "border-indigo-200 bg-indigo-50/80 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            }`}
            title="统一开号邮箱与按站派生密码设置"
          >
            <ShieldCheck className="h-3 w-3 shrink-0" />
            <span>{hasUnifiedConfig ? "统一身份已设" : "统一开号身份"}</span>
            {unifiedExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={() => appStore.setAuthModalOpen(true)}
            className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors sm:min-h-0 ${
              authUser && authUnlocked
                ? "border border-slate-200/90 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                : "bg-blue-600 text-white hover:bg-blue-700"
            }`}
          >
            {authUser ? (authUnlocked ? "同步设置" : "解锁云端") : "登录同步"}
          </button>
        </div>
      </details></V3Toolbar>

      {/* Live Multi-Site Key Patrol Summary & Honest Failure Routing (zero-hidden when idle) */}
      {(patrolRunning || patrolResults.length > 0) && (
        <div
          aria-live="polite"
          className="border-b border-slate-100 bg-slate-50/60 px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/50"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 tnum">
              {patrolRunning ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    巡检中 {patrolProgress.done}/{patrolProgress.total}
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
                    {patrolStopped ? "巡检已停止" : "全库巡检完成"}
                  </span>
                </>
              )}
              <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                正常 {patrolOkCount} 家
              </span>
              <span className="text-slate-300 dark:text-slate-600">/</span>
              <span
                className={
                  patrolFailedItems.length > 0
                    ? "font-semibold text-rose-600 dark:text-rose-400"
                    : "text-slate-500 dark:text-slate-400"
                }
              >
                异常 {patrolFailedItems.length} 家
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {patrolRunning ? (
                <button
                  type="button"
                  onClick={handleStopPatrol}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:bg-slate-900 dark:text-rose-300"
                >
                  <Square className="h-2.5 w-2.5 fill-current" /> 停止
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="收起巡检摘要"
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
          </div>

          {patrolFailedItems.length > 0 && (
            <div className="mt-2 divide-y divide-rose-100/80 dark:divide-rose-950/60">
              {patrolFailedItems.map((item) => (
                <div
                  key={item.domain}
                  className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-rose-500 bg-rose-50/50 px-2.5 py-1.5 text-[11.5px] dark:bg-rose-950/25"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-bold text-rose-700 dark:text-rose-300">{item.name}</span>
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

      {toast && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/90 px-3.5 py-2 text-[12px] font-medium text-blue-800 dark:border-blue-900 dark:bg-blue-950/70 dark:text-blue-200">
          {toast}
        </div>
      )}

      {/* Welfare Radar Ticket Status Banner */}
      {(radarTicket || radarWebhook) && (
        <div
          id="v-receipt-banner"
          className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2 text-[12px] ${
            radarWebhook?.sent && radarWebhook.delivered
              ? "border-emerald-300 bg-emerald-50/90 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              : radarWebhook?.sent && !radarWebhook.delivered
                ? "border-amber-300 bg-amber-50/90 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                : "border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200"
          }`}
        >
          <div className="min-w-0 flex-1 font-medium">
            {radarWebhook?.sent && radarWebhook.delivered ? (
              radarWebhook.already_unlocked
                ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁，可直接返回黑卡控制台。"
                : "✓ 已异步解锁公益黑卡 L2 + 海外体验金！"
            ) : radarWebhook?.sent ? (
              `验真通过，自动回传暂超时（HTTP ${radarWebhook.http_status || "网络"}），请稍候 3 秒或刷新公益黑卡控制台确认状态。`
            ) : (
              "✓ 已携带公益黑卡验真凭证 · 在下方「手动录入新站」填入 free.agentied.top API Key（任选 L0 模型）测试通过后自动异步解锁（无需复制回执）"
            )}
          </div>
          {radarWebhook?.sent ? (
            <a
              href="https://free.agentied.top/"
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11.5px] font-bold text-white hover:bg-emerald-700"
            >
              返回黑卡控制台 ↗
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setManualFormOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-[11.5px] font-bold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              展开测速面板
            </button>
          )}
        </div>
      )}

      {/* Expandable Drawer: Unified Registration Identity (toggled from top bar pill, zero idle card clutter) */}
      {unifiedExpanded && (
        <section className="border-b border-slate-100 p-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-blue-600" />
              <span className="font-semibold text-slate-900 dark:text-white">
                统一开号身份
              </span>
              <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                一套邮箱和主密码自动托管多家站点（可选按域名派生 14 位独立强密）
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {unifiedProfile.email.trim() && (
                <button
                  type="button"
                  onClick={() => void copyText("uni:head-email", unifiedProfile.email.trim(), `已复制邮箱 ${unifiedProfile.email.trim()}`)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {copiedId === "uni:head-email" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  复制邮箱
                </button>
              )}
              <button
                type="button"
                onClick={() => setUnifiedExpanded(false)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                收起 <ChevronUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[1.2fr_0.9fr_1.2fr_auto]">
            <input
              type="email"
              value={unifiedProfile.email}
              onChange={(e) => appStore.updateUnifiedProfile({ email: e.target.value })}
              placeholder="统一注册邮箱（如 myname@gmail.com）"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[16px] focus:border-blue-500 focus:outline-none sm:py-1.5 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              value={unifiedProfile.username}
              onChange={(e) => appStore.updateUnifiedProfile({ username: e.target.value })}
              placeholder="统一用户名（选填）"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[16px] focus:border-blue-500 focus:outline-none sm:py-1.5 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="relative flex items-center">
              <input
                type={showMasterPwd ? "text" : "password"}
                value={unifiedProfile.masterPassword}
                onChange={(e) => appStore.updateUnifiedProfile({ masterPassword: e.target.value })}
                placeholder="统一注册密码（加密托管）"
                className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-2.5 pr-9 font-mono text-[16px] focus:border-blue-500 focus:outline-none sm:py-1.5 sm:pr-8 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="button"
                onClick={() => setShowMasterPwd((s) => !s)}
                title={showMasterPwd ? "隐藏密码" : "查看密码"}
                className="absolute right-1.5 rounded p-1.5 text-slate-400 hover:text-slate-700 sm:right-2 sm:p-0"
              >
                {showMasterPwd ? <EyeOff className="h-4 w-4 sm:h-3.5 sm:w-3.5" /> : <Eye className="h-4 w-4 sm:h-3.5 sm:w-3.5" />}
              </button>
            </div>
            <label
              className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-700 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              title="开启后按域名自动派生每站独立 14 位强密码，防撞库且永远可复现"
            >
              <input
                type="checkbox"
                checked={unifiedProfile.perSiteDerived}
                onChange={(e) => appStore.updateUnifiedProfile({ perSiteDerived: e.target.checked })}
                className="accent-indigo-600"
              />
              按站派生独立强密
            </label>
          </div>
        </section>
      )}

      {/* Slim Single-Line Radar Strip (collapsed into 1-line toggleable <details> when vault is empty) */}
      {vault.length > 0 ? (
        <VaultAlertsPanel />
      ) : (
        <details
          open={radarPreviewOpen}
          className="group overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900"
        >
          <summary
            onClick={(e) => {
              e.preventDefault();
              setRadarPreviewOpen((v) => !v);
            }}
            className="flex min-h-[38px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-1.5 text-[12px] select-none hover:bg-slate-50/70 sm:min-h-0 sm:px-3.5 dark:hover:bg-slate-800/40 [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-300">
                <BellRing className="h-3.5 w-3.5" />
              </span>
              <span className="shrink-0 font-semibold text-slate-800 dark:text-slate-100">
                Vault 止损雷达
              </span>
              <span className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
                · 录入站点后自动盯盘涨价与掉线
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-indigo-200 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
              <span>{radarPreviewOpen ? "收起预览" : "展开预览"}</span>
              <ChevronDown className={`h-3 w-3 transition-transform ${radarPreviewOpen ? "rotate-180" : ""}`} />
            </span>
          </summary>
          {radarPreviewOpen && (
            <div className="border-t border-slate-100 bg-slate-50/60 p-2 dark:border-slate-800 dark:bg-slate-950/40">
              <VaultAlertsPanel />
            </div>
          )}
        </details>
      )}

      {/* Daily Check-In Queue (shown whenever user has >= 1 tracked or "免费试" site) */}
      {checkinTrackedSites.length > 0 && (
        <section className="border-b border-slate-100 p-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <CalendarCheck className="h-4 w-4 shrink-0 text-emerald-600" />
              <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">今日待签到队列</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tnum ${
                  pendingCheckinSites.length > 0
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {pendingCheckinSites.length > 0
                  ? `今日待签到 ${pendingCheckinSites.length} / ${checkinTrackedSites.length} 站`
                  : `✓ 今日 ${checkinTrackedSites.length} / ${checkinTrackedSites.length} 站已全部签到`}
              </span>
            </div>

            <button
              type="button"
              disabled={pendingCheckinSites.length === 0}
              onClick={handleBatchCheckin}
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11.5px] font-bold text-white shadow-2xs transition-colors hover:bg-emerald-700 disabled:opacity-45 sm:min-h-0"
            >
              <Grid2x2 className="h-3.5 w-3.5" />
              4 窗批量签到
            </button>
          </div>

          <div className="rp-no-scrollbar -mx-0.5 mt-2 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-0.5 pb-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
            {pendingCheckinSites.map((v) => {
              const stName = detailByDomain.get(v.domain)?.station?.name || v.name;
              return (
                <div
                  key={v.domain}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200/85 bg-emerald-50/45 py-1 pl-2.5 pr-1 text-[11.5px] dark:border-emerald-900/70 dark:bg-emerald-950/30"
                >
                  <span className="max-w-[120px] truncate font-semibold text-slate-800 dark:text-slate-100" title={v.domain}>
                    {stName}
                  </span>
                  <button
                    type="button"
                    onClick={() => appStore.openMiniBrowser(v.domain, stName)}
                    className="inline-flex min-h-[28px] items-center rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-slate-200 hover:bg-blue-50 sm:min-h-0 dark:bg-slate-900 dark:text-blue-300 dark:ring-slate-700"
                  >
                    去签到
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      appStore.markSiteCheckedIn(v.domain);
                      showToast(`✓ 已标记 ${stName} 今日签到完成`);
                    }}
                    className="inline-flex min-h-[28px] items-center rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700 sm:min-h-0"
                  >
                    ✓ 标已签
                  </button>
                </div>
              );
            })}
            {checkedInSites.map((v) => {
              const stName = detailByDomain.get(v.domain)?.station?.name || v.name;
              return (
                <span
                  key={v.domain}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400"
                >
                  <Check className="h-3 w-3 text-emerald-600" />
                  <span className="max-w-[110px] truncate">{stName}</span>
                </span>
              );
            })}
          </div>
        </section>
      )}

      {/* PRIMARY WORKBENCH: Vault Sites, Accounts & Keys Control Center (Above the fold!) */}
        <V3SectionHeader title="站点记录" count={vault.length} />
        <V3Toolbar className="relative"><details><summary className="cursor-pointer text-xs">站点管理与备份</summary>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={filteredVault.length === 0}
              onClick={() =>
                appStore.openMultiWorkspace(
                  filteredVault.slice(0, 4).map((v) => ({ domain: v.domain, name: v.name })),
                  filteredVault.length >= 3 ? "grid4" : filteredVault.length === 2 ? "split2" : "single",
                )
              }
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Grid2x2 className="h-3.5 w-3.5" /> 同屏开窗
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
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 sm:min-h-0 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
            >
              <Camera className="h-3.5 w-3.5" /> 实机截图（带 Logo）
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              title="导出本地 JSON 完整备份（含账号与 Key，请妥善保管）"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Download className="h-3 w-3" /> 导出 JSON 备份
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              title="导出站点台账 CSV：站点名、域名、备注、标签、最近验真状态/延迟/时间（不含 API Key）"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Download className="h-3 w-3" /> 导出台账 CSV
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="从本地 JSON 恢复站点、账号与 Key"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Upload className="h-3 w-3" /> 导入
            </button>
            <input ref={importInputRef} type="file" accept=".json,application/json" onChange={handleImportJson} className="hidden" />

            {/* Asset Unbinding & Batch Management Dropdown */}
            <div className="sm:relative" ref={manageMenuRef}>
              <button
                type="button"
                onClick={() => setManageMenuOpen((o) => !o)}
                aria-expanded={manageMenuOpen}
                aria-haspopup="menu"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Unlink className="h-3 w-3 text-slate-500" />
                管理 / 解绑
                <ChevronDown className={`h-3 w-3 transition-transform ${manageMenuOpen ? "rotate-180" : ""}`} />
              </button>

              {manageMenuOpen && (
                <div
                  role="menu"
                  aria-label="资产解绑与批处理"
                  className="absolute right-3 left-3 z-30 mt-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg sm:right-0 sm:left-auto sm:w-64 dark:border-slate-700 dark:bg-slate-900"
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
                          : "当前所有站点均已为独立凭据（无需重复解绑）",
                      );
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100 disabled:opacity-45 dark:hover:bg-slate-800"
                  >
                    <Unlink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                    <div>
                      <div className="font-semibold text-slate-800 dark:text-slate-100">全部解绑统一密码继承</div>
                      <div className="text-[10.5px] text-slate-500">把所有站转为独立凭据，改统一密码不受影响</div>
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
                          : "没有无账号且无 Key 的空壳登记站点可清理",
                      );
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-100 disabled:opacity-45 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <div>
                      <div className="font-semibold text-slate-800 dark:text-slate-100">一键清理无账号无 Key 的空登记站</div>
                      <div className="text-[10.5px] text-slate-500">只移除空壳登记站，含账号或 Key 的站完整保留</div>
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
                      <div className="text-[10.5px] text-slate-500">断开云端同步、清空云端备份或永久注销账号</div>
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>
        </details></V3Toolbar>

        {/* Mobile & Tablet Compact Stats Strip (lg+ uses inline KPI in Row B) */}
        {vault.length > 0 && (
          <V3KpiStrip items={[{label:"主力在用",value:consoleMetrics.usingCnt,hidden:!consoleMetrics.usingCnt},{label:"账号",value:consoleMetrics.managedAcctCnt,hidden:consoleMetrics.managedAcctCnt===0},{label:"Key",value:totalKeyCount,hidden:totalKeyCount===0},{label:"实测通过",value:consoleMetrics.testedKeys?`${consoleMetrics.passedKeys}/${consoleMetrics.testedKeys}`:"待测",hidden:consoleMetrics.testedKeys===0},{label:"平均响应",value:consoleMetrics.avgMs!=null?<span className="font-mono">{fmtSecZh(consoleMetrics.avgMs)}</span>:"—",hidden:consoleMetrics.avgMs==null}]} />
        )}

        {/* RESIDENT ROW B: Slim KPI Summary + Status Filter Tabs + Search (matches MarketPage Row B) */}
        {vault.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3 py-1.5 text-[11.5px] tnum sm:px-3.5 dark:border-slate-800 dark:bg-slate-950/45">
            <V3SegmentedControl<typeof statusFilter> ariaLabel="站点状态" value={statusFilter} onChange={setStatusFilter} options={[{value:"all",label:"全部",count:vault.length}, ...(Object.keys(STATUS_META) as SiteUsageStatus[]).map(value => ({value,label:STATUS_META[value].label,count:vault.filter(v => (v.status ?? (v.apiKey ? "using" : "registered")) === value).length}))]} />

            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">

              <button
                type="button"
                onClick={() => setShowSpeedChart((v) => !v)}
                aria-expanded={showSpeedChart}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-md border px-2.5 py-0.5 text-[11px] font-semibold transition-colors sm:min-h-0 sm:px-2 ${
                  showSpeedChart
                    ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                <BarChart3 className="h-3 w-3" />
                测速对比
                {showSpeedChart ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>

              <div className="relative min-w-0 flex-1 sm:flex-initial">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 sm:h-3 sm:w-3" />
                <input
                  type="text"
                  value={vaultQuery}
                  onChange={(e) => setVaultQuery(e.target.value)}
                  placeholder="搜站点 / 账号 / 备注…"
                  className="min-h-[34px] w-full rounded-md border border-slate-200 bg-white py-1 pl-7 pr-2 text-[16px] focus:border-blue-500 focus:outline-none sm:min-h-0 sm:w-44 sm:py-0.5 sm:pl-6 sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
            </div>
          </div>
        )}

        {/* Collapsible Compact 2-Column Latency Strip */}
        {vault.length > 0 && showSpeedChart && (
          <div className="border-b border-slate-100 bg-slate-50/40 px-3 py-2.5 sm:px-3.5 dark:border-slate-800 dark:bg-slate-950/35">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                实时测速 & 30 天稳定性横向对比（越短越快 · 优先本机实测）
              </span>
              <span className="text-slate-400">点击右侧可对单站重测</span>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:gap-y-1.5 xl:grid-cols-2">
              {consoleMetrics.speedRows.slice(0, 8).map((row) => {
                const pct = row.ms != null ? Math.min(100, Math.max(8, Math.round((row.ms / consoleMetrics.maxMs) * 100))) : 12;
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
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 text-[11.5px] sm:grid-cols-[110px_1fr_84px_48px] sm:gap-2"
                  >
                    <div className="truncate font-semibold text-slate-800 dark:text-slate-100" title={row.entry.domain}>
                      {row.name}
                    </div>
                    <div className="order-last col-span-3 flex items-center gap-1.5 sm:order-none sm:col-span-1">
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                        <div className={`h-full rounded-full transition-all duration-300 ${barCls}`} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="w-12 shrink-0 text-right font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 tnum">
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
                      className="min-h-[30px] rounded border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:border-blue-500 hover:text-blue-600 sm:min-h-0 sm:px-1.5 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      测速
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="p-3 sm:p-3.5">

        {/* Expandable Manual Entry Panel (toggled by + 手动录入新站) */}
        {manualFormOpen && (
          <div className="mb-3.5 min-w-0 rounded-xl border border-blue-200/90 bg-blue-50/30 p-3 sm:p-3.5 dark:border-blue-900 dark:bg-blue-950/20">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <ShieldCheck className="h-4 w-4 shrink-0 text-blue-600" />
                <span className="truncate sm:whitespace-normal">手动录入使用过的站点 · 账号与 Key（支持现场测速）</span>
              </div>
              <button
                type="button"
                onClick={() => setManualFormOpen(false)}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 sm:min-h-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                收起 <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <form onSubmit={handleTest} className="mt-3 space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[1.4fr_0.8fr_0.8fr_1fr]">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">中转站域名或接口地址</label>
                  <input
                    type="text"
                    required
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 font-mono text-[16px] focus:border-blue-500 focus:outline-none sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">使用状态</label>
                  <select
                    value={siteStatus}
                    onChange={(e) => setSiteStatus(e.target.value as SiteUsageStatus)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[16px] sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="using">主力在用</option>
                    <option value="registered">已注册</option>
                    <option value="testing">试水中</option>
                    <option value="paused">已停用</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">登录方式</label>
                  <select
                    value={loginMethod}
                    onChange={(e) => setLoginMethod(e.target.value as SiteLoginMethod)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[16px] sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {LOGIN_METHODS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">注册邮箱 / 账号名</label>
                  <input
                    type="text"
                    value={accountEmail}
                    onChange={(e) => setAccountEmail(e.target.value)}
                    placeholder="例如 me@gmail.com"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[16px] focus:border-blue-500 focus:outline-none sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">账号密码/2FA备忘（选填）</label>
                  <input
                    type="password"
                    value={accountSecret}
                    onChange={(e) => setAccountSecret(e.target.value)}
                    placeholder="仅本机端到端加密"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[16px] focus:border-blue-500 focus:outline-none sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">充值与余额备注（选填）</label>
                  <input
                    type="text"
                    value={balanceNote}
                    onChange={(e) => setBalanceNote(e.target.value)}
                    placeholder="如：已充 ¥20 / 免费送 $1"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[16px] focus:border-blue-500 focus:outline-none sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">API Key（选填；填写后可直接测速验真）</label>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-...（可先留空只登记站点和账号）"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 font-mono text-[16px] focus:border-blue-500 focus:outline-none sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">测试模型</label>
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  {(radarTicket || baseUrl.toLowerCase().includes("free.agentied.top")) && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {FREE_STATION_L0_PRESETS.map((presetModel) => (
                        <button
                          key={presetModel}
                          type="button"
                          onClick={() => {
                            setModel(presetModel);
                            if (protocol === "anthropic") setProtocol("openai");
                          }}
                          className={`min-h-[28px] rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold sm:min-h-0 sm:px-1.5 sm:text-[10px] ${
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
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">协议格式</label>
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[16px] sm:px-2 sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="openai">OpenAI 兼容</option>
                    <option value="anthropic">Anthropic 原生</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">标签</label>
                  <select
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[16px] sm:px-2 sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {VAULT_TAGS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">使用备注</label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="如：官转缓存稳"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={saveOnTest}
                    onChange={(e) => setSaveOnTest(e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-blue-600 sm:h-3.5 sm:w-3.5"
                  />
                  <span>测速后自动保存此站点、账号与 Key（已登录时自动 AES-256 加密同步云端）</span>
                </label>

                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                  <button
                    type="button"
                    onClick={handleSaveManualOnly}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Plus className="h-3.5 w-3.5" /> 直接保存
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60 sm:min-h-0"
                  >
                    {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    {loading ? "正在连接实测…" : apiKey.trim() ? "测速并入舱管理" : "登记站点与账号"}
                  </button>
                </div>
              </div>
            </form>

            {res && (
              <div
                className={`mt-4 min-w-0 overflow-hidden rounded-xl border p-3.5 text-xs sm:p-4 ${
                  res.ok
                    ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                    : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
                }`}
              >
                <div className="flex items-center justify-between font-bold">
                  <span className={`inline-flex items-center gap-1.5 ${res.ok ? "text-emerald-700" : "text-rose-700"}`}>
                    {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                    {res.ok ? "测试通过" : `测试失败 (HTTP ${res.httpStatus || "超时"})`}
                  </span>
                  <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
                </div>
                {res.returnedModel && (
                  <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                    实际返回模型：<code className="break-all font-mono font-bold">{res.returnedModel}</code>
                  </div>
                )}
                <div className="mt-2 max-w-full overflow-x-auto rounded-lg bg-white/80 p-2.5 font-mono text-[11px] break-all dark:bg-slate-950/70">
                  {res.error || res.replyPreview}
                </div>
                {res.welfare_webhook?.sent && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200/80 bg-white/90 px-3 py-2 text-[11.5px] dark:border-emerald-900 dark:bg-slate-950/70">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      {res.welfare_webhook.delivered
                        ? res.welfare_webhook.already_unlocked
                          ? "✓ 该公益黑卡账号已完成 L2 + 海外体验金解锁"
                          : "✓ 已异步解锁公益黑卡 L2 + 海外体验金"
                        : `验真通过，自动回传暂超时（HTTP ${res.welfare_webhook.http_status || "网络"}），请稍候 3 秒刷新公益站`}
                    </span>
                    <a
                      href="https://free.agentied.top/"
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                    >
                      返回黑卡控制台 ↗
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {vault.length === 0 ? (
          <V3EmptyState icon={<KeyRound className="h-6 w-6"/>} title="密码本还是空的" description="添加常用站点后，可在此管理账号、密钥并查看真实测试结果。" action={<button type="button" onClick={() => setManualFormOpen(true)} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white">添加站点</button>} />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredVault.map((v) => {
              const det = detailByDomain.get(v.domain);
              const st = det?.station;
              const muted = classifyTimestampFreshness(st?.fetchedAt, { staleAfterHours: 12, expiredAfterHours: 48 }).state !== "fresh";
              const inf = ((st?.deepProfile || {}) as Record<string, any>).infra || {};
              const curStatus: SiteUsageStatus = v.status ?? (v.apiKey ? "using" : "registered");
              const statusMeta = STATUS_META[curStatus];
              const siteKeys: VaultKeyItem[] =
                v.keys && v.keys.length > 0
                  ? v.keys
                  : v.apiKey
                    ? [
                        {
                          id: "k-primary",
                          label: "默认 Key",
                          apiKey: v.apiKey,
                          model: v.model || "claude-sonnet-5-5",
                          protocol: v.protocol || "openai",
                          lastTest: v.lastTest ?? null,
                          createdAt: v.savedAt,
                        },
                      ]
                    : [];
              const methodLabel = LOGIN_METHODS.find((m) => m.id === (v.loginMethod || "email"))?.label || "邮箱";
              const isEditingAcct = editingAccountDom === v.domain;
              const isAddingKey = addingKeyDom === v.domain;
              const secretRevealed = Boolean(revealed[`sec:${v.domain}`]);
              const isDetached = v.detachUnified === true;
              const isBoundUnified = !isDetached && hasUnifiedConfig;
              const resolvedEmail = isDetached
                ? (v.accountEmail || v.accountUsername || "").trim()
                : (v.accountEmail || v.accountUsername || unifiedProfile.email || unifiedProfile.username || "").trim();
              const resolvedSecret = isDetached
                ? (v.accountSecret || "").trim()
                : (v.accountSecret || resolveManagedSitePassword(unifiedProfile, v.domain) || "").trim();
              const hasOwnCreds = Boolean(
                v.accountEmail?.trim() || v.accountUsername?.trim() || v.accountSecret?.trim(),
              );
              const showDerivedTag =
                !isDetached &&
                unifiedProfile.perSiteDerived &&
                Boolean(unifiedProfile.masterPassword.trim()) &&
                (!v.accountSecret?.trim() ||
                  v.accountSecret.trim() === resolveManagedSitePassword(unifiedProfile, v.domain));
              const primaryApiKey = (siteKeys[0]?.apiKey || v.apiKey || "").trim();
              const configBaseUrl = getVaultBaseUrl(v);
              const openClientConfig = (key = siteKeys[0]) => {
                if (!configBaseUrl) return;
                const activeModel = key?.model?.trim() || v.model?.trim();
                appStore.openConfigGenerator({
                  name: v.name,
                  baseUrl: configBaseUrl,
                  apiKey: key?.apiKey.trim() ?? primaryApiKey,
                  model: activeModel,
                  rawModel: activeModel,
                  group: key?.groupName?.trim() || undefined,
                  protocol: key?.protocol ?? v.protocol ?? "openai",
                });
              };
              const failedKey = siteKeys.find((key) => key.lastTest?.ok === false);
              const needsAlternative = curStatus === "paused" || v.lastTest?.ok === false || Boolean(failedKey);
              const alternativeModel = failedKey?.lastTest?.model || failedKey?.model ||
                (v.lastTest?.ok === false && v.lastTest.model) || siteKeys[0]?.model || v.model;
              const recordedModel = (
                failedKey?.lastTest?.model ||
                v.keys?.find((k) => k.model?.trim())?.model ||
                v.lastTest?.model ||
                v.model ||
                ""
              ).trim();
              const hasModelOrKey = Boolean(recordedModel || primaryApiKey || siteKeys.length > 0);
              const isTrackedCheckin = isCheckinTracked(v);
              const checkedInToday = v.lastCheckinDate === todayStr;

              return (
                <div
                  key={v.domain}
                  className="flex min-w-0 flex-col justify-between border-b border-slate-100 py-3 text-xs sm:py-3.5 dark:border-slate-800"
                >
                  <div className="min-w-0 space-y-2.5">
                    {/* Row 1: Identity + Status Switcher */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/s/${encodeURIComponent(v.domain)}`}
                            className="min-w-0 truncate text-sm font-extrabold text-slate-900 hover:text-blue-600 dark:text-white"
                          >
                            {st?.name || v.name}
                          </Link>
                          <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>
                          {st && (
                            <span className="shrink-0 rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                              <ScoreRingGauge score={st.score} />
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 min-w-0 truncate font-mono text-[11px] text-slate-400">{v.domain}</div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <select
                          aria-label="站点使用状态"
                          value={curStatus}
                          onChange={(e) =>
                            appStore.upsertVault({
                              ...v,
                              status: e.target.value as SiteUsageStatus,
                            })
                          }
                          className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 sm:min-h-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <option value="using">主力在用</option>
                          <option value="registered">已注册</option>
                          <option value="testing">试水中</option>
                          <option value="paused">本地标停用（不改原站）</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            appStore.removeVault(v.domain);
                            showToast(`已从本地 Vault 解除 ${st?.name || v.name} 关联（原站账号/Key 需在原站后台处理）`);
                          }}
                          title="仅解除本地 Vault 关联（不删除对方中转站账号或 Key）"
                          aria-label="仅解除本地 Vault 关联"
                          className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600 sm:p-1.5 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>


                    {/* Row 2: Live 30-day Stability Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="flex items-center gap-2 tnum">
                        <HeartbeatBarChart hbStrip={(st?.hbStrip || "").replace(/1/g, "o").replace(/0/g, "x").replace(/W/g, "s")} muted={muted} />
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          30天 {st?.uptime30d != null ? `${Math.round(st.uptime30d)}%` : "暂无样本"}
                        </span>
                        {st?.medianMs != null && <LatencyBadge medianMs={st.medianMs} muted={muted} />}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-slate-500">
                        {inf.cdn && <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{inf.cdn}</span>}
                        {inf.countryLabel && <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{inf.countryLabel}</span>}
                        {st?.trafficRank != null && (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            {fmtRank(st.trafficRank)}
                          </span>
                        )}
                      </div>
                    </div>

                    <details><summary className="cursor-pointer py-1.5 text-slate-600 dark:text-slate-300">账号与密钥详情</summary>
                    {/* Row 3: Account Info Panel (Email / Login Method / Secret / Balance Note) */}
                    <div className="border-t border-slate-100 p-2.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                          <User className="h-3.5 w-3.5 text-blue-600" />
                          站点账号档案
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {methodLabel}
                          </span>
                          {isBoundUnified ? (
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                              绑定统一身份
                            </span>
                          ) : isDetached ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                              独立凭据（已解绑）
                            </span>
                          ) : (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                              独立凭据
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isBoundUnified && (
                            <button
                              type="button"
                              onClick={() => {
                                appStore.unbindSiteUnified(v.domain, "detach_keep");
                                showToast(`已将 ${st?.name || v.name} 解绑统一密码，当前凭据已固化为独立账号`);
                              }}
                              title="解绑统一密码继承，日后修改统一密码不影响该站"
                              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Unlink className="h-3 w-3" /> 解绑统一密码
                            </button>
                          )}
                          {isDetached && hasUnifiedConfig && (
                            <button
                              type="button"
                              onClick={() => {
                                appStore.rebindSiteUnified(v.domain);
                                showToast(`已将 ${st?.name || v.name} 重新绑定至统一身份并刷新凭据`);
                              }}
                              title="重新绑定至统一身份体系并按当前统一配置刷新邮箱与派生密码"
                              className="inline-flex items-center gap-0.5 rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
                            >
                              <Link2 className="h-3 w-3" /> 重新绑定
                            </button>
                          )}
                          {(hasOwnCreds || isBoundUnified) && (
                            <button
                              type="button"
                              onClick={() => {
                                appStore.unbindSiteUnified(v.domain, "clear_creds");
                                if (editingAccountDom === v.domain) setEditingAccountDom(null);
                                showToast(`已清空 ${st?.name || v.name} 的登录账号与密码（API Key 与测速记录已保留）`);
                              }}
                              title="仅清除该站登录邮箱与密码，完整保留 API Key、余额备注和测速记录"
                              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                            >
                              <Eraser className="h-3 w-3" /> 清空账号
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => (isEditingAcct ? setEditingAccountDom(null) : startEditAccount(v))}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                          >
                            <Edit3 className="h-3 w-3" /> {isEditingAcct ? "取消" : "编辑账号"}
                          </button>
                        </div>
                      </div>

                      {isEditingAcct ? (
                        <div className="mt-2 space-y-1.5">
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[100px_1fr]">
                            <select
                              value={acctForm.loginMethod}
                              onChange={(e) => setAcctForm((f) => ({ ...f, loginMethod: e.target.value as SiteLoginMethod }))}
                              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[16px] sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-950"
                            >
                              {LOGIN_METHODS.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={acctForm.accountEmail}
                              onChange={(e) => setAcctForm((f) => ({ ...f, accountEmail: e.target.value }))}
                              placeholder="注册邮箱 / 用户名"
                              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[16px] focus:border-blue-500 focus:bg-white focus:outline-none sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-950"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <div className="relative flex items-center">
                              <input
                                type={showEditSecret ? "text" : "password"}
                                value={acctForm.accountSecret}
                                onChange={(e) => setAcctForm((f) => ({ ...f, accountSecret: e.target.value }))}
                                placeholder="密码或2FA备忘（仅存本机浏览器）"
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-2.5 pr-9 text-[16px] focus:border-blue-500 focus:bg-white focus:outline-none sm:py-1 sm:pl-2 sm:pr-7 sm:text-[11px] dark:border-slate-700 dark:bg-slate-950"
                              />
                              <button
                                type="button"
                                onClick={() => setShowEditSecret((s) => !s)}
                                title={showEditSecret ? "隐藏密码" : "查看密码"}
                                className="absolute right-1.5 rounded p-1.5 text-slate-400 hover:text-slate-700 sm:p-0"
                              >
                                {showEditSecret ? <EyeOff className="h-4 w-4 sm:h-3 sm:w-3" /> : <Eye className="h-4 w-4 sm:h-3 sm:w-3" />}
                              </button>
                            </div>
                            <input
                              type="text"
                              value={acctForm.balanceNote}
                              onChange={(e) => setAcctForm((f) => ({ ...f, balanceNote: e.target.value }))}
                              placeholder="余额/充值备注（如 已充¥20）"
                              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[16px] focus:border-blue-500 focus:bg-white focus:outline-none sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-950"
                            />
                          </div>
                          <input
                            type="text"
                            value={acctForm.note}
                            onChange={(e) => setAcctForm((f) => ({ ...f, note: e.target.value }))}
                            placeholder="使用体验备注（如：Claude Code 缓存稳）"
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[16px] focus:border-blue-500 focus:bg-white focus:outline-none sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-950"
                          />
                          <button
                            type="button"
                            onClick={() => saveEditAccount(v)}
                            className="min-h-[38px] w-full rounded-lg bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-700 sm:min-h-0 sm:py-1.5 sm:text-[11px]"
                          >
                            保存账号信息
                          </button>
                        </div>
                      ) : (
                        <div className="mt-1.5 min-w-0 space-y-1 text-[11.5px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="min-w-0 break-all font-mono text-slate-700 dark:text-slate-200">
                              {resolvedEmail || (
                                <span className="font-sans text-slate-400">
                                  {isDetached
                                    ? "未绑账号/已清空（API Key 与测速记录独立保留）"
                                    : "未填注册账号/邮箱（点右上角补充）"}
                                </span>
                              )}
                            </span>
                            <div className="flex shrink-0 items-center gap-2">
                              {resolvedEmail && (
                                <button
                                  type="button"
                                  onClick={() => void copyText(`acc:${v.domain}`, resolvedEmail, `已复制邮箱 ${resolvedEmail}`)}
                                  className="inline-flex min-h-[28px] items-center gap-0.5 text-[10.5px] font-semibold text-slate-500 hover:text-blue-600 sm:min-h-0"
                                >
                                  {copiedId === `acc:${v.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                  复制邮箱
                                </button>
                              )}
                              {resolvedSecret && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyText(`pwd:${v.domain}`, resolvedSecret, `已复制 ${v.name} 的专属密码`)
                                  }
                                  className="inline-flex min-h-[28px] items-center gap-0.5 text-[10.5px] font-semibold text-indigo-600 hover:underline sm:min-h-0 dark:text-indigo-400"
                                >
                                  {copiedId === `pwd:${v.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <KeyRound className="h-3 w-3" />}
                                  复制专属密码
                                </button>
                              )}
                            </div>
                          </div>
                          {resolvedSecret && (
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                              <span className="min-w-0 break-all font-mono">
                                {isDetached ? "独立密码：" : "托管密码："}
                                {secretRevealed ? resolvedSecret : maskSecret(resolvedSecret)}
                                {showDerivedTag && (
                                  <span className="ml-1 font-sans text-[10px] text-indigo-500">(按站派生)</span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() => setRevealed((p) => ({ ...p, [`sec:${v.domain}`]: !p[`sec:${v.domain}`] }))}
                                className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-700 sm:p-0"
                              >
                                {secretRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                              </button>
                            </div>
                          )}
                          {(v.balanceNote || v.note) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              {v.balanceNote && (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                  {v.balanceNote}
                                </span>
                              )}
                              {v.note && <span className="text-slate-500 dark:text-slate-400">{v.note}</span>}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Row 4: Multi-Key List for this Station */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                          API Keys（{siteKeys.length} 把）
                        </span>
                        <button
                          type="button"
                          onClick={() => setAddingKeyDom(isAddingKey ? null : v.domain)}
                          className="inline-flex items-center gap-0.5 rounded-md bg-blue-50 px-2 py-0.5 text-[10.5px] font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                        >
                          <Plus className="h-3 w-3" /> 添一把 Key
                        </button>
                      </div>

                      {isAddingKey && (
                        <div className="space-y-1.5 rounded-lg border border-blue-200 bg-blue-50/50 p-2.5 sm:p-2 dark:border-blue-900 dark:bg-blue-950/30">
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            <input
                              type="text"
                              value={newKeyForm.label}
                              onChange={(e) => setNewKeyForm((f) => ({ ...f, label: e.target.value }))}
                              placeholder="Key 名称（如 Claude 专用）"
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[16px] sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                            <input
                              type="text"
                              value={newKeyForm.groupName}
                              onChange={(e) => setNewKeyForm((f) => ({ ...f, groupName: e.target.value }))}
                              placeholder="分组名（选填如 default）"
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[16px] sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <input
                            type="password"
                            value={newKeyForm.apiKey}
                            onChange={(e) => setNewKeyForm((f) => ({ ...f, apiKey: e.target.value }))}
                            placeholder="粘贴 sk-... 新令牌"
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                          />
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_92px_auto]">
                            <input
                              type="text"
                              value={newKeyForm.model}
                              onChange={(e) => setNewKeyForm((f) => ({ ...f, model: e.target.value }))}
                              placeholder="默认测试模型"
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                            <select
                              value={newKeyForm.protocol}
                              onChange={(e) => setNewKeyForm((f) => ({ ...f, protocol: e.target.value as "openai" | "anthropic" }))}
                              className="rounded-md border border-slate-200 bg-white px-2 py-2 text-[16px] sm:px-1.5 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            >
                              <option value="openai">OpenAI</option>
                              <option value="anthropic">Anthropic</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => handleConfirmAddKey(v)}
                              className="min-h-[38px] rounded-md bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 sm:min-h-0 sm:px-2.5 sm:py-1 sm:text-[11px]"
                            >
                              添加
                            </button>
                          </div>
                        </div>
                      )}

                      {siteKeys.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-slate-200 bg-white/60 px-2.5 py-2 text-[11px] text-slate-400 dark:border-slate-800 dark:bg-slate-900/40">
                          暂未保存 API Key，点上方「添一把 Key」或点下方「令牌页↗」生成后粘贴。
                        </div>
                      ) : (
                        siteKeys.map((k) => {
                          const revKey = `key:${v.domain}:${k.id}`;
                          const isRev = Boolean(revealed[revKey]);
                          const tId = `${v.domain}:${k.id}`;
                          const isTesting = Boolean(testingMap[tId]);
                          const ccSnippet = configBaseUrl && buildClaudeCodeQuickEnv(configBaseUrl, k.apiKey, k.model);
                          const envSnippet = configBaseUrl && buildOpenAiQuickEnv(configBaseUrl, k.apiKey, k.model);

                          return (
                            <div
                              key={k.id}
                              className="border-t border-slate-100 py-2 space-y-1.5 dark:border-slate-800 dark:bg-slate-900"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-bold text-slate-800 dark:text-slate-100">{k.label}</span>
                                  {k.groupName && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0 text-[10px] text-slate-500 dark:bg-slate-800">
                                      {k.groupName}
                                    </span>
                                  )}
                                  <span className="font-mono text-[10px] text-slate-400">
                                    {k.protocol === "anthropic" ? "Anthropic" : "OpenAI"}
                                  </span>
                                </div>
                                {k.lastTest ? (
                                  <span
                                    className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold tnum ${
                                      k.lastTest.ok
                                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    }`}
                                  >
                                    {k.lastTest.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                                    {k.lastTest.ok ? fmtSecZh(k.lastTest.elapsedMs) : `HTTP ${k.lastTest.httpStatus || "超时"}`}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400">未测</span>
                                )}
                              </div>

                              <div className="flex min-w-0 items-center gap-1 rounded-md bg-slate-50 px-2 py-1 font-mono text-[11px] dark:bg-slate-950">
                                <span className={`min-w-0 flex-1 text-slate-700 dark:text-slate-200 ${isRev ? "break-all" : "truncate"}`}>
                                  {isRev ? k.apiKey : maskSecret(k.apiKey)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setRevealed((p) => ({ ...p, [revKey]: !p[revKey] }))}
                                  className="shrink-0 rounded p-1.5 text-slate-400 hover:text-slate-700 sm:p-0.5"
                                  title={isRev ? "隐藏明文" : "查看明文"}
                                >
                                  {isRev ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => copyText(`raw:${tId}`, k.apiKey, `已复制 ${v.name} · ${k.label}`)}
                                  className="shrink-0 rounded p-1.5 text-slate-400 hover:text-blue-600 sm:p-0.5"
                                  title="复制 Key"
                                >
                                  {copiedId === `raw:${tId}` ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 sm:gap-1">
                                <button
                                  type="button"
                                  disabled={isTesting}
                                  onClick={() => runKeyTest(v, k)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-60 sm:min-h-0 sm:px-2 sm:text-[10.5px]"
                                >
                                  {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                                  {isTesting ? "测速中…" : "测速"}
                                </button>
                                {configBaseUrl && (
                                  <Link
                                    href={`/playground?mode=byok&baseUrl=${encodeURIComponent(configBaseUrl)}&name=${encodeURIComponent(v.name || v.domain)}&model=${encodeURIComponent(k.model || v.model || "deepseek-v3.2")}`}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/75 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 sm:min-h-0 sm:px-2 sm:text-[10.5px] dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                    title="带入该站到实测沙盒，与其他站同题并发 PK"
                                  >
                                    沙盒 PK ↗
                                  </Link>
                                )}
                                <button
                                  type="button"
                                  disabled={!configBaseUrl}
                                  title={configBaseUrl ? undefined : "请先解锁站点地址"}
                                  onClick={() => openClientConfig(k)}
                                  className="inline-flex min-h-[34px] items-center gap-0.5 rounded-md border border-indigo-200 bg-indigo-50/75 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 sm:min-h-0 sm:px-2 sm:text-[10.5px] dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                                >
                                  <Terminal className="h-3 w-3" />
                                  配端
                                </button>
                                <button
                                  type="button"
                                  disabled={!ccSnippet}
                                  onClick={() => ccSnippet && copyText(`cc:${tId}`, ccSnippet, `已复制 ${v.name} (${k.label}) Claude Code 配置`)}
                                  className="inline-flex min-h-[34px] items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 sm:text-[10.5px] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  {copiedId === `cc:${tId}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                  Claude Code
                                </button>
                                <button
                                  type="button"
                                  disabled={!envSnippet}
                                  onClick={() => envSnippet && copyText(`env:${tId}`, envSnippet, `已复制 ${v.name} (${k.label}) .env 配置`)}
                                  className="inline-flex min-h-[34px] items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 sm:text-[10.5px] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  {copiedId === `env:${tId}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                  .env
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    appStore.removeKeyFromSite(v.domain, k.id);
                                    showToast(`已从本地 Vault 移出 ${v.name} 的 ${k.label}（如需吊销请前往原站后台）`);
                                  }}
                                  title="仅从本地 Vault 解除关联（不会吊销原站 Key）"
                                  aria-label="仅从本地 Vault 解除关联"
                                  className="ml-auto rounded p-2 text-slate-400 hover:text-rose-600 sm:p-1"
                                >
                                  <X className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                                </button>
                              </div>

                              {/* Smart Dead-Key Fallback Banner */}
                              {k.lastTest && !k.lastTest.ok && (() => {
                                const fallbackKey =
                                  healthyFallbackKeys.find((h) => h.domain !== v.domain) ??
                                  healthyFallbackKeys.find((h) => h.domain === v.domain && h.keyId !== k.id) ??
                                  null;
                                return (
                                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-l-2 border-rose-300 bg-rose-50/70 px-2 py-1.5 text-[11px] dark:border-rose-900/70 dark:bg-rose-950/35">
                                    <span className="font-medium text-rose-700 dark:text-rose-300">
                                      此 Key 测速异常{k.lastTest.httpStatus ? ` (HTTP ${k.lastTest.httpStatus})` : ""}：
                                    </span>
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                      {fallbackKey && (
                                        <Link
                                          href={buildFallbackSetupHref(fallbackKey)}
                                          className="font-bold text-blue-700 hover:underline dark:text-blue-300"
                                        >
                                          切到备用可用 Key 配端（{fallbackKey.siteName}）→
                                        </Link>
                                      )}
                                      <Link
                                        href="/free"
                                        className="font-semibold text-emerald-700 hover:underline dark:text-emerald-300"
                                      >
                                        找新公益免费站
                                      </Link>
                                      <span className="text-slate-300 dark:text-slate-600">·</span>
                                      <Link
                                        href="/api"
                                        className="font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
                                      >
                                        切自营稳态通道
                                      </Link>
                                    </div>
                                  </div>
                                );
                              })()}
                            </div>
                          );
                        })
                      )}
                    </div>
                    </details>
                  </div>

                  {/* Row 5: Site Quick Links Footer */}
                  <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 py-2 dark:border-slate-800">
                    <button type="button" disabled={!primaryApiKey} onClick={() => void runKeyTest(v, siteKeys[0])}>测速</button>
                    <button type="button" disabled={!primaryApiKey} onClick={() => void copyText(v.domain, primaryApiKey, "已复制 Key")}>复制 Key</button>
                    <button
                      type="button"
                      disabled={!configBaseUrl}
                      title={configBaseUrl ? "一键生成 Claude Code / Codex / Cursor 等客户端配置" : "请先解锁站点地址"}
                      onClick={() => openClientConfig()}
                      className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline disabled:text-slate-400 disabled:no-underline dark:text-blue-300"
                    >
                      <Terminal className="h-3 w-3" />
                      配端
                    </button>
                    {hasModelOrKey && (
                      <Link
                        href={productionAltHref(recordedModel, true)}
                        className={`font-medium hover:underline ${
                          needsAlternative
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        找更便宜平替 ↗
                      </Link>
                    )}
                    {needsAlternative && !hasModelOrKey && (
                      <Link href={reliableAlternativesHref(alternativeModel)} className="font-medium text-blue-600 hover:underline dark:text-blue-300">
                        找同模型平替 →
                      </Link>
                    )}
                    <details><summary className="cursor-pointer" aria-label="更多站点操作">⋯</summary>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {resolvedEmail && (
                        <button
                          type="button"
                          onClick={() => void copyText(`quick-acc:${v.domain}`, resolvedEmail, `已复制邮箱 ${resolvedEmail}`)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          {copiedId === `quick-acc:${v.domain}` ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          复制邮箱
                        </button>
                      )}
                      {resolvedSecret && (
                        <button
                          type="button"
                          onClick={() =>
                            void copyText(
                              `quick-pwd:${v.domain}`,
                              resolvedSecret,
                              `已复制 ${st?.name || v.name} 的${showDerivedTag ? "派生" : "托管"}密码`,
                            )
                          }
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/75 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 sm:min-h-0 sm:px-2 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                        >
                          {copiedId === `quick-pwd:${v.domain}` ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <KeyRound className="h-3 w-3" />
                          )}
                          {showDerivedTag ? "复制派生密码" : "复制密码"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          appStore.toggleCheckinTracking(v.domain);
                          showToast(
                            isTrackedCheckin
                              ? `已关闭 ${st?.name || v.name} 的每日签到追踪`
                              : `已将 ${st?.name || v.name} 加入今日签到队列`,
                          );
                        }}
                        title={isTrackedCheckin ? "点击取消该站每日签到追踪" : "开启后该站将加入顶部「今日待签到队列」"}
                        className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors sm:min-h-0 sm:px-2 ${
                          isTrackedCheckin
                            ? "border-emerald-200 bg-emerald-50/80 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "border-slate-200 bg-white text-slate-500 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                        }`}
                      >
                        <CalendarCheck className="h-3 w-3" />
                        {isTrackedCheckin ? "签到追踪中" : "签到追踪"}
                      </button>
                      {isTrackedCheckin && (
                        <button
                          type="button"
                          disabled={checkedInToday}
                          onClick={() => {
                            appStore.markSiteCheckedIn(v.domain);
                            showToast(`✓ 已标记 ${st?.name || v.name} 今日签到完成`);
                          }}
                          className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold sm:min-h-0 sm:px-2 ${
                            checkedInToday
                              ? "bg-emerald-100/80 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                              : "bg-emerald-600 text-white hover:bg-emerald-700"
                          }`}
                        >
                          <Check className="h-3 w-3" />
                          {checkedInToday ? "今日已签" : "标已签"}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        window.open(
                          `https://${v.domain}/${curStatus === "registered" ? "register" : "login"}`,
                          `rc_login_${v.domain}`,
                          "width=1080,height=760,noopener",
                        )
                      }
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {curStatus === "registered" ? "去官网注册↗" : "登录官网↗"}
                    </button>
                    <button
                      type="button"
                      onClick={() => window.open(`https://${v.domain}/token`, `rc_tok_${v.domain}`, "width=1080,height=760,noopener")}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      令牌页↗
                    </button>
                    <button
                      type="button"
                      onClick={() => appStore.openMiniBrowser(v.domain, st?.name || v.name)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <ExternalLink className="h-3 w-3" /> 同屏开窗
                    </button>
                    <div className="flex w-full flex-wrap items-center gap-1 pt-0.5 sm:ml-auto sm:w-auto sm:pt-0">
                      {VAULT_TAGS.map((tg) => (
                        <button
                          key={tg}
                          type="button"
                          onClick={() => appStore.upsertVault({ ...v, tag: v.tag === tg ? "" : tg })}
                          className={`min-h-[28px] rounded px-2 py-0.5 text-[10.5px] font-semibold sm:min-h-0 sm:px-1.5 sm:text-[10px] ${
                            v.tag === tg
                              ? "bg-blue-600 text-white"
                              : "bg-slate-200/70 text-slate-500 hover:bg-slate-300/70 dark:bg-slate-800 dark:text-slate-400"
                          }`}
                        >
                          {tg}
                        </button>
                      ))}
                    </div>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </V3WorkspaceFrame>

      {/* SECTION 2: Recommended Top-4 Multi-Window Launchpad (Slim Strip when locked, Compact Grid when logged in) */}
      <V3WorkspaceFrame>
        {!authToken ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px]">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600 text-[10px] font-bold text-white">
                RP
              </span>
              <span className="font-semibold text-slate-900 dark:text-white">
                官方推荐组合 · 4 窗开号与实测
              </span>
              <div className="hidden md:flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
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
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/75 transition-colors hover:bg-blue-600 hover:text-white sm:min-h-0 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800"
            >
              <Lock className="h-3 w-3" />
              登录解锁 Top 4
            </button>
          </div>
        ) : (
          <div className="p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600 text-[10px] font-bold text-white">
                  RP
                </span>
                <h2 className="text-[13.5px] font-bold text-slate-900 sm:text-[14px] dark:text-white">
                  官方推荐组合 · 一键并行 4 窗注册与实测
                </h2>
                <span className="hidden xl:inline text-[11px] text-slate-500 dark:text-slate-400">{preset.desc}</span>
              </div>

              <V3SegmentedControl<PresetId> ariaLabel="推荐组合" value={presetId} options={PRESETS.map(p => ({value:p.id,label:p.label,title:p.desc}))} onChange={setPresetId} />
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
                  : (saved?.accountEmail || saved?.accountUsername || unifiedProfile.email || unifiedProfile.username || "").trim();
                const cardPwd = saved?.detachUnified
                  ? (saved.accountSecret || "").trim()
                  : (
                      saved?.accountSecret ||
                      (knownDom ? resolveManagedSitePassword(unifiedProfile, knownDom) : "") ||
                      ""
                    ).trim();
                const showDerivedCopy = Boolean(cardPwd || (!saved?.detachUnified && unifiedProfile.masterPassword.trim()));
                const cardBusyKey = row.siteToken || row.domain;
                const isCardBusy = Boolean(revealingMap[cardBusyKey]);

                const setCardBusy = (busy: boolean) =>
                  setRevealingMap((prev) => ({ ...prev, [cardBusyKey]: busy }));

                return (
                  <div
                    key={row.siteToken || row.domain}
                    className="flex min-w-0 flex-col justify-between rounded-xl border border-slate-200/85 bg-slate-50/55 p-2.5 transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950/55 dark:hover:border-blue-700"
                  >
                    <div className="min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-900 font-mono text-[10px] font-bold text-white dark:bg-blue-600">
                              #{idx + 1}
                            </span>
                            <Link
                              href={
                                `/s/${encodeURIComponent(row.siteToken || row.domain)}`
                              }
                              className="truncate text-[12.5px] font-bold text-slate-900 hover:text-blue-600 dark:text-white"
                            >
                              {row.name}
                            </Link>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-400">
                            {knownDom || row.domain}
                          </div>
                        </div>
                        <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
                          <ScoreRingGauge score={row.score} />
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] tnum">
                        <span
                          className={`rounded px-1.5 py-0.5 font-bold ${
                            (row.uptime30d ?? 0) >= 98
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                          }`}
                        >
                          30天 {row.uptime30d != null ? `${Math.round(row.uptime30d)}%` : "监测中"}
                        </span>
                        {row.medianMs != null && (
                          <span className="rounded bg-white px-1.5 py-0.5 font-semibold text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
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
                        <span className="font-mono tnum font-semibold text-slate-700 dark:text-slate-200">
                          {unifiedQuote?.inCny != null ? `${fmtMoney(unifiedQuote.inCny)}/M起` : "暂无报价"}
                        </span>
                      </div>

                      {(cardEmail || showDerivedCopy) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-slate-200/60 pt-1.5 dark:border-slate-800">
                          {cardEmail && (
                            <button
                              type="button"
                              onClick={() => void copyText(`rec-mail:${cardBusyKey}`, cardEmail, `已复制邮箱 ${cardEmail}`)}
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 sm:min-h-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                                  await copyText(`rec-pwd:${cardBusyKey}`, cardPwd, `已复制 ${row.name} 的专属密码`);
                                  return;
                                }
                                setCardBusy(true);
                                try {
                                  const resolved = await resolveRealSite(row, "register");
                                  if (!resolved) return;
                                  const pwd = resolveManagedSitePassword(unifiedProfile, resolved.domain);
                                  if (pwd) await copyText(`rec-pwd:${cardBusyKey}`, pwd, `已复制 ${row.name} 的专属密码`);
                                } finally {
                                  setCardBusy(false);
                                }
                              }}
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-700 hover:bg-indigo-100 sm:min-h-0 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                            >
                              {copiedId === `rec-pwd:${cardBusyKey}` ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <KeyRound className="h-3 w-3" />
                              )}
                              复制专属密码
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
                            window.open(`https://${row.domain}/register`, `rc_reg_${row.domain}`, "width=1080,height=760,noopener");
                            return;
                          }
                          const placeholder = window.open("about:blank", `rc_reg_${row.siteToken || row.domain}`, "width=1080,height=760");
                          setCardBusy(true);
                          try {
                            const resolved = await resolveRealSite(row, "register");
                            if (!resolved) {
                              if (placeholder && !placeholder.closed) placeholder.close();
                              return;
                            }
                            const targetUrl = resolved.goRegisterUrl || resolved.registerUrl || `https://${resolved.domain}/register`;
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
                        className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-60 sm:min-h-0 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <UserPlus className="h-3 w-3" /> 注册↗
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
                        className="inline-flex min-h-[34px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                            appStore.openKeyTester(existing.domain, row.name, existing.baseUrl || `https://${existing.domain}`);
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
                              ? `已登记 ${row.name}（${realDom}）并同步托管邮箱与专属密码`
                              : `已将 ${row.name}（${realDom}）加入上方「我用过的站点」列表，可补充账号与 Key`,
                          );
                        }}
                        className="inline-flex min-h-[34px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-60 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        {isCardBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : saved ? (saved.lastTest?.ok ? "✓ 已测" : "测Key") : "+ 登记"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/85 bg-slate-50/60 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-950/45">
              <div className="flex items-center gap-1.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                <span>
                  当前组合：<strong className="font-semibold text-slate-900 dark:text-white">{preset.label}</strong>
                </span>
              </div>
              <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
                <button
                  type="button"
                  disabled={top4.length === 0 || batchRevealing}
                  onClick={() =>
                    void handleUnifiedBatchRegister(
                      top4.map((r) => ({ domain: r.domain, name: r.name, siteToken: r.siteToken })),
                      true,
                    )
                  }
                  className="inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-md bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:opacity-50 sm:min-h-0 sm:w-auto"
                >
                  {batchRevealing ? <Loader2 className="h-3 w-3 animate-spin" /> : <UserPlus className="h-3 w-3" />}
                  统一邮箱密码批量开 4 站并托管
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
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50 sm:min-h-0 sm:flex-initial dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Grid2x2 className="h-3 w-3 text-slate-500" /> 4 窗同屏打开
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
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50 sm:min-h-0 sm:flex-initial dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Camera className="h-3 w-3 text-blue-600" /> 实机截图（带 Logo）
                </button>
              </div>
            </div>
          </div>
        )}
      </V3WorkspaceFrame>

      {/* SECTION 2.5: Zero-Knowledge Probe Targets Exporter (100% browser-local, zero network) */}
      <VaultExportHelper />

      {/* SECTION 3: Local Browser Monitor Log (collapsed <details> by default when vault has sites) */}
      {monitorLog.length > 0 && (
        <details
          open={monitorLogOpen}
          className="group overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900"
        >
          <summary
            onClick={(e) => {
              e.preventDefault();
              setMonitorLogOpen((v) => !v);
            }}
            className="flex min-h-[40px] cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2 select-none hover:bg-slate-50/70 sm:min-h-0 dark:hover:bg-slate-800/40 [&::-webkit-details-marker]:hidden"
          >
            <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
              <Activity className="h-4 w-4 shrink-0 text-emerald-600" />
              <span className="truncate font-semibold text-slate-900 dark:text-white">
                本机浏览器最近操作记录
              </span>
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                {monitorLog.length} 条
              </span>
              <span className="hidden truncate text-[11px] text-slate-400 md:inline">
                仅存当前设备 · 绝不上传
              </span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <span>{monitorLogOpen ? "收起" : "展开"}</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${monitorLogOpen ? "rotate-180" : ""}`} />
            </span>
          </summary>

          <div className="border-t border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
              <span>仅记录你在本设备打开窗口或测 Key 的耗时结果，绝不上传或串号显示他人数据。</span>
              <button
                type="button"
                onClick={() => {
                  appStore.clearMonitorLog();
                  showToast("已清空本机操作记录");
                }}
                className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                <Trash2 className="h-3 w-3" /> 清空记录
              </button>
            </div>
            <ul className="max-h-[260px] space-y-1 overflow-y-auto pr-1">
              {monitorLog.slice(0, 25).map((ev) => (
                <li
                  key={ev.id}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-1.5 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/70"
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
