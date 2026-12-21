import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Columns2,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Grid2x2,
  KeyRound,
  LayoutPanelLeft,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  UserPlus,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { fmtMoney, fmtRank, fmtSecZh, formatRelativeTime } from "@relay/shared";
import {
  type AdminProcurementWorkspaceResponse,
  fetchAdminProcurement,
  fetchSiteDetail,
  fetchSiteHistory,
  fetchSiteIntel,
  getCachedReveal,
  isMaskedDomain,
  postSiteIntel,
  probeSiteEmbed,
  type ProcurementCandidateRow,
  type ProcurementStage,
  reportSiteTelemetry,
  revealSite,
  upsertAdminProcurementDecision,
  verifyApiKey,
} from "../lib/api";
import {
  appStore,
  getLocalDateStr,
  type OpenSiteTab,
  resolveManagedSitePassword,
  type SiteLoginMethod,
  type SiteUsageStatus,
  useAppStore,
  type VaultEntry,
  type VaultGroupItem,
  type VaultKeyItem,
  type WorkspaceLayout,
} from "../lib/store";
import {
  type E2eeCookieItem,
  fetchDecryptedSiteBundle,
  isAdminE2eeUnlocked,
  saveEncryptedSiteBundle,
} from "../lib/e2eeCloudVault";
import { type CaptureCategory, CaptureRedactorModal } from "./CaptureRedactorModal";
import { ExtensionInstallModal } from "./ExtensionInstallModal";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

const MANAGE_PAY_OPTIONS = ["支付宝", "微信支付", "发卡网", "USDT", "银行卡/Stripe"] as const;
const MIN_TOPUP_QUICK = [1, 5, 10, 50] as const;
const FLAGSHIP_PROJECT_PRESETS: Array<{ slug: string; label: string }> = [
  { slug: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { slug: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { slug: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { slug: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
  { slug: "deepseek-v3.2", label: "DeepSeek V3.2" },
  { slug: "gemini-4-carbon", label: "Gemini 4 Carbon" },
  { slug: "gpt-image-2.6", label: "GPT Image 2.6" },
  { slug: "seedream-5.5", label: "Seedream 5.5" },
];
const isValidSkApiKey = (value: string): boolean => /^sk-[A-Za-z0-9_-]{13,253}$/.test(value.trim());

type StationManageStatus = "shortlisted" | "trial_topup" | "live_prod" | "eliminated";

const MANAGE_STATUS_OPTIONS: Array<{
  id: StationManageStatus;
  emoji: string;
  label: string;
  shortLabel: string;
  procStage: ProcurementStage;
  vaultStatus: SiteUsageStatus;
  vaultTag: string;
  activeCls: string;
  badgeCls: string;
}> = [
  {
    id: "shortlisted",
    emoji: "⭐",
    label: "备选收藏",
    shortLabel: "备选收藏",
    procStage: "shortlisted",
    vaultStatus: "registered",
    vaultTag: "备选",
    activeCls: "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200",
    badgeCls: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  },
  {
    id: "trial_topup",
    emoji: "💰",
    label: "已试充",
    shortLabel: "已试充",
    procStage: "pilot_testing",
    vaultStatus: "using",
    vaultTag: "已试充",
    activeCls: "border-amber-500 bg-amber-50 text-amber-800 dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200",
    badgeCls: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  },
  {
    id: "live_prod",
    emoji: "✅",
    label: "设为主力",
    shortLabel: "主力上线",
    procStage: "gate3_primary",
    vaultStatus: "using",
    vaultTag: "主力",
    activeCls: "border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-200",
    badgeCls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  {
    id: "eliminated",
    emoji: "🚫",
    label: "淘汰拉黑",
    shortLabel: "已淘汰",
    procStage: "trap_rejected",
    vaultStatus: "paused",
    vaultTag: "已淘汰",
    activeCls: "border-rose-500 bg-rose-50 text-rose-700 dark:border-rose-500 dark:bg-rose-950/60 dark:text-rose-200",
    badgeCls: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
  },
];

function getManageStatusMeta(status: StationManageStatus | "" | undefined) {
  return MANAGE_STATUS_OPTIONS.find((item) => item.id === status) ?? null;
}

function mapProcStageToManageStatus(stage?: ProcurementStage | string | null): StationManageStatus | "" {
  switch (stage) {
    case "gate3_primary":
    case "gate3_backup":
      return "live_prod";
    case "pilot_testing":
    case "gate2_approved":
      return "trial_topup";
    case "trap_rejected":
      return "eliminated";
    case "shortlisted":
    case "stage25_verified":
      return "shortlisted";
    default:
      return "";
  }
}

function mapVaultToManageStatus(saved?: VaultEntry | null): StationManageStatus | "" {
  if (!saved) return "";
  if (saved.tag === "已淘汰" || saved.status === "paused") return "eliminated";
  if (saved.tag === "主力") return "live_prod";
  if (saved.tag === "已试充") return "trial_topup";
  if (saved.tag === "备选") return "shortlisted";
  if (saved.status === "using") return "live_prod";
  if (saved.status === "testing") return "trial_topup";
  if (saved.status === "registered") return "shortlisted";
  return "";
}

function formatCompactNumberInput(val: number): string {
  if (!Number.isFinite(val)) return "";
  const rounded = Math.round(val * 1000) / 1000;
  return String(rounded);
}

function parsePositiveNumberString(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? formatCompactNumberInput(raw) : "";
  }
  if (typeof raw !== "string") return "";
  const match = raw.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!match) return "";
  const num = Number(match[0]);
  return Number.isFinite(num) && num > 0 ? formatCompactNumberInput(num) : "";
}

function parseNonNegNumberString(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? formatCompactNumberInput(raw) : "";
  }
  if (typeof raw !== "string") return "";
  const match = raw.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!match) return "";
  const num = Number(match[0]);
  return Number.isFinite(num) && num >= 0 ? formatCompactNumberInput(num) : "";
}

function parseRateFromHint(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0.05 && raw <= 20 ? formatCompactNumberInput(raw) : "";
  }
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";
  const ratioMatch = s.match(/[¥￥]?\s*(\d+(?:\.\d+)?)\s*=\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (ratioMatch) {
    const left = Number(ratioMatch[1]);
    const right = Number(ratioMatch[2]);
    if (Number.isFinite(left) && Number.isFinite(right) && left > 0 && right > 0) {
      const rate = left / right;
      if (rate >= 0.05 && rate <= 20) return formatCompactNumberInput(rate);
    }
  }
  const num = Number(parsePositiveNumberString(s));
  return Number.isFinite(num) && num >= 0.05 && num <= 20 ? formatCompactNumberInput(num) : "";
}

function parseOptionalPositiveNum(raw: string): number | null {
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseOptionalNonNegNum(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizePayMethodsInput(raw: string | string[] | null | undefined): string[] {
  const tokens = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，/、|\s]+/)
      : [];
  const out: string[] = [];
  const push = (label: (typeof MANAGE_PAY_OPTIONS)[number]) => {
    if (!out.includes(label)) out.push(label);
  };
  for (const item of tokens) {
    const s = String(item || "").trim().toLowerCase();
    if (!s) continue;
    if (s.includes("支付宝") || s.includes("alipay")) push("支付宝");
    else if (s.includes("微信") || s.includes("wechat") || s.includes("wx")) push("微信支付");
    else if (s.includes("发卡") || s.includes("卡密") || s.includes("faka") || s.includes("redeem")) push("发卡网");
    else if (s.includes("usdt") || s.includes("crypto") || s.includes("trc") || s.includes("币")) push("USDT");
    else if (s.includes("银行") || s.includes("stripe") || s.includes("card") || s.includes("visa") || s.includes("master")) {
      push("银行卡/Stripe");
    }
  }
  return out;
}

function extractSiteContactHint(deepProfile: Record<string, unknown> | null | undefined): string {
  if (!deepProfile || typeof deepProfile !== "object") return "";
  const sup = (deepProfile.support && typeof deepProfile.support === "object"
    ? deepProfile.support
    : {}) as Record<string, unknown>;
  const parts: string[] = [];
  const pushUnique = (v: string) => {
    const clean = v.trim();
    if (clean && !parts.includes(clean)) parts.push(clean);
  };
  const takeList = (val: unknown, prefix: string) => {
    const arr = Array.isArray(val) ? val : typeof val === "string" && val.trim() ? [val] : [];
    for (const item of arr.slice(0, 2)) {
      const s = typeof item === "string" ? item.trim() : "";
      if (!s) continue;
      pushUnique(s.includes(":") || s.includes("：") || s.startsWith("http") ? s : `${prefix}${s}`);
    }
  };
  takeList(sup.wechat ?? sup.wechats, "微信:");
  takeList(sup.qq ?? sup.qqGroup ?? sup.qqGroups, "QQ群:");
  takeList(sup.telegram ?? sup.tg, "TG:");
  if (typeof sup.contact === "string" && sup.contact.trim()) pushUnique(sup.contact);
  if (parts.length === 0 && typeof sup.supportUrl === "string" && sup.supportUrl.trim()) {
    pushUnique(sup.supportUrl.trim());
  }
  return parts.join(" / ").slice(0, 160);
}

function inferModelFromHint(hint?: string | null): string | null {
  const s = (hint || "").trim().toLowerCase();
  if (!s) return null;
  if (/gpt[-_ ]?image|image[-_ ]?2\.6/.test(s)) return "gpt-image-2.6";
  if (/seedream/.test(s)) return "seedream-5.5";
  if (/\bgpt\b|gpt[-_ ]?\d|chatgpt|codex|\bo[134]\b/.test(s)) return "gpt-6.3-astra";
  if (/deepseek|\bds\b/.test(s)) return "deepseek-v4.1-flash";
  if (/gemini/.test(s)) return "gemini-4-carbon";
  if (/opus/.test(s)) return "claude-opus-5-5";
  if (/claude|sonnet|haiku/.test(s)) return "claude-sonnet-5-5";
  return null;
}

function isGenericKeyLabel(label?: string | null): boolean {
  const s = (label || "").trim();
  return (
    !s ||
    s === "自动捕获 Key" ||
    s === "站内回填 Key" ||
    s === "同步令牌" ||
    s === "默认 Key" ||
    s === "站内新建 Key"
  );
}

type KeyContext = Required<Pick<VaultEntry, "model" | "protocol">> & { groupName: string };

function resolveKeyContext(
  ctx: OpenSiteTab["quoteContext"],
  draft?: KeyContext,
  saved?: VaultEntry,
  apiKey?: string,
  keyHint?: string,
): KeyContext {
  const savedKey = saved?.keys?.find((key) => key.apiKey === apiKey) || saved?.keys?.[0];
  const ctxModel = ctx?.rawModel?.trim() || ctx?.modelSlug?.trim() || "";
  const hintModel =
    inferModelFromHint(keyHint) ||
    inferModelFromHint(ctx?.groupName) ||
    inferModelFromHint(savedKey?.label) ||
    inferModelFromHint(savedKey?.groupName) ||
    inferModelFromHint(draft?.groupName);
  const rawDraftModel = draft?.model?.trim() || "";
  const rawSavedModel = savedKey?.model?.trim() || saved?.model?.trim() || "";
  const effectiveDraftModel =
    rawDraftModel && !(rawDraftModel === "claude-sonnet-5-5" && hintModel && hintModel !== "claude-sonnet-5-5")
      ? rawDraftModel
      : "";
  const effectiveSavedModel =
    rawSavedModel && !(rawSavedModel === "claude-sonnet-5-5" && hintModel && hintModel !== "claude-sonnet-5-5")
      ? rawSavedModel
      : "";
  const model = ctxModel || hintModel || effectiveDraftModel || effectiveSavedModel || "gpt-6.3-astra";
  const groupName = ctx?.groupName?.trim() || draft?.groupName?.trim() || savedKey?.groupName?.trim() || "";
  const protocol: "openai" | "anthropic" =
    ctx?.protocol ||
    (model.toLowerCase().includes("claude") ? "anthropic" : undefined) ||
    draft?.protocol ||
    savedKey?.protocol ||
    saved?.protocol ||
    "openai";
  return { model, groupName, protocol };
}

function saveWorkspaceKey(domain: string, name: string, key: Parameters<typeof appStore.addKeyToSite>[2]) {
  const id = appStore.addKeyToSite(domain, name, key);
  // addKeyToSite deduplicates existing keys without updating generic labels, groupName, model or protocol.
  const stored = appStore.getSnapshot().vault.find((v) => v.domain === domain)?.keys?.find((k) => k.id === id);
  if (stored) {
    const patch: Partial<Omit<VaultKeyItem, "id" | "createdAt">> = {};
    if (key.label && !isGenericKeyLabel(key.label) && isGenericKeyLabel(stored.label)) {
      patch.label = key.label;
    }
    if (key.groupName?.trim() && key.groupName.trim() !== (stored.groupName || "").trim()) {
      patch.groupName = key.groupName.trim();
    }
    if (key.model && stored.model !== key.model) {
      patch.model = key.model;
    }
    if (key.protocol && stored.protocol !== key.protocol) {
      patch.protocol = key.protocol;
    }
    if (Object.keys(patch).length > 0) {
      appStore.updateKeyInSite(domain, id, patch);
    }
  }
  return id;
}

const SCALE_PRESETS: Array<{ value: number; label: string; hint: string }> = [
  { value: 1, label: "100%", hint: "原尺寸" },
  { value: 0.85, label: "85%", hint: "轻度缩略" },
  { value: 0.75, label: "75%", hint: "推荐 · 桌面版" },
  { value: 0.65, label: "65%", hint: "宽屏桌面" },
  { value: 0.5, label: "50%", hint: "超大视口" },
];

const MULTI_PART_TLDS = new Set([
  "co.uk",
  "org.uk",
  "com.cn",
  "net.cn",
  "org.cn",
  "com.hk",
  "com.tw",
  "co.jp",
  "com.au",
  "co.kr",
  "com.sg",
  "pages.dev",
  "workers.dev",
  "vercel.app",
]);

function isCompanionAtLeast(version: string | null, minMajor: number, minMinor: number): boolean {
  if (!version) return false;
  const parts = version.trim().split(".").map((n) => Number.parseInt(n, 10));
  const rawMajor = parts[0];
  const rawMinor = parts[1];
  const major = rawMajor !== undefined && Number.isFinite(rawMajor) ? rawMajor : 0;
  const minor = rawMinor !== undefined && Number.isFinite(rawMinor) ? rawMinor : 0;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

function isCompanionAtLeast110(version: string | null): boolean {
  return isCompanionAtLeast(version, 1, 1);
}

function isCompanionAtLeast140(version: string | null): boolean {
  return isCompanionAtLeast(version, 1, 4);
}

function isCompanionAtLeast150(version: string | null): boolean {
  return isCompanionAtLeast(version, 1, 5);
}

function isCompanionAtLeast160(version: string | null): boolean {
  return isCompanionAtLeast(version, 1, 6);
}

function toAbsolutePublicUrl(rawUrl: string, fallbackDomain: string, path = ""): string {
  const fallback = `https://${fallbackDomain}${path}`;
  if (!rawUrl) return fallback;
  try {
    const resolved = new URL(rawUrl, window.location.origin);
    const host = resolved.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      return fallback;
    }
    if (resolved.protocol === "https:" || resolved.protocol === "http:") {
      return resolved.href;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function getBrandRootLabel(host: string): string {
  const clean = host.trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length < 2) return "";
  const secondLast = parts[parts.length - 2] ?? "";
  const last = parts[parts.length - 1] ?? "";
  const lastTwo = `${secondLast}.${last}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts[parts.length - 3] ?? "";
  }
  return secondLast;
}

interface AcctSyncState {
  loggedIn: boolean;
  balanceText?: string;
  balance?: number | null;
  engine?: string;
  defaultGroup?: string;
  groups: VaultGroupItem[];
  syncedAt: number;
}

interface SiteViewportProps {
  tab: OpenSiteTab;
  active: boolean;
  compact: boolean;
  scale: number;
  hidden?: boolean;
  canSolo?: boolean;
  isSolo?: boolean;
  onToggleSolo?: () => void;
  vaultEntry?: VaultEntry;
  resolvedEmail?: string;
  resolvedUsername?: string;
  resolvedPwd?: string;
  companionExtVersion: string | null;
  acctSync?: AcctSyncState;
  selectedGroup?: string;
  syncingAccount?: boolean;
  creatingToken?: boolean;
  onSelectGroup?: (group: string) => void;
  onSyncAccount?: () => void;
  onQuickCreateToken?: (group?: string) => void;
  onFrameLoaded?: () => void;
  onOpenExtModal: () => void;
  onAutofillNotify: (msg: string) => void;
  onFocus: () => void;
  onCapture: () => void;
  navRequest?: { path: string; nonce: number } | null;
}

/**
 * Single lag-free site viewport:
 * - Safely waits for rp_... / masked domain reveal before loading any iframe or probe
 * - When 中转雷达 Chrome Companion is connected, skips X-Frame-Options probe block screen and enables 1-click local autofill
 * - Preflights X-Frame-Options / CSP via Worker (<150ms cached) when extension is not installed
 * - Supports virtual desktop scaling (zoom), pause/resume, and non-destructive solo maximize
 */
function SiteViewport({
  tab,
  active,
  compact,
  scale,
  hidden = false,
  canSolo = false,
  isSolo = false,
  onToggleSolo,
  vaultEntry,
  resolvedEmail = "",
  resolvedUsername = "",
  resolvedPwd = "",
  companionExtVersion,
  acctSync,
  selectedGroup = "",
  syncingAccount = false,
  creatingToken = false,
  onSelectGroup,
  onSyncAccount,
  onQuickCreateToken,
  onFrameLoaded,
  onOpenExtModal,
  onAutofillNotify,
  onFocus,
  onCapture,
  navRequest,
}: SiteViewportProps) {
  const [frameKey, setFrameKey] = useState(0);
  const [panePath, setPanePath] = useState("");
  const [forceIframe, setForceIframe] = useState(false);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [slowHint, setSlowHint] = useState(false);
  const [copiedField, setCopiedField] = useState<"email" | "pwd" | null>(null);
  const [autofilledFlash, setAutofilledFlash] = useState(false);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const prevConnectedRef = useRef(Boolean(companionExtVersion));

  const companionConnected = Boolean(companionExtVersion);
  const isLegacyCompanion = companionExtVersion === "1.0.0";
  const hasManagedWindow = isCompanionAtLeast110(companionExtVersion);
  const isUnresolved = Boolean(tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain));
  const hasRevealErr = Boolean(tab.revealError && isUnresolved);
  const targetUrl = !isUnresolved ? `https://${tab.domain}` : "";
  const iframeSrc = targetUrl ? (panePath ? `${targetUrl}${panePath}` : targetUrl) : "";
  const todayStr = getLocalDateStr();
  const isCheckinTracked = Boolean(
    vaultEntry &&
      (vaultEntry.checkinSupported === true ||
        (vaultEntry.checkinSupported !== false && vaultEntry.tag === "免费试")),
  );
  const checkedInToday = Boolean(vaultEntry && vaultEntry.lastCheckinDate === todayStr);

  useEffect(() => {
    setPanePath("");
  }, [tab.domain]);

  const navigateInSite = (nextPath: string) => {
    if (blocked) {
      openStandalone(nextPath);
      return;
    }
    setPanePath(nextPath);
    setFrameKey((k) => k + 1);
  };

  const copyField = async (field: "email" | "pwd", value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField((cur) => (cur === field ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const { data: probe, isLoading: probing } = useQuery({
    queryKey: ["probe-embed", tab.domain],
    queryFn: () => probeSiteEmbed(tab.domain),
    enabled: !isUnresolved && !companionConnected && !tab.paused,
    staleTime: 30 * 60_000,
    retry: false,
  });

  // When companion extension is connected, skip the X-Frame-Options block screen completely!
  const blocked = !isUnresolved && !companionConnected && Boolean(probe && !probe.embeddable && !forceIframe);

  const lastNavNonceRef = useRef(0);
  useEffect(() => {
    if (!navRequest || navRequest.nonce === lastNavNonceRef.current) return;
    lastNavNonceRef.current = navRequest.nonce;
    if (blocked) {
      openStandalone(navRequest.path);
      return;
    }
    setPanePath(navRequest.path);
    setFrameKey((k) => k + 1);
  }, [navRequest, blocked]);

  useEffect(() => {
    const prev = prevConnectedRef.current;
    prevConnectedRef.current = companionConnected;
    if (!prev && companionConnected && !isUnresolved && !tab.paused) {
      setFrameKey((k) => k + 1);
    }
  }, [companionConnected, isUnresolved, tab.paused]);

  useEffect(() => {
    if (tab.paused || blocked || isUnresolved) return;
    setStartedAt(Date.now());
    setLoadMs(null);
    setSlowHint(false);
    const t = setTimeout(() => setSlowHint(true), 3200);
    return () => clearTimeout(t);
  }, [tab.domain, tab.paused, blocked, isUnresolved, frameKey]);

  const handleLoad = () => {
    if (isUnresolved) return;
    const ms = Math.max(10, Date.now() - startedAt);
    setLoadMs(ms);
    setSlowHint(false);
    appStore.logMonitor({
      domain: tab.domain,
      name: tab.name,
      kind: "browse",
      ok: true,
      ms,
      detail: `观察舱加载完成 (${fmtSecZh(ms)})`,
    });
    onFrameLoaded?.();
  };

  const resolveOutboundUrl = (path = "") => {
    const freshGo = tab.revealedAt && Date.now() - tab.revealedAt < 240_000;
    if (freshGo) {
      if (path === "/register" && tab.goRegisterUrl) return tab.goRegisterUrl;
      if (path === "/token" && tab.goTokenUrl) return tab.goTokenUrl;
      if (!path && tab.goUrl) return tab.goUrl;
    }
    return path ? `${targetUrl}${path}` : targetUrl;
  };

  const computePaneBounds = () => {
    const el = paneRef.current;
    const rect = el ? el.getBoundingClientRect() : null;
    const winLeft = Number.isFinite(window.screenX) ? window.screenX : 0;
    const winTop = Number.isFinite(window.screenY) ? window.screenY : 0;
    const chromeTop = Math.min(140, Math.max(0, window.outerHeight - window.innerHeight));
    const chromeLeft = Math.max(0, Math.round((window.outerWidth - window.innerWidth) / 2));
    if (rect && rect.width >= 300 && rect.height >= 240) {
      return {
        left: Math.round(winLeft + chromeLeft + rect.left),
        top: Math.round(winTop + chromeTop + rect.top),
        width: Math.max(480, Math.round(rect.width)),
        height: Math.max(420, Math.round(rect.height)),
      };
    }
    return {
      left: Math.round(winLeft + 48),
      top: Math.round(winTop + 88),
      width: 1080,
      height: 760,
    };
  };

  const dispatchManagedOrPopup = (
    url: string,
    domain: string,
    path: string,
    bounds: { left: number; top: number; width: number; height: number },
  ) => {
    if (hasManagedWindow) {
      const finalUrl = toAbsolutePublicUrl(url, domain, path);
      window.postMessage(
        {
          type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
          url: finalUrl,
          domain,
          left: bounds.left,
          top: bounds.top,
          width: bounds.width,
          height: bounds.height,
          forceNavigate: Boolean(path),
        },
        window.location.origin,
      );
      return;
    }
    const features = `popup,width=${bounds.width},height=${bounds.height},left=${bounds.left},top=${bounds.top},noopener`;
    window.open(url, `rp_pop_${domain}${path ? "_sub" : ""}`, features);
  };

  const openStandalone = (path = "") => {
    const bounds = computePaneBounds();

    if (isUnresolved) {
      const lookup = tab.siteToken || tab.domain;
      const cached = getCachedReveal(lookup);
      if (cached && cached.domain && !isMaskedDomain(cached.domain)) {
        const directUrl =
          path === "/register"
            ? cached.goRegisterUrl || `${cached.baseUrl || `https://${cached.domain}`}/register`
            : path === "/token"
              ? cached.goTokenUrl || `${cached.baseUrl || `https://${cached.domain}`}/token`
              : cached.goUrl || cached.baseUrl || `https://${cached.domain}`;
        dispatchManagedOrPopup(directUrl, cached.domain, path, bounds);
        return;
      }
      if (hasManagedWindow) {
        void revealSite(lookup, path === "/register" ? "register" : path === "/token" ? "token" : "visit")
          .then((rev) => {
            appStore.rememberSiteToken(lookup, rev.domain);
            const url =
              path === "/register"
                ? rev.goRegisterUrl || rev.registerUrl
                : path === "/token"
                  ? rev.goTokenUrl || rev.tokenUrl
                  : rev.goUrl || rev.baseUrl;
            dispatchManagedOrPopup(url, rev.domain, path, bounds);
          })
          .catch(() => {
            // ignore reveal errors
          });
        return;
      }
      const win = window.open(
        "about:blank",
        `rp_pop_${lookup}${path ? "_sub" : ""}`,
        `popup,width=${bounds.width},height=${bounds.height},left=${bounds.left},top=${bounds.top}`,
      );
      void revealSite(lookup, path === "/register" ? "register" : path === "/token" ? "token" : "visit")
        .then((rev) => {
          appStore.rememberSiteToken(lookup, rev.domain);
          const url =
            path === "/register"
              ? rev.goRegisterUrl || rev.registerUrl
              : path === "/token"
                ? rev.goTokenUrl || rev.tokenUrl
                : rev.goUrl || rev.baseUrl;
          if (win && !win.closed) {
            try {
              win.opener = null;
            } catch {
              // ignore
            }
            win.location.replace(url);
          } else {
            dispatchManagedOrPopup(url, rev.domain, path, bounds);
          }
        })
        .catch(() => {
          if (win && !win.closed) win.close();
        });
      return;
    }

    const url = resolveOutboundUrl(path);
    dispatchManagedOrPopup(url, tab.domain, path, bounds);
    appStore.logMonitor({
      domain: tab.domain,
      name: tab.name,
      kind: "browse",
      ok: true,
      ms: probe?.probeMs || loadMs || 0,
      detail: hasManagedWindow
        ? path === "/register"
          ? "已用伴侣真窗打开注册页"
          : path === "/token"
            ? "已用伴侣真窗打开令牌管理页"
            : "已用伴侣真窗原生打开官网"
        : path === "/register"
          ? "已打开独立注册页"
          : path === "/token"
            ? "已打开令牌管理页"
            : "已用独立弹窗打开官网",
    });
  };

  const handleLocalAutofill = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isUnresolved) return;
    if (!resolvedEmail && !resolvedUsername && !resolvedPwd) {
      onAutofillNotify(`尚未配置 ${tab.name} 的账号或统一开号密码：请去「我的账号与 Key」设置，或在右侧「Key 管理」填写邮箱`);
      return;
    }
    window.postMessage(
      {
        type: "RELAYPRICE_AUTOFILL_REQUEST",
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
        email: resolvedEmail,
        username: resolvedUsername,
        password: resolvedPwd,
      },
      window.location.origin,
    );
    const pendingMsg = `⏳ 正在向 ${tab.name} 窗口发送本地填表指令…`;
    onAutofillNotify(pendingMsg);
    window.setTimeout(() => {
      setAutofilledFlash((cur) => cur);
      // If extension never replied within 3s, replace pending notice with actionable F5 hint
      window.dispatchEvent(new CustomEvent("rp:autofill-timeout-check", { detail: { pendingMsg, name: tab.name } }));
    }, 3000);
  };

  return (
    <div
      ref={paneRef}
      onMouseDown={onFocus}
      className={`${hidden ? "hidden" : "flex"} ${
        compact ? "min-h-[220px] md:min-h-0" : "min-h-0"
      } flex-col overflow-hidden rounded-xl border bg-white dark:bg-slate-950 ${
        active
          ? "border-blue-500 ring-1 ring-blue-500/30"
          : "border-slate-200 dark:border-slate-800"
      }`}
    >
      {/* Compact Pane Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              tab.paused
                ? "bg-slate-400"
                : hasRevealErr
                  ? "bg-rose-500"
                  : isUnresolved
                    ? "bg-blue-500 animate-pulse"
                    : blocked
                      ? "bg-amber-500"
                      : "bg-emerald-500"
            }`}
          />
          <strong className="truncate font-bold text-slate-900 dark:text-white">{tab.name}</strong>
          {!compact && !isUnresolved && (
            <span className="hidden xl:inline truncate font-mono text-[11px] text-slate-400">{tab.domain}</span>
          )}
          {loadMs != null && !blocked && !tab.paused && !isUnresolved && (
            <span className="rounded bg-emerald-50 px-1.5 py-0 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 tnum">
              {fmtSecZh(loadMs)}
            </span>
          )}
          {blocked && (
            <span
              title="该站禁止站内嵌框，点击下方按钮在新窗口打开即可"
              className="whitespace-nowrap rounded bg-amber-50 px-1.5 py-0 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            >
              需新窗口打开
            </span>
          )}
          {vaultEntry?.lastTest ? (
            <span
              className={`rounded px-1.5 py-0 text-[10px] font-bold tnum ${
                vaultEntry.lastTest.ok
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
              }`}
              title={`本机 Key 实测：${vaultEntry.lastTest.model}`}
            >
              {vaultEntry.lastTest.ok ? `✓ ${fmtSecZh(vaultEntry.lastTest.elapsedMs)}` : "✕ Key失败"}
            </span>
          ) : vaultEntry?.apiKey ? (
            <span className="rounded bg-blue-50 px-1.5 py-0 text-[10px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              已存Key
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {companionConnected && !isUnresolved && (
            <button
              type="button"
              onClick={handleLocalAutofill}
              title={`向 ${tab.name} 本地填入邮箱与专属密码（绝不自动提交、不碰验证码）`}
              className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md px-2 py-1 text-[10.5px] font-bold text-white shadow-xs transition-colors ${
                autofilledFlash
                  ? "bg-emerald-700"
                  : "bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700"
              }`}
            >
              {autofilledFlash ? "✓ 已填表" : "⚡ 本地填表"}
            </button>
          )}
          {isCheckinTracked && !isUnresolved && (
            <button
              type="button"
              disabled={checkedInToday}
              onClick={(e) => {
                e.stopPropagation();
                appStore.markSiteCheckedIn(tab.domain);
                onAutofillNotify(`✓ 已标记 ${tab.name} 今日签到完成`);
              }}
              title={checkedInToday ? `今日已签到 (${todayStr})` : `一键标记 ${tab.name} 今日已签到`}
              className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-1 text-[10.5px] font-bold transition-colors ${
                checkedInToday
                  ? "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "bg-emerald-600 text-white hover:bg-emerald-700"
              }`}
            >
              {checkedInToday ? "✓ 已签" : "✓ 今日已签"}
            </button>
          )}
          {panePath && !blocked && (
            <button
              type="button"
              disabled={isUnresolved}
              onClick={(e) => {
                e.stopPropagation();
                navigateInSite("");
              }}
              title={`在站内返回 ${tab.name} 首页（如遇子页 404 可一键回首页）`}
              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <span>首页</span>
            </button>
          )}
          <button
            type="button"
            disabled={isUnresolved}
            onClick={(e) => {
              e.stopPropagation();
              navigateInSite("/login");
            }}
            title={`在站内切换到 ${tab.name} 登录页（不弹出外部窗口，方便配合右侧密码本）`}
            className="inline-flex items-center gap-0.5 rounded-md border border-blue-200 bg-blue-50 px-1.5 py-1 text-[10.5px] font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <span>登录</span>
          </button>
          <button
            type="button"
            disabled={isUnresolved}
            onClick={(e) => {
              e.stopPropagation();
              navigateInSite("/register");
            }}
            title={`在站内切换到 ${tab.name} 注册页（不弹出外部窗口，方便配合右侧密码本）`}
            className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10.5px] font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
          >
            <UserPlus className="h-3 w-3" />
            {!compact && <span>注册</span>}
          </button>
          <button
            type="button"
            disabled={isUnresolved}
            onClick={(e) => {
              e.stopPropagation();
              navigateInSite("/token");
            }}
            title={`在站内切换到 ${tab.name} 令牌/Key 管理页（不弹出外部窗口）`}
            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <KeyRound className="h-3 w-3" />
            {!compact && <span>令牌</span>}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocus();
              onCapture();
            }}
            title="截取脱敏画面（自动遮挡钱包区）"
            className="hidden md:inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300"
          >
            <Camera className="h-3 w-3" />
            {!compact && <span>截图</span>}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              appStore.togglePauseTab(tab.domain);
            }}
            title={tab.paused ? "恢复画面加载" : "暂停画面释放 CPU/内存"}
            className="hidden md:inline-flex rounded-md p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            {tab.paused ? <Play className="h-3.5 w-3.5 text-emerald-600" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
          {!blocked && !tab.paused && !isUnresolved && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setFrameKey((k) => k + 1);
              }}
              title="刷新此站"
              className="rounded-md p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}
          {canSolo && onToggleSolo && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFocus();
                onToggleSolo();
              }}
              title={isSolo ? "还原多窗分屏（不重载其他窗口）" : "单独放大此窗口（不重载其他窗口）"}
              className={`hidden md:inline-flex rounded-md p-1 transition-colors ${
                isSolo
                  ? "bg-blue-100 text-blue-700 hover:bg-blue-200 dark:bg-blue-950 dark:text-blue-300"
                  : "text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              {isSolo ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            disabled={isUnresolved}
            onClick={(e) => {
              e.stopPropagation();
              openStandalone();
            }}
            title={
              hasManagedWindow
                ? "伴侣独立真窗登录：原生 Cookie / Google·GitHub 第三方登录 / 畅过人机盾，且照样自动填表与回填 Key"
                : "独立弹出窗口原生登录（升级伴侣后可在真窗内继续自动填表与回填 Key）"
            }
            className="inline-flex items-center gap-0.5 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <ExternalLink className="h-3 w-3" />
            <span>{compact ? "真窗" : "真窗登录"}</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              appStore.removeWorkspaceTab(tab.domain);
            }}
            title="关闭此站点"
            className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Active Pane Single-Row Quick Create Key Strip (36px hairline, zero nested cards) */}
      {active && companionConnected && !isUnresolved && !tab.paused && (() => {
        const isLoggedIn = Boolean(acctSync?.loggedIn);
        if (!isLoggedIn) {
          return (
            <div
              aria-label="登录态同步提示条"
              className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/75 px-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-900/75"
            >
              <span className="min-w-0 truncate text-slate-600 dark:text-slate-300">
                在下方登录后可 1 秒直建 Key · 遇 Google/GitHub 或掉登请点右上「真窗登录」
              </span>
              <button
                type="button"
                disabled={syncingAccount}
                onClick={(e) => {
                  e.stopPropagation();
                  onSyncAccount?.();
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <RefreshCw className={`h-3 w-3 ${syncingAccount ? "animate-spin" : ""}`} />
                <span>{syncingAccount ? "同步中…" : "同步登录态"}</span>
              </button>
            </div>
          );
        }

        const syncedGroups =
          acctSync && acctSync.groups.length > 0
            ? acctSync.groups
            : Array.isArray(vaultEntry?.usableGroups)
              ? vaultEntry.usableGroups
              : [];
        const recommendedGroup = tab.quoteContext?.groupName?.trim() || "";
        const matchedRec = recommendedGroup
          ? syncedGroups.find((g) => g.name.toLowerCase() === recommendedGroup.toLowerCase())?.name || ""
          : "";
        const effectiveGroup =
          selectedGroup.trim() ||
          matchedRec ||
          acctSync?.defaultGroup?.trim() ||
          syncedGroups[0]?.name ||
          recommendedGroup ||
          "default";
        const groupOptions: VaultGroupItem[] = syncedGroups.some((g) => g.name === effectiveGroup)
          ? syncedGroups
          : [{ name: effectiveGroup, ratio: null, desc: "" }, ...syncedGroups];
        const balanceLabel =
          (acctSync?.balanceText || "").trim() ||
          (typeof acctSync?.balance === "number" && Number.isFinite(acctSync.balance)
            ? `$${acctSync.balance.toFixed(2)}`
            : "") ||
          (vaultEntry?.balanceNote || "").trim();

        return (
          <div
            aria-label="站内直建 Key 快捷条"
            className="rp-no-scrollbar flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-emerald-200/80 bg-emerald-50/45 px-2.5 text-[11.5px] dark:border-emerald-900/60 dark:bg-emerald-950/25"
          >
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span>已登录</span>
              </span>
              {balanceLabel && (
                <span className="shrink-0 font-mono text-[11px] font-semibold text-slate-700 tnum dark:text-slate-200">
                  {balanceLabel}
                </span>
              )}
              <select
                aria-label="选择建 Key 分组"
                value={effectiveGroup}
                onChange={(e) => onSelectGroup?.(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                className="h-6 max-w-[152px] min-w-[82px] truncate rounded-md border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-700 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {groupOptions.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name}
                    {g.ratio != null ? ` (${g.ratio}x)` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={creatingToken}
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickCreateToken?.(effectiveGroup);
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2.5 text-[11px] font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {creatingToken && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>{creatingToken ? "直建中…" : "⚡ 一键直建 Key 并配端"}</span>
              </button>
              <button
                type="button"
                disabled={syncingAccount}
                onClick={(e) => {
                  e.stopPropagation();
                  onSyncAccount?.();
                }}
                title="同步最新余额、分组与 Key"
                aria-label="同步最新余额与 Key"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`h-3 w-3 ${syncingAccount ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Viewport Body */}
      <div
        className="relative flex-1 min-h-0 overflow-hidden bg-white dark:bg-slate-950"
        style={{ clipPath: "inset(0)" }}
      >
        {tab.paused ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <Pause className="h-7 w-7 text-slate-300" />
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300">已暂停画面渲染，零 CPU 占用</p>
            <p className="text-[11px] text-slate-400">右侧站点管理、账号与 Key 仍可正常使用</p>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => appStore.togglePauseTab(tab.domain)}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-blue-600"
              >
                恢复加载
              </button>
              <button
                type="button"
                onClick={() => openStandalone()}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
              >
                独立窗口打开
              </button>
            </div>
          </div>
        ) : hasRevealErr ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-950/60">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="max-w-sm space-y-1">
              <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                暂未能解锁 {tab.name} 真实地址
              </h4>
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {tab.revealError || "请求过于频繁或签名已过期，请稍后重试（登录后享有更高解锁额度）"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => appStore.openMiniBrowser(tab.siteToken || tab.domain, tab.name, tab.siteToken)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 重新解锁站点地址
            </button>
          </div>
        ) : isUnresolved ? (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">正在安全解锁站点地址...</p>
            <p className="text-[11px] text-slate-400">{tab.name} · 验证防搬运签名后立即直连</p>
          </div>
        ) : blocked ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-950/60">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="max-w-md space-y-1.5">
              <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                {tab.name} 需在新窗口或装伴侣站内打开
              </h4>
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                该中转站禁止站内嵌框，推荐安装 20KB 伴侣插件实现全站站内 4 窗同屏与一键本地填表，或在新窗口打开官网注册
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenExtModal}
              className="inline-flex w-full max-w-sm items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-sm transition-all hover:from-blue-700 hover:to-indigo-700"
            >
              ⚡ 装 4 窗伴侣插件（20KB · 永久站内直开全部站点，不跳出）
            </button>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => openStandalone("/register")}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
              >
                <UserPlus className="h-3.5 w-3.5" /> 打开官网注册↗
              </button>
              {resolvedEmail && (
                <button
                  type="button"
                  onClick={() => void copyField("email", resolvedEmail)}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {copiedField === "email" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedField === "email" ? "已复制邮箱" : "复制邮箱"}
                </button>
              )}
              {resolvedPwd && (
                <button
                  type="button"
                  onClick={() => void copyField("pwd", resolvedPwd)}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                >
                  {copiedField === "pwd" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <KeyRound className="h-3.5 w-3.5" />}
                  {copiedField === "pwd" ? "已复制密码" : "复制密码"}
                </button>
              )}
              <button
                type="button"
                onClick={() => openStandalone("/token")}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                <KeyRound className="h-3.5 w-3.5" /> 拿 Key↗
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-slate-400">
              <button type="button" onClick={() => openStandalone()} className="hover:text-blue-600">
                打开首页↗
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() => {
                  onFocus();
                  onCapture();
                }}
                className="hover:text-amber-600"
              >
                脱敏截图
              </button>
              <span>·</span>
              <button type="button" onClick={() => setForceIframe(true)} className="underline hover:text-slate-600">
                仍强制尝试站内嵌套
              </button>
            </div>
          </div>
        ) : (
          <>
            {loadMs == null && (
              <div className="pointer-events-none absolute inset-x-3 top-2.5 z-10 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 text-[11.5px] text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-200">
                <span className="inline-flex items-center gap-2">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
                  {slowHint
                    ? `${tab.name} 响应偏慢，可点右侧「${hasManagedWindow ? "伴侣真窗打开" : "真窗原生打开"}」或稍候加载`
                    : companionConnected
                      ? `⚡ 4 窗伴侣已解锁嵌框，正在直连 ${tab.domain}…`
                      : `正在直连 ${tab.domain}…${probing ? "（同步检测防嵌套）" : ""}`}
                </span>
                <button
                  type="button"
                  onClick={() => openStandalone()}
                  className="pointer-events-auto shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
                >
                  {hasManagedWindow ? "伴侣真窗打开" : "真窗原生打开"}
                </button>
              </div>
            )}
            <iframe
              key={frameKey}
              src={iframeSrc}
              title={tab.name}
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={handleLoad}
              className="absolute left-0 top-0 border-0 bg-white"
              style={
                scale < 0.999
                  ? {
                      width: `${(100 / scale).toFixed(4)}%`,
                      height: `${(100 / scale).toFixed(4)}%`,
                      transform: `scale(${scale})`,
                      transformOrigin: "0 0",
                    }
                  : { width: "100%", height: "100%" }
              }
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-storage-access-by-user-activation allow-downloads allow-presentation"
            />
          </>
        )}
      </div>

      {/* Compact non-intrusive bottom helper bar so user is never stranded on Chrome's sad-face error */}
      {!tab.paused && !hasRevealErr && !isUnresolved && !blocked && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/95 px-2.5 py-1 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/95 dark:text-slate-300">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openStandalone("");
            }}
            title="遇「拒绝连接」/ Cloudflare Turnstile 人机盾 / 登录 Cookie 失效时，点击用伴侣真窗原生打开（支持自动填表与回填 Key）"
            className="flex min-w-0 flex-1 items-center gap-1 text-left transition-colors hover:text-blue-700 dark:hover:text-blue-300"
          >
            <span className="truncate text-slate-500 dark:text-slate-400">
              遇黑屏 / 提示「登录已过期」/ 拒绝连接？ →
            </span>
            <span className="shrink-0 font-bold text-blue-600 underline decoration-blue-400/70 underline-offset-2 hover:text-blue-700 dark:text-blue-400">
              点此「伴侣真窗」原生登录
              <span className={compact ? "hidden xl:inline" : "hidden sm:inline"}>（Cookie 不掉线 · 支持自动填表与回填 Key）</span>
            </span>
          </button>
          {isLegacyCompanion && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenExtModal();
              }}
              className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-200 dark:bg-amber-950/70 dark:text-amber-200"
            >
              升级 v1.2.0
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Multi-Site Lag-Free Observation Workspace + Smart Sidebar Advisor + Wallet-Redacted Capture & Intel Collector
 */
export function MiniBrowserModal() {
  const {
    workspaceTabs,
    workspaceActive,
    workspaceOpen,
    workspaceLayout,
    monitorLog,
    vault,
    unifiedProfile,
    localCaptures,
    companionExtVersion,
    extInstallModalOpen,
    authUser,
    authToken,
    authUnlocked,
  } = useAppStore();
  const qc = useQueryClient();

  const [sideTab, setSideTabState] = useState<"manage" | "keys">("manage");
  const setSideTab = (next: "manage" | "keys" | "advisor" | "intel" | "vault") => {
    setSideTabState(next === "keys" || next === "vault" ? "keys" : "manage");
  };
  const [captureOpen, setCaptureOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const adminSecret = useMemo(() => {
    try {
      const manual = (sessionStorage.getItem("rp_admin_secret") || "").trim();
      if (manual) return manual;
    } catch {
      // ignore storage errors
    }
    return authUser?.isAdmin && authToken ? authToken.trim() : "";
  }, [authUser?.isAdmin, authToken]);
  const isAdmin = Boolean(adminSecret);
  const isCloudVaultUnlocked = Boolean((authToken && authUnlocked) || isAdminE2eeUnlocked());
  const isCloudVaultUnlockedRef = useRef(isCloudVaultUnlocked);
  isCloudVaultUnlockedRef.current = isCloudVaultUnlocked;

  // Resolution / viewport zoom (null = smart auto: 75% in multi-pane, 100% in single/solo), fullscreen, collapsible resizable sidebar, draggable grid splitters & solo maximize
  const [viewportScale, setViewportScale] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem("rc_v2_ws_scale");
      if (!raw) return null;
      const saved = Number(raw);
      if (Number.isFinite(saved) && saved >= 0.45 && saved <= 1) return saved;
    } catch {
      // ignore storage errors
    }
    return null;
  });
  const [scaleMenuOpen, setScaleMenuOpen] = useState(false);
  const scaleMenuRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 1024,
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("rc_v2_ws_sidebar_w"));
      if (Number.isFinite(saved) && saved >= 260 && saved <= 560) return saved;
    } catch {
      // ignore storage errors
    }
    return 340;
  });
  const [colSplitPct, setColSplitPct] = useState(50);
  const [rowSplitPct, setRowSplitPct] = useState(50);
  const [soloDomain, setSoloDomain] = useState<string | null>(null);
  const [dragging, setDragging] = useState<"sidebar" | "col" | "row" | null>(null);
  const modalBoxRef = useRef<HTMLDivElement | null>(null);
  const gridBoxRef = useRef<HTMLDivElement | null>(null);

  const updateViewportScale = (next: number) => {
    const clamped = Math.round(Math.max(0.45, Math.min(1, next)) * 100) / 100;
    setViewportScale(clamped);
    try {
      localStorage.setItem("rc_v2_ws_scale", String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      if (dragging === "sidebar" && modalBoxRef.current) {
        const rect = modalBoxRef.current.getBoundingClientRect();
        const nextW = Math.round(Math.max(260, Math.min(560, rect.right - e.clientX)));
        setSidebarWidth(nextW);
        try {
          localStorage.setItem("rc_v2_ws_sidebar_w", String(nextW));
        } catch {
          // ignore
        }
      } else if (dragging === "col" && gridBoxRef.current) {
        const rect = gridBoxRef.current.getBoundingClientRect();
        if (rect.width > 100) {
          const pct = ((e.clientX - rect.left) / rect.width) * 100;
          setColSplitPct(Math.round(Math.max(22, Math.min(78, pct)) * 10) / 10);
        }
      } else if (dragging === "row" && gridBoxRef.current) {
        const rect = gridBoxRef.current.getBoundingClientRect();
        if (rect.height > 100) {
          const pct = ((e.clientY - rect.top) / rect.height) * 100;
          setRowSplitPct(Math.round(Math.max(22, Math.min(78, pct)) * 10) / 10);
        }
      }
    };
    const onUp = () => setDragging(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  useEffect(() => {
    if (soloDomain && !workspaceTabs.some((t) => t.domain === soloDomain)) {
      setSoloDomain(null);
    }
  }, [soloDomain, workspaceTabs]);

  useEffect(() => {
    if (!moreMenuOpen && !scaleMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
      if (scaleMenuRef.current && !scaleMenuRef.current.contains(e.target as Node)) {
        setScaleMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreMenuOpen(false);
        setScaleMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenuOpen, scaleMenuOpen]);

  // Add-site quick input inside top bar
  const [addDomainOpen, setAddDomainOpen] = useState(false);
  const [addDomainVal, setAddDomainVal] = useState("");

  // Multi-station Key manager & batch parallel tester state
  type SiteKeyDraft = KeyContext & {
    accountEmail: string;
    accountSecret: string;
    loginMethod: SiteLoginMethod;
    apiKey: string;
    showHandoff?: boolean; // undefined until the user fills a Key; false once dismissed or cleared
    note: string;
  };
  const [keyDrafts, setKeyDrafts] = useState<Record<string, SiteKeyDraft>>({});
  const keyDraftsRef = useRef(keyDrafts);
  keyDraftsRef.current = keyDrafts;
  const [revealedDomains, setRevealedDomains] = useState<Record<string, boolean>>({});
  const [pwdVisibleDomains, setPwdVisibleDomains] = useState<Record<string, boolean>>({});
  const [testingDomains, setTestingDomains] = useState<Record<string, boolean>>({});
  const [syncingDomains, setSyncingDomains] = useState<Record<string, boolean>>({});
  const [creatingTokenDomains, setCreatingTokenDomains] = useState<Record<string, boolean>>({});
  const [savingCloudDomains, setSavingCloudDomains] = useState<Record<string, boolean>>({});
  const [createTokenNameByDomain, setCreateTokenNameByDomain] = useState<Record<string, string>>({});
  const [syncNoteByDomain, setSyncNoteByDomain] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [acctSyncByDomain, setAcctSyncByDomain] = useState<Record<string, AcctSyncState>>({});
  const acctSyncByDomainRef = useRef(acctSyncByDomain);
  acctSyncByDomainRef.current = acctSyncByDomain;
  const lastAutoProbeRef = useRef<Record<string, number>>({});
  const [paneNavRequests, setPaneNavRequests] = useState<Record<string, { path: string; nonce: number }>>({});
  const cloudHydratedRef = useRef<Set<string>>(new Set());
  const [batchTesting, setBatchTesting] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [editKeyForm, setEditKeyForm] = useState<{
    label: string;
    groupName: string;
    model: string;
    protocol: "openai" | "anthropic";
  }>({
    label: "",
    groupName: "",
    model: "gpt-6.3-astra",
    protocol: "openai",
  });
  const [logsOpen, setLogsOpen] = useState(false);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [customProjectMode, setCustomProjectMode] = useState(false);

  const navigatePaneInSite = (domain: string, path: string) => {
    appStore.focusWorkspaceTab(domain);
    setPaneNavRequests((prev) => ({
      ...prev,
      [domain]: { path, nonce: Date.now() + Math.random() },
    }));
  };

  // Per-domain Supplier & Procurement Management form state (with auto-fill tracking & dirty protection)
  type ManageFormDraft = {
    status: StationManageStatus | "";
    paidCny: string;
    receivedUsd: string;
    manualRateCny: string;
    minTopupCny: string;
    payMethods: string[];
    contact: string;
    note: string;
    projectId: string;
    syncToProcurement: boolean;
    attachedShot: string | null;
    attachedCat: CaptureCategory;
    dirty: Record<string, boolean>;
    autoFilledFrom: string[];
  };
  const emptyManageDraft = (): ManageFormDraft => ({
    status: "",
    paidCny: "",
    receivedUsd: "",
    manualRateCny: "",
    minTopupCny: "",
    payMethods: [],
    contact: "",
    note: "",
    projectId: "",
    syncToProcurement: true,
    attachedShot: null,
    attachedCat: "pricing",
    dirty: {},
    autoFilledFrom: [],
  });
  const [manageDraftsByDomain, setManageDraftsByDomain] = useState<Record<string, ManageFormDraft>>({});
  const manageDraftsRef = useRef(manageDraftsByDomain);
  manageDraftsRef.current = manageDraftsByDomain;
  const patchManageDraft = (
    dom: string,
    patch: Partial<ManageFormDraft> | ((cur: ManageFormDraft) => Partial<ManageFormDraft>),
    markDirtyFields?: string[],
  ) => {
    if (!dom) return;
    setManageDraftsByDomain((prev) => {
      const cur = prev[dom] ?? emptyManageDraft();
      const delta = typeof patch === "function" ? patch(cur) : patch;
      const nextDirty = markDirtyFields?.length
        ? { ...cur.dirty, ...Object.fromEntries(markDirtyFields.map((f) => [f, true])) }
        : delta.dirty ?? cur.dirty;
      return { ...prev, [dom]: { ...cur, ...delta, dirty: nextDirty } };
    });
  };
  const [manageSaving, setManageSaving] = useState(false);
  const [manageFeedbackByDomain, setManageFeedbackByDomain] = useState<
    Record<string, { ok: boolean; text: string } | null>
  >({});
  const [shareFeedbackByDomain, setShareFeedbackByDomain] = useState<
    Record<string, { ok: boolean; text: string } | null>
  >({});
  const [inspectBusy, setInspectBusy] = useState(false);
  const inspectTimerRef = useRef<number | null>(null);
  const freeProbeTimerRef = useRef<number | null>(null);

  const activeTab = useMemo(
    () => workspaceTabs.find((t) => t.domain === workspaceActive) ?? workspaceTabs[0] ?? null,
    [workspaceTabs, workspaceActive],
  );
  const activeDomain = activeTab?.domain ?? "";
  const activeManageDraft = (activeDomain && manageDraftsByDomain[activeDomain]) || emptyManageDraft();
  const activeDomainRef = useRef(activeDomain);
  activeDomainRef.current = activeDomain;
  const authTokenRef = useRef(authToken);
  useLayoutEffect(() => {
    if (authTokenRef.current !== authToken) {
      setKeyDrafts({});
      setRevealedDomains({});
      setPwdVisibleDomains({});
      setAcctSyncByDomain({});
      lastAutoProbeRef.current = {};
      cloudHydratedRef.current.clear();
      authTokenRef.current = authToken;
    }
  }, [authToken]);
  const qcRef = useRef(qc);
  qcRef.current = qc;
  const canQueryActiveSite = Boolean(
    activeDomain &&
      workspaceOpen &&
      !activeTab?.revealing &&
      !activeDomain.startsWith("rp_") &&
      !isMaskedDomain(activeDomain),
  );

  // Global Chrome Companion extension handshake + key capture listener (active even when workspace is closed)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "RELAYPRICE_COMPANION_READY") {
        const ver = typeof msg.version === "string" && msg.version.trim() ? msg.version.trim() : "1.0.0";
        appStore.setCompanionExtVersion(ver);
      } else if (msg.type === "RELAYPRICE_KEY_CAPTURED") {
        const rawDom = typeof msg.domain === "string" ? msg.domain.trim() : "";
        const rawSourceDom = typeof msg.sourceDomain === "string" ? msg.sourceDomain.trim().toLowerCase() : "";
        const apiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
        if ((!rawDom && !rawSourceDom) || !apiKey) return;

        let host = rawDom.toLowerCase();
        try {
          if (host.includes("://")) host = new URL(host).hostname.toLowerCase();
          else host = host.replace(/\/.*$/, "").replace(/:\d+$/, "");
        } catch {
          // fallback to rawDom
        }

        const hostBrand = host ? getBrandRootLabel(host) : "";
        const snap = appStore.getSnapshot();
        const matchedTab =
          (rawSourceDom ? snap.workspaceTabs.find((t) => t.domain.toLowerCase() === rawSourceDom) : undefined) ||
          snap.workspaceTabs.find((t) => t.domain.toLowerCase() === host) ||
          snap.workspaceTabs.find(
            (t) => host.endsWith(`.${t.domain.toLowerCase()}`) || t.domain.toLowerCase().endsWith(`.${host}`),
          ) ||
          (hostBrand.length >= 3
            ? snap.workspaceTabs.find((t) => getBrandRootLabel(t.domain) === hostBrand)
            : undefined);
        const targetDom = matchedTab?.domain || rawSourceDom || host;
        const targetName = matchedTab?.name || rawSourceDom || host;
        const saved = snap.vault.find((v) => v.domain === targetDom);
        const capturedLabel =
          (typeof msg.name === "string" && msg.name.trim()) ||
          (typeof msg.label === "string" && msg.label.trim()) ||
          "";
        const capturedGroup = typeof msg.group === "string" ? msg.group.trim() : "";
        const context = resolveKeyContext(
          matchedTab?.quoteContext,
          keyDraftsRef.current[targetDom],
          saved,
          apiKey,
          capturedLabel || capturedGroup,
        );
        const finalGroup = capturedGroup || context.groupName;
        const finalContext: KeyContext = { ...context, groupName: finalGroup };

        setKeyDrafts((prev) => ({
          ...prev,
          [targetDom]: {
            accountEmail: prev[targetDom]?.accountEmail ?? saved?.accountEmail ?? "",
            accountSecret: prev[targetDom]?.accountSecret ?? saved?.accountSecret ?? "",
            loginMethod: prev[targetDom]?.loginMethod ?? saved?.loginMethod ?? "email",
            apiKey,
            showHandoff: prev[targetDom]?.apiKey.trim() !== apiKey || prev[targetDom]?.showHandoff !== false,
            ...finalContext,
            note: prev[targetDom]?.note ?? saved?.note ?? "",
          },
        }));
        setSidebarOpen(true);

        const canSaveLocal = Boolean(
          targetDom && !matchedTab?.revealing && !targetDom.startsWith("rp_") && !isMaskedDomain(targetDom),
        );
        if (canSaveLocal) {
          saveWorkspaceKey(targetDom, targetName, {
            label: capturedLabel || (finalGroup ? `${finalGroup} Key` : "新捕获 Key"),
            apiKey,
            ...finalContext,
          });
          // Trigger a silent account sync so real token name, group & live balance auto-fill immediately!
          if (isCompanionAtLeast150(snap.companionExtVersion)) {
            window.postMessage(
              {
                type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
                requestId: `auto-probe-cap-${targetDom}-${Date.now()}`,
                targetOrigin: `https://${targetDom}`,
                domain: targetDom,
                revealMasked: true,
              },
              window.location.origin,
            );
          }
          if (isCloudVaultUnlockedRef.current && isCompanionAtLeast160(snap.companionExtVersion)) {
            window.postMessage(
              {
                type: "RELAYPRICE_EXPORT_COOKIES_REQUEST",
                domain: targetDom,
              },
              window.location.origin,
            );
          }
        }

        const notice = `已捕获并保存 ${targetName} 的 Key（${apiKey.slice(0, 8)}…），可在右侧测通、编辑分组或一键配客户端`;
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 6000);
      } else if (msg.type === "RELAYPRICE_AUTOFILL_RESULT") {
        const rawOrigin = typeof msg.targetOrigin === "string" ? msg.targetOrigin : "";
        const reqDomain = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        let host = reqDomain || rawOrigin;
        try {
          if (rawOrigin) host = new URL(rawOrigin).hostname.toLowerCase();
        } catch {
          // ignore
        }
        const ok = Boolean(msg.ok);
        const filledCount = typeof msg.filledCount === "number" ? msg.filledCount : 0;
        const fields = Array.isArray(msg.fields) ? msg.fields.filter((f): f is string => typeof f === "string") : [];
        const snapNow = appStore.getSnapshot();
        const tabs = snapNow.workspaceTabs;
        const hostBrand = host ? getBrandRootLabel(host) : "";
        const matchedTab =
          (reqDomain ? tabs.find((t) => t.domain.toLowerCase() === reqDomain) : undefined) ||
          tabs.find((t) => t.domain.toLowerCase() === host) ||
          (hostBrand.length >= 3 ? tabs.find((t) => getBrandRootLabel(t.domain) === hostBrand) : undefined);
        const label = matchedTab?.name || reqDomain || host || "目标站点";
        const targetDom = matchedTab?.domain || reqDomain || host;
        if (ok && filledCount > 0 && targetDom && !targetDom.startsWith("rp_") && !isMaskedDomain(targetDom)) {
          const prevV = snapNow.vault.find((v) => v.domain === targetDom);
          const prof = snapNow.unifiedProfile;
          const derivedPwd = resolveManagedSitePassword(prof, targetDom);
          const effectiveEmail = prevV?.accountEmail || prof.email.trim() || prof.username.trim();
          const effectiveUser = prevV?.accountUsername || prof.username.trim();
          const effectiveSecret = prevV?.accountSecret || derivedPwd;
          if (effectiveEmail || effectiveUser || effectiveSecret) {
            appStore.upsertVault({
              ...(prevV ?? {
                domain: targetDom,
                name: label,
                baseUrl: `https://${targetDom}`,
                apiKey: "",
                note: "",
                status: "registered",
              }),
              accountEmail: effectiveEmail || prevV?.accountEmail,
              accountUsername: effectiveUser || prevV?.accountUsername,
              accountSecret: effectiveSecret || prevV?.accountSecret,
              loginMethod: prevV?.loginMethod || "email",
              status: prevV?.status === "using" ? "using" : "registered",
            });
            const ctxResolved = resolveKeyContext(matchedTab?.quoteContext, keyDraftsRef.current[targetDom], prevV);
            setKeyDrafts((prev) => ({
              ...prev,
              [targetDom]: {
                accountEmail: prev[targetDom]?.accountEmail || effectiveEmail || "",
                accountSecret: prev[targetDom]?.accountSecret || effectiveSecret || "",
                loginMethod: prev[targetDom]?.loginMethod || prevV?.loginMethod || "email",
                apiKey: prev[targetDom]?.apiKey || prevV?.apiKey || "",
                showHandoff: prev[targetDom]?.showHandoff,
                groupName: prev[targetDom]?.groupName || ctxResolved.groupName,
                model: prev[targetDom]?.model || ctxResolved.model,
                protocol: prev[targetDom]?.protocol || ctxResolved.protocol,
                note: prev[targetDom]?.note || prevV?.note || "",
              },
            }));
          }
        }
        const reason = typeof msg.reason === "string" ? msg.reason : "";
        const notice = ok
          ? `已为 ${label} 填入 ${filledCount} 项（${fields.join(" / ") || "账号/密码"}），请完成验证码并提交`
          : reason === "extension_invalidated" || reason === "extension_disconnected"
            ? "伴侣插件刚更新，请按 F5 刷新当前网页后再试「一键填表」"
            : reason === "no_matching_frame"
              ? `未定位到 ${label} 站内页面（可能仍在加载中），请稍候再试或点「真窗登录」`
              : `未在 ${label} 当前页面检测到登录/注册输入框，请先切到登录或注册页`;
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5500);
      } else if (msg.type === "RELAYPRICE_SYNC_ACCOUNT_RESULT") {
        const reqDomain = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        const targetDom = reqDomain || activeDomainRef.current;
        if (!targetDom) return;
        const isAutoProbe = typeof msg.requestId === "string" && msg.requestId.startsWith("auto-probe-");
        setSyncingDomains((prev) => ({ ...prev, [targetDom]: false }));
        const ok = Boolean(msg.ok);
        const loggedIn = Boolean(msg.loggedIn);
        if (!ok || !loggedIn) {
          setAcctSyncByDomain((prev) => ({
            ...prev,
            [targetDom]: { loggedIn: false, groups: [], syncedAt: Date.now() },
          }));
          if (!isAutoProbe) {
            const reason = typeof msg.reason === "string" ? msg.reason : "";
            const errText =
              reason === "no_matching_frame"
                ? "请先在左侧打开该站点后再同步"
                : "未检测到登录状态：请先在左侧登录；如遇第三方登录或人机验证，可点「真窗登录」后再同步";
            setSyncNoteByDomain((prev) => ({ ...prev, [targetDom]: { ok: false, text: errText } }));
          }
          return;
        }

        const snapNow = appStore.getSnapshot();
        const tabObj = snapNow.workspaceTabs.find((t) => t.domain.toLowerCase() === targetDom);
        const prevV = snapNow.vault.find((v) => v.domain === targetDom);
        const siteName = tabObj?.name || prevV?.name || targetDom;
        const username = typeof msg.username === "string" ? msg.username.trim() : "";
        const email = typeof msg.email === "string" ? msg.email.trim() : "";
        const rawBalanceNum = typeof msg.balance === "number" && Number.isFinite(msg.balance) ? msg.balance : null;
        const balanceText =
          (typeof msg.balanceText === "string" ? msg.balanceText.trim() : "") ||
          (rawBalanceNum !== null ? `$${rawBalanceNum.toFixed(2)}` : "");
        const engine = typeof msg.engine === "string" ? msg.engine.trim() : "";
        const defaultGroup = typeof msg.defaultGroup === "string" ? msg.defaultGroup.trim() : "default";
        const rawGroups = Array.isArray(msg.groups) ? (msg.groups as Array<Record<string, unknown>>) : [];
        const groups: VaultGroupItem[] = rawGroups
          .map((g) => ({
            name: typeof g.name === "string" ? g.name.trim() : "",
            ratio: typeof g.ratio === "number" && Number.isFinite(g.ratio) ? g.ratio : null,
            desc: typeof g.desc === "string" ? g.desc.trim() : "",
          }))
          .filter((g) => g.name.length > 0);
        const rawTokens = Array.isArray(msg.tokens) ? (msg.tokens as Array<Record<string, unknown>>) : [];

        setAcctSyncByDomain((prev) => ({
          ...prev,
          [targetDom]: {
            loggedIn: true,
            balanceText,
            balance: rawBalanceNum,
            engine,
            defaultGroup,
            groups,
            syncedAt: Date.now(),
          },
        }));

        appStore.upsertVault({
          ...(prevV ?? {
            domain: targetDom,
            name: siteName,
            baseUrl: `https://${targetDom}`,
            apiKey: "",
            note: "",
            status: "registered",
          }),
          accountUsername: username || prevV?.accountUsername,
          accountEmail: email || username || prevV?.accountEmail,
          balanceNote: balanceText || prevV?.balanceNote,
          usableGroups: groups.length > 0 ? groups : prevV?.usableGroups,
          status: prevV?.status === "using" ? "using" : "registered",
        });

        let importedCount = 0;
        let maskedCount = 0;
        let firstImportedKey = "";
        let firstImportedGroup = "";
        let firstImportedLabel = "";
        const maskedTokenMeta: Array<{ name: string; group: string }> = [];

        for (const tok of rawTokens) {
          const fullKey = typeof tok.key === "string" ? tok.key.trim() : "";
          const tName = typeof tok.name === "string" && tok.name.trim() ? tok.name.trim() : "同步令牌";
          const tGroup = typeof tok.group === "string" && tok.group.trim() ? tok.group.trim() : defaultGroup;
          const inferredCtx = resolveKeyContext(
            tabObj?.quoteContext,
            keyDraftsRef.current[targetDom],
            prevV,
            fullKey || undefined,
            `${tName} ${tGroup}`,
          );
          if (fullKey) {
            saveWorkspaceKey(targetDom, siteName, {
              label: tName,
              apiKey: fullKey,
              groupName: tGroup,
              model: inferredCtx.model,
              protocol: inferredCtx.protocol,
            });
            importedCount += 1;
            if (!firstImportedKey) {
              firstImportedKey = fullKey;
              firstImportedGroup = tGroup;
              firstImportedLabel = tName;
            }
          } else {
            maskedCount += 1;
            maskedTokenMeta.push({ name: tName, group: tGroup });
          }
        }

        // If the site masked tokens on list API, upgrade a recently captured generic key when unambiguously matched
        if (maskedTokenMeta.length === 1) {
          const onlyTok = maskedTokenMeta[0]!;
          const latestVault = appStore.getSnapshot().vault.find((v) => v.domain === targetDom);
          const genericKey = latestVault?.keys?.find((k) => isGenericKeyLabel(k.label) || !k.groupName);
          if (genericKey && (latestVault?.keys?.length ?? 0) <= 2) {
            const inferredCtx = resolveKeyContext(
              tabObj?.quoteContext,
              keyDraftsRef.current[targetDom],
              latestVault,
              genericKey.apiKey,
              `${onlyTok.name} ${onlyTok.group}`,
            );
            appStore.updateKeyInSite(targetDom, genericKey.id, {
              label: onlyTok.name,
              groupName: onlyTok.group,
              model: inferredCtx.model,
              protocol: inferredCtx.protocol,
            });
            if (!firstImportedGroup) firstImportedGroup = onlyTok.group;
            if (!firstImportedLabel) firstImportedLabel = onlyTok.name;
          }
        }

        // Auto-fill live balance into 站点管理 form (`实到账额度 ($)`) whenever positive and user hasn't manually overridden
        const liveBalStr = parsePositiveNumberString(rawBalanceNum ?? balanceText);
        if (liveBalStr) {
          patchManageDraft(targetDom, (cur) => {
            const curNum = parseOptionalPositiveNum(cur.receivedUsd);
            const nextNum = parseOptionalPositiveNum(liveBalStr);
            const shouldUpdateBal = !cur.dirty.receivedUsd || (nextNum != null && (curNum == null || nextNum > curNum));
            if (!shouldUpdateBal) return {};
            const nextSources = cur.autoFilledFrom.includes("站内余额")
              ? cur.autoFilledFrom
              : [...cur.autoFilledFrom, "站内余额"];
            return { receivedUsd: liveBalStr, autoFilledFrom: nextSources };
          });
        }

        const recGroup = tabObj?.quoteContext?.groupName?.trim() || "";
        const matchedRecGroup = recGroup
          ? groups.find((g) => g.name.toLowerCase() === recGroup.toLowerCase())?.name || ""
          : "";

        setKeyDrafts((prev) => {
          const prevGrp = prev[targetDom]?.groupName?.trim() || "";
          const prevGrpValid = prevGrp && groups.some((g) => g.name === prevGrp);
          const resolvedGroup =
            firstImportedGroup ||
            matchedRecGroup ||
            (prevGrpValid ? prevGrp : "") ||
            groups[0]?.name ||
            prevGrp ||
            defaultGroup;
          const resolvedCtx = resolveKeyContext(
            tabObj?.quoteContext,
            prev[targetDom],
            prevV,
            firstImportedKey || prev[targetDom]?.apiKey,
            `${firstImportedLabel} ${resolvedGroup}`,
          );
          return {
            ...prev,
            [targetDom]: {
              accountEmail: email || username || prev[targetDom]?.accountEmail || prevV?.accountEmail || "",
              accountSecret: prev[targetDom]?.accountSecret ?? prevV?.accountSecret ?? "",
              loginMethod: prev[targetDom]?.loginMethod ?? prevV?.loginMethod ?? "email",
              apiKey: firstImportedKey || prev[targetDom]?.apiKey || prevV?.apiKey || "",
              showHandoff:
                firstImportedKey && firstImportedKey !== prev[targetDom]?.apiKey ? true : prev[targetDom]?.showHandoff,
              groupName: resolvedGroup,
              model: resolvedCtx.model,
              protocol: resolvedCtx.protocol,
              note: prev[targetDom]?.note ?? prevV?.note ?? "",
            },
          };
        });

        if (!isAutoProbe) {
          const parts = [
            balanceText ? `余额 ${balanceText}` : "",
            groups.length > 0 ? `${groups.length} 个分组` : "",
            importedCount > 0 ? `同步 ${importedCount} 把 Key` : "",
            maskedCount > 0 ? `${maskedCount} 把需在左侧点复制回填` : "",
          ].filter(Boolean);
          setSyncNoteByDomain((prev) => ({
            ...prev,
            [targetDom]: { ok: true, text: `已同步：${parts.join(" · ") || "登录态正常"}` },
          }));
        }
      } else if (msg.type === "RELAYPRICE_CREATE_TOKEN_RESULT") {
        const reqDomain = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        const targetDom = reqDomain || activeDomainRef.current;
        if (!targetDom) return;
        setCreatingTokenDomains((prev) => ({ ...prev, [targetDom]: false }));
        const ok = Boolean(msg.ok);
        if (!ok) {
          const reason = typeof msg.reason === "string" ? msg.reason : "";
          const errDetail = typeof msg.error === "string" ? msg.error : "";
          const text =
            reason === "not_logged_in"
              ? "请先在左侧完成登录，再新建 Key"
              : `该站不支持快捷建 Key（${errDetail || "接口差异"}），已为你切到左侧令牌页手动新建`;
          setSyncNoteByDomain((prev) => ({ ...prev, [targetDom]: { ok: false, text } }));
          if (reason !== "not_logged_in") {
            navigatePaneInSite(targetDom, "/token");
          }
          return;
        }
        const tok = (msg.token && typeof msg.token === "object" ? msg.token : {}) as Record<string, unknown>;
        const fullKey = typeof tok.key === "string" ? tok.key.trim() : "";
        const tName = typeof tok.name === "string" && tok.name.trim() ? tok.name.trim() : "新建 Key";
        const tGroup = typeof tok.group === "string" && tok.group.trim() ? tok.group.trim() : "default";
        const snapNow = appStore.getSnapshot();
        const tabObj = snapNow.workspaceTabs.find((t) => t.domain.toLowerCase() === targetDom);
        const prevV = snapNow.vault.find((v) => v.domain === targetDom);
        const siteName = tabObj?.name || prevV?.name || targetDom;
        const resolvedCtx = resolveKeyContext(
          tabObj?.quoteContext,
          keyDraftsRef.current[targetDom],
          prevV,
          fullKey || undefined,
          `${tName} ${tGroup}`,
        );

        setAcctSyncByDomain((prev) => {
          const cur = prev[targetDom];
          return {
            ...prev,
            [targetDom]: {
              loggedIn: true,
              balanceText: cur?.balanceText,
              balance: cur?.balance,
              engine: (typeof msg.engine === "string" && msg.engine.trim()) || cur?.engine,
              defaultGroup: cur?.defaultGroup || tGroup,
              groups: cur?.groups ?? prevV?.usableGroups ?? [],
              syncedAt: Date.now(),
            },
          };
        });

        if (fullKey) {
          saveWorkspaceKey(targetDom, siteName, {
            label: tName,
            apiKey: fullKey,
            groupName: tGroup,
            model: resolvedCtx.model,
            protocol: resolvedCtx.protocol,
          });
          setKeyDrafts((prev) => ({
            ...prev,
            [targetDom]: {
              accountEmail: prev[targetDom]?.accountEmail ?? prevV?.accountEmail ?? "",
              accountSecret: prev[targetDom]?.accountSecret ?? prevV?.accountSecret ?? "",
              loginMethod: prev[targetDom]?.loginMethod ?? prevV?.loginMethod ?? "email",
              apiKey: fullKey,
              groupName: tGroup,
              model: resolvedCtx.model,
              showHandoff: true,
              protocol: resolvedCtx.protocol,
              note: prev[targetDom]?.note ?? prevV?.note ?? "",
            },
          }));
          setSidebarOpen(true);
          setCreateTokenNameByDomain((prev) => ({ ...prev, [targetDom]: "" }));
          const autoSyncCookies = Boolean(
            isCloudVaultUnlockedRef.current &&
              isCompanionAtLeast160(appStore.getSnapshot().companionExtVersion) &&
              !targetDom.startsWith("rp_") &&
              !isMaskedDomain(targetDom),
          );
          if (autoSyncCookies) {
            window.postMessage(
              {
                type: "RELAYPRICE_EXPORT_COOKIES_REQUEST",
                domain: targetDom,
              },
              window.location.origin,
            );
          }
          setSyncNoteByDomain((prev) => ({
            ...prev,
            [targetDom]: {
              ok: true,
              text: `已按分组「${tGroup}」新建并保存：${tName}（${fullKey.slice(0, 8)}…）`,
            },
          }));
        } else {
          navigatePaneInSite(targetDom, "/token");
          setSyncNoteByDomain((prev) => ({
            ...prev,
            [targetDom]: { ok: true, text: `已建好「${tName}」（分组 ${tGroup}），请在左侧令牌页点复制即可自动回填` },
          }));
        }
      } else if (msg.type === "RELAYPRICE_INJECT_COOKIES_RESULT") {
        const targetDom = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        const injectedCount = typeof msg.injectedCount === "number" ? msg.injectedCount : 0;
        const reason = typeof msg.reason === "string" ? msg.reason : "";
        if (targetDom && msg.ok && injectedCount > 0) {
          navigatePaneInSite(targetDom, "/console");
          const notice = `已为 ${targetDom} 恢复云端登录状态，正在进入后台…`;
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5000);
          setSyncNoteByDomain((prev) => ({
            ...prev,
            [targetDom]: {
              ok: true,
              text: "已恢复云端登录状态（若已过期，点「一键填表」重新登录）",
            },
          }));
        } else if (reason === "extension_invalidated" || reason === "extension_disconnected") {
          setWorkspaceNotice("伴侣插件刚重载，请按 F5 刷新页面后再重连");
        }
      } else if (msg.type === "RELAYPRICE_EXPORT_COOKIES_RESULT") {
        const targetDom = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        if (!targetDom) return;
        const cookies = Array.isArray(msg.cookies) ? (msg.cookies as E2eeCookieItem[]) : [];
        const snapNow = appStore.getSnapshot();
        const savedV = snapNow.vault.find((v) => v.domain === targetDom);
        const prof = snapNow.unifiedProfile;
        const isDetached = savedV?.detachUnified === true;
        const resolvedUsername = (savedV?.accountUsername || (!isDetached ? prof.username : "") || "").trim();
        const resolvedEmail = (savedV?.accountEmail || (!isDetached ? prof.email : "") || "").trim();
        const resolvedPassword = (
          savedV?.accountSecret ||
          (!isDetached ? resolveManagedSitePassword(prof, targetDom) : "") ||
          ""
        ).trim();
        void saveEncryptedSiteBundle(
          targetDom,
          {
            domain: targetDom,
            username: resolvedUsername,
            email: resolvedEmail,
            password: resolvedPassword,
            apiKey: savedV?.apiKey || "",
            keys: (savedV?.keys ?? []).map((k) => ({
              label: k.label,
              apiKey: k.apiKey,
              groupName: k.groupName || "",
            })),
            cookies,
            notes: savedV?.note || "",
          },
          authTokenRef.current,
        ).then((res) => {
          setSavingCloudDomains((prev) => ({ ...prev, [targetDom]: false }));
          if (res.ok) {
            setSyncNoteByDomain((prev) => ({
              ...prev,
              [targetDom]: {
                ok: true,
                text: `已同步 ${targetDom} 的账密、Key 与登录状态到云端`,
              },
            }));
          } else if (isCloudVaultUnlockedRef.current) {
            setSyncNoteByDomain((prev) => ({
              ...prev,
              [targetDom]: {
                ok: false,
                text: `云端同步失败：${res.error || "请稍后重试"}`,
              },
            }));
          }
        });
      } else if (msg.type === "RELAYPRICE_MANAGED_WINDOW_RESULT") {
        const action = msg.action === "tile" ? "tile" : "open";
        const ok = Boolean(msg.ok);
        if (action === "tile") {
          const count = typeof msg.openedCount === "number" ? msg.openedCount : 0;
          const notice = ok
            ? `已用伴侣真窗平铺 ${count} 个独立窗口`
            : "真窗平铺未完成，请确认伴侣插件已连接后重试";
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5000);
        } else {
          const dom = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
          const matched = appStore.getSnapshot().workspaceTabs.find((t) => t.domain.toLowerCase() === dom);
          const label = matched?.name || dom || "目标站点";
          const reused = Boolean(msg.reused);
          const notice = ok
            ? reused
              ? `已切换到 ${label} 独立窗口`
              : `已在独立窗口打开 ${label}，登录后仍会自动回填 Key`
            : `未能打开 ${label} 独立窗口，请刷新页面后重试`;
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5000);
        }
      } else if (msg.type === "RELAYPRICE_SESSION_INSPECT_RESULT") {
        if (inspectTimerRef.current) {
          window.clearTimeout(inspectTimerRef.current);
          inspectTimerRef.current = null;
        }
        setInspectBusy(false);
        const ok = Boolean(msg.ok);
        if (!ok) {
          const reason = typeof msg.reason === "string" ? msg.reason : "";
          const notice =
            reason === "no_matching_frame"
              ? "请先在左侧打开目标站点后再点「从左侧自动抓取并填入」"
              : "暂未读取到站内充值信息，可先切到充值页或手动填写";
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5000);
          return;
        }
        const rawOrigin = typeof msg.targetOrigin === "string" ? msg.targetOrigin : "";
        const reqDomain = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        let host = reqDomain;
        try {
          if (rawOrigin) host = new URL(rawOrigin).hostname.toLowerCase();
        } catch {
          // ignore
        }
        const tabs = appStore.getSnapshot().workspaceTabs;
        const hostBrand = host ? getBrandRootLabel(host) : "";
        const matchedTab =
          (reqDomain ? tabs.find((t) => t.domain.toLowerCase() === reqDomain) : undefined) ||
          (host ? tabs.find((t) => t.domain.toLowerCase() === host) : undefined) ||
          (hostBrand.length >= 3 ? tabs.find((t) => getBrandRootLabel(t.domain) === hostBrand) : undefined);
        const targetDom = matchedTab?.domain || reqDomain || host || activeDomainRef.current;

        const rateStr = parseRateFromHint(msg.topupActualHint);
        const minStr = parseNonNegNumberString(msg.minTopupHint);
        const payList = normalizePayMethodsInput(
          Array.isArray(msg.payMethods) ? (msg.payMethods as string[]) : undefined,
        );

        const filledLabels: string[] = [];
        if (targetDom) {
          patchManageDraft(targetDom, (cur) => {
            const delta: Partial<ManageFormDraft> = {};
            if (rateStr && !cur.dirty.manualRateCny) {
              delta.manualRateCny = rateStr;
              filledLabels.push(`汇率 ¥${rateStr}=$1`);
            }
            if (minStr && !cur.dirty.minTopupCny) {
              delta.minTopupCny = minStr;
              filledLabels.push(`起充 ¥${minStr}`);
            }
            if (payList.length > 0 && !cur.dirty.payMethods) {
              delta.payMethods = payList;
              filledLabels.push(payList.join("/"));
            }
            if (Object.keys(delta).length === 0) return {};
            const nextSources = cur.autoFilledFrom.includes("站内充值页")
              ? cur.autoFilledFrom
              : [...cur.autoFilledFrom, "站内充值页"];
            return { ...delta, autoFilledFrom: nextSources };
          });
        }

        if (targetDom && filledLabels.length > 0) {
          setManageFeedbackByDomain((prev) => ({
            ...prev,
            [targetDom]: { ok: true, text: `已从左侧自动填入：${filledLabels.join(" · ")}` },
          }));
        }
      } else if (msg.type === "RELAYPRICE_FREE_PROBE_RESULT") {
        if (freeProbeTimerRef.current) {
          window.clearTimeout(freeProbeTimerRef.current);
          freeProbeTimerRef.current = null;
        }
        const rawOrigin = typeof msg.targetOrigin === "string" ? msg.targetOrigin : "";
        const reqDomain = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        let host = reqDomain;
        try {
          if (rawOrigin) host = new URL(rawOrigin).hostname.toLowerCase();
        } catch {
          // ignore
        }
        const tabs = appStore.getSnapshot().workspaceTabs;
        const hostBrand = host ? getBrandRootLabel(host) : "";
        const matchedTab =
          (reqDomain ? tabs.find((t) => t.domain.toLowerCase() === reqDomain) : undefined) ||
          (host ? tabs.find((t) => t.domain.toLowerCase() === host) : undefined) ||
          (hostBrand.length >= 3 ? tabs.find((t) => getBrandRootLabel(t.domain) === hostBrand) : undefined);
        const targetDom = matchedTab?.domain || reqDomain || host || activeDomainRef.current;
        const targetName = matchedTab?.name || targetDom || "目标站点";

        const ok = Boolean(msg.ok);
        const modelUsed = typeof msg.modelUsed === "string" ? msg.modelUsed.trim() : undefined;
        const httpStatus = typeof msg.httpStatus === "number" ? Math.round(msg.httpStatus) : undefined;
        const ttftMs =
          typeof msg.ttftMs === "number" && Number.isFinite(msg.ttftMs) ? Math.round(msg.ttftMs) : undefined;
        const elapsedMs =
          typeof msg.elapsedMs === "number" && Number.isFinite(msg.elapsedMs) ? Math.round(msg.elapsedMs) : undefined;
        const hasResponseId = typeof msg.hasResponseId === "boolean" ? msg.hasResponseId : undefined;
        const errorPreview = typeof msg.errorPreview === "string" ? msg.errorPreview.trim() : undefined;
        const reason = typeof msg.reason === "string" ? msg.reason : "unknown";
        const latencyMs = ttftMs ?? elapsedMs ?? 0;

        if (targetDom && (ok || (httpStatus !== undefined && httpStatus > 0))) {
          appStore.logMonitor({
            domain: targetDom,
            name: targetName,
            kind: "key_test",
            ok,
            ms: latencyMs,
            detail: ok
              ? `${modelUsed || "免费模型"} 测通 · 首字 ${fmtSecZh(latencyMs)}`
              : `${modelUsed || "免费模型"} 异常 (HTTP ${httpStatus || "超时"}): ${(errorPreview || reason).slice(0, 60)}`,
          });
        }

        const shouldSendTelemetry = Boolean(
          authTokenRef.current && targetDom && modelUsed && (ok || (httpStatus !== undefined && httpStatus > 0)),
        );
        if (shouldSendTelemetry && modelUsed) {
          void reportSiteTelemetry({
            domain: targetDom,
            model: modelUsed,
            ok,
            httpStatus,
            ttftMs: ttftMs ?? elapsedMs ?? null,
            probeMode: "companion_free",
            hasResponseId,
          })
            .then((r) => {
              if (r?.ok) void qcRef.current.invalidateQueries({ queryKey: ["site-telemetry"] });
            })
            .catch(() => {
              // ignore telemetry errors
            });
        }
      }
    };

    const onAutofillTimeoutCheck = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pendingMsg?: string; name?: string }>).detail;
      if (!detail?.pendingMsg) return;
      setWorkspaceNotice((cur) =>
        cur === detail.pendingMsg
          ? `伴侣插件未响应 ${detail.name || ""} 的填表指令，请按 F5 刷新页面后重试`
          : cur,
      );
    };

    window.addEventListener("message", onMessage);
    window.addEventListener("rp:autofill-timeout-check", onAutofillTimeoutCheck);
    window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("rp:autofill-timeout-check", onAutofillTimeoutCheck);
      if (inspectTimerRef.current) {
        window.clearTimeout(inspectTimerRef.current);
        inspectTimerRef.current = null;
      }
      if (freeProbeTimerRef.current) {
        window.clearTimeout(freeProbeTimerRef.current);
        freeProbeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!extInstallModalOpen) return;
    window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
  }, [extInstallModalOpen]);

  useEffect(() => {
    setEditingKeyId(null);
    setCustomProjectMode(false);
  }, [activeDomain]);

  // Auto-hydrate opened workspace stations from unified E2EE cloud vault (only when actually unlocked)
  useEffect(() => {
    if (!workspaceOpen) {
      cloudHydratedRef.current.clear();
      return;
    }
    if (!isCloudVaultUnlocked) return;
    const canInjectCookie = isCompanionAtLeast160(companionExtVersion);
    for (const t of workspaceTabs) {
      if (t.revealing || t.domain.startsWith("rp_") || isMaskedDomain(t.domain)) continue;
      const dom = t.domain.toLowerCase();
      const hydrateKey = `${dom}::${canInjectCookie ? "160" : "old"}`;
      if (cloudHydratedRef.current.has(hydrateKey)) continue;
      cloudHydratedRef.current.add(hydrateKey);
      void fetchDecryptedSiteBundle(dom, authToken).then((res) => {
        if (appStore.getSnapshot().authToken !== authToken) return;
        if (!res) {
          cloudHydratedRef.current.delete(hydrateKey);
          return;
        }
        const { payload, source } = res;
        const snapNow = appStore.getSnapshot();
        const prevV = snapNow.vault.find((v) => v.domain === dom);
        const effEmail = (payload.email || payload.username || prevV?.accountEmail || "").trim();
        const effUser = (payload.username || prevV?.accountUsername || "").trim();
        const effPwd = (payload.password || prevV?.accountSecret || "").trim();
        const effKey = (payload.apiKey || payload.keys?.[0]?.apiKey || prevV?.apiKey || "").trim();
        const ctxResolved = resolveKeyContext(t.quoteContext, keyDraftsRef.current[dom], prevV, effKey);

        if (effEmail || effUser || effPwd || effKey) {
          appStore.upsertVault(
            {
              ...(prevV ?? {
                domain: dom,
                name: t.name || dom,
                baseUrl: `https://${dom}`,
                apiKey: effKey,
                note: payload.notes || "",
                status: effKey ? "using" : "registered",
              }),
              accountEmail: effEmail || prevV?.accountEmail,
              accountUsername: effUser || prevV?.accountUsername,
              accountSecret: effPwd || prevV?.accountSecret,
              apiKey: effKey || prevV?.apiKey || "",
            },
            { skipPerDomainMirror: true },
          );
          if (Array.isArray(payload.keys)) {
            for (const k of payload.keys) {
              if (k?.apiKey) {
                const kCtx = resolveKeyContext(
                  t.quoteContext,
                  keyDraftsRef.current[dom],
                  prevV,
                  k.apiKey,
                  `${k.label || ""} ${k.groupName || ""}`,
                );
                appStore.addKeyToSite(
                  dom,
                  t.name || dom,
                  {
                    label: k.label || "云端同步 Key",
                    apiKey: k.apiKey,
                    groupName: k.groupName || "",
                    model: kCtx.model,
                    protocol: kCtx.protocol,
                  },
                  { skipPerDomainMirror: true },
                );
              }
            }
          } else if (effKey) {
            appStore.addKeyToSite(
              dom,
              t.name || dom,
              {
                label: source === "admin_e2ee" ? "云端采购 Key" : "云端同步 Key",
                apiKey: effKey,
                model: ctxResolved.model,
                protocol: ctxResolved.protocol,
              },
              { skipPerDomainMirror: true },
            );
          }
          setKeyDrafts((prev) => ({
            ...prev,
            [dom]: {
              accountEmail: effEmail || prev[dom]?.accountEmail || "",
              accountSecret: effPwd || prev[dom]?.accountSecret || "",
              loginMethod: prev[dom]?.loginMethod || prevV?.loginMethod || "email",
              apiKey: prev[dom]?.showHandoff !== undefined ? prev[dom]!.apiKey : effKey || prev[dom]?.apiKey || "",
              showHandoff: prev[dom]?.showHandoff,
              groupName: prev[dom]?.groupName || ctxResolved.groupName,
              model: prev[dom]?.model || ctxResolved.model,
              protocol: prev[dom]?.protocol || ctxResolved.protocol,
              note: prev[dom]?.note || payload.notes || prevV?.note || "",
            },
          }));
        }

        if (Array.isArray(payload.cookies) && payload.cookies.length > 0 && canInjectCookie) {
          window.postMessage(
            {
              type: "RELAYPRICE_INJECT_COOKIES_REQUEST",
              domain: dom,
              cookies: payload.cookies,
            },
            window.location.origin,
          );
        } else if (effEmail || effPwd) {
          setSyncNoteByDomain((prev) => ({
            ...prev,
            [dom]: {
              ok: true,
              text: "已加载云端账密，点「一键填表」即可自动填入",
            },
          }));
        }
      });
    }
  }, [workspaceOpen, workspaceTabs, companionExtVersion, authToken, isCloudVaultUnlocked]);

  useEffect(() => {
    setKeyDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const t of workspaceTabs) {
        const ctx = t.quoteContext;
        const ctxModel = ctx?.rawModel || ctx?.modelSlug || "";
        const saved = vault.find((v) => v.domain === t.domain);
        if (!next[t.domain]) {
          const normCtxGroup = (ctx?.groupName || "").trim().toLowerCase();
          const matchedKey =
            normCtxGroup && Array.isArray(saved?.keys)
              ? saved.keys.find((k) => (k.groupName || "").trim().toLowerCase() === normCtxGroup && k.apiKey?.trim())
              : undefined;
          const apiKeyInit = matchedKey?.apiKey || (!normCtxGroup ? saved?.apiKey : undefined) || "";
          const resolved = resolveKeyContext(ctx, undefined, saved, apiKeyInit, matchedKey?.label || ctx?.groupName);
          next[t.domain] = {
            accountEmail: saved?.accountEmail || "",
            accountSecret: saved?.accountSecret || "",
            loginMethod: saved?.loginMethod || "email",
            apiKey: apiKeyInit,
            groupName: resolved.groupName || saved?.usableGroups?.[0]?.name || "",
            model: resolved.model,
            protocol: resolved.protocol,
            note: saved?.note || "",
          };
          changed = true;
        } else if (ctxModel && next[t.domain] && (!next[t.domain]!.model || next[t.domain]!.model === "claude-sonnet-5-5")) {
          if (ctxModel !== next[t.domain]!.model) {
            next[t.domain] = {
              ...next[t.domain]!,
              model: ctxModel,
              groupName: ctx?.groupName || next[t.domain]!.groupName,
              protocol: ctx?.protocol || next[t.domain]!.protocol,
            };
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [workspaceTabs, vault]);

  // Fetch site profile, history, community intel & (when admin) procurement workspace for auto-fill
  const {
    data: siteDetail,
    isPending: siteDetailPending,
    isError: siteDetailError,
    refetch: refetchSiteDetail,
  } = useQuery({
    queryKey: ["site-detail", activeDomain],
    queryFn: () => fetchSiteDetail(activeDomain),
    enabled: canQueryActiveSite,
    staleTime: 120_000,
  });

  const { data: siteHistory } = useQuery({
    queryKey: ["site-history", activeDomain],
    queryFn: () => fetchSiteHistory(activeDomain),
    enabled: canQueryActiveSite,
    staleTime: 180_000,
  });

  const { data: siteIntel } = useQuery({
    queryKey: ["site-intel", activeDomain],
    queryFn: () => fetchSiteIntel(activeDomain),
    enabled: canQueryActiveSite,
    staleTime: 30_000,
  });

  const selectedProcProjectId = activeManageDraft.projectId.trim();
  const { data: procWorkspace } = useQuery({
    queryKey: ["admin-procurement", selectedProcProjectId || ""],
    queryFn: () => fetchAdminProcurement(adminSecret, selectedProcProjectId || undefined),
    enabled: Boolean(isAdmin && canQueryActiveSite),
    staleTime: 30_000,
    retry: false,
  });

  // Find any existing procurement row for activeDomain (live fetch OR cached AdminProcurementTab query!)
  const matchedProcInfo = useMemo(() => {
    if (!activeDomain || !isAdmin) return { projectId: "", row: null as ProcurementCandidateRow | null };
    const domLower = activeDomain.toLowerCase();
    const checkWorkspace = (ws?: AdminProcurementWorkspaceResponse | null) => {
      if (!ws?.rows) return null;
      const found = ws.rows.find((r) => r.domain.toLowerCase() === domLower);
      if (found) return { projectId: ws.activeProject?.id || "", row: found };
      return null;
    };
    const fromLive = checkWorkspace(procWorkspace);
    if (fromLive) return fromLive;
    const cachedList = qc.getQueriesData<AdminProcurementWorkspaceResponse>({ queryKey: ["admin-procurement"] });
    for (const [, cachedWs] of cachedList) {
      const hit = checkWorkspace(cachedWs);
      if (hit) return hit;
    }
    return { projectId: "", row: null as ProcurementCandidateRow | null };
  }, [activeDomain, isAdmin, procWorkspace, qc]);

  // First-class AUTO-FILL for 站点管理: populates untouched fields from live sync, procurement, vault, quoteContext & siteDetail
  useEffect(() => {
    if (!activeDomain || !workspaceOpen) return;
    if (activeTab?.revealing || activeDomain.startsWith("rp_") || isMaskedDomain(activeDomain)) return;

    const saved = vault.find((v) => v.domain === activeDomain);
    const liveSync = acctSyncByDomain[activeDomain];
    const ctx = activeTab?.quoteContext;
    const stInfo = siteDetail?.station;
    const dp = (stInfo?.deepProfile && typeof stInfo.deepProfile === "object"
      ? stInfo.deepProfile
      : {}) as Record<string, unknown>;
    const bil = (dp.billing && typeof dp.billing === "object" ? dp.billing : {}) as Record<string, unknown>;
    const procRow = matchedProcInfo.row;

    setManageDraftsByDomain((prev) => {
      const cur = prev[activeDomain] ?? emptyManageDraft();
      const next: ManageFormDraft = { ...cur, autoFilledFrom: [...cur.autoFilledFrom] };
      let changed = false;
      const markSource = (label: string) => {
        if (!next.autoFilledFrom.includes(label)) {
          next.autoFilledFrom.push(label);
        }
      };

      // 1. Default procurement project ID
      if (!cur.dirty.projectId && !cur.projectId) {
        const ctxSlug = (ctx?.modelSlug || "").trim().toLowerCase();
        const projects = procWorkspace?.projects ?? [];
        const matchedProj =
          (matchedProcInfo.projectId ? projects.find((p) => p.id === matchedProcInfo.projectId) : undefined) ||
          (ctxSlug ? projects.find((p) => p.modelSlug.toLowerCase() === ctxSlug || p.id.toLowerCase() === ctxSlug) : undefined) ||
          projects[0];
        const fallbackProj =
          matchedProcInfo.projectId ||
          matchedProj?.id ||
          ctx?.modelSlug?.trim() ||
          inferModelFromHint(ctx?.rawModel || ctx?.groupName || saved?.keys?.[0]?.label) ||
          "gpt-6.3-astra";
        if (fallbackProj) {
          next.projectId = fallbackProj;
          changed = true;
        }
      }

      // 2. Status (procurement stage > vault status)
      if (!cur.dirty.status && !cur.status) {
        const fromProc = mapProcStageToManageStatus(procRow?.stage);
        const fromVault = mapVaultToManageStatus(saved);
        const resolvedStatus = fromProc || fromVault;
        if (resolvedStatus) {
          next.status = resolvedStatus;
          if (fromProc) markSource("采购台");
          else markSource("我的站库");
          changed = true;
        }
      }

      // 3. Live received balance ($)
      if (!cur.dirty.receivedUsd) {
        const fromLive = parsePositiveNumberString(liveSync?.balance ?? liveSync?.balanceText);
        const fromVaultBal = parsePositiveNumberString(saved?.balanceNote);
        const bestBal = fromLive || fromVaultBal;
        if (bestBal && bestBal !== cur.receivedUsd) {
          next.receivedUsd = bestBal;
          if (fromLive) markSource("站内余额");
          changed = true;
        }
      }

      // 4. Paid budget (¥) from procurement pilotBudgetCny
      if (!cur.dirty.paidCny && !cur.paidCny && procRow?.pilotBudgetCny != null && procRow.pilotBudgetCny > 0) {
        next.paidCny = formatCompactNumberInput(procRow.pilotBudgetCny);
        markSource("采购台");
        changed = true;
      }

      // 5. Effective rate (¥/$1)
      if (!cur.dirty.manualRateCny && !cur.manualRateCny) {
        const fromProcRate = parseRateFromHint(procRow?.walletRate);
        const fromCtxRate = parseRateFromHint(ctx?.topupPrice);
        const fromSiteRate = parseRateFromHint(stInfo?.topupPrice);
        const bestRate = fromProcRate || fromCtxRate || fromSiteRate;
        if (bestRate) {
          next.manualRateCny = bestRate;
          if (fromProcRate) markSource("采购台");
          else markSource("公开档案");
          changed = true;
        }
      }

      // 6. Min topup (¥)
      if (!cur.dirty.minTopupCny && !cur.minTopupCny) {
        const fromProcMin = parseNonNegNumberString(procRow?.minTopupCny);
        const fromCtxMin = parseNonNegNumberString(ctx?.minTopupCny);
        const fromSiteMin = parseNonNegNumberString(bil.minTopup);
        const bestMin = fromProcMin || fromCtxMin || fromSiteMin;
        if (bestMin) {
          next.minTopupCny = bestMin;
          if (fromProcMin) markSource("采购台");
          else markSource("公开档案");
          changed = true;
        }
      }

      // 7. Payment methods
      if (!cur.dirty.payMethods && cur.payMethods.length === 0) {
        const fromProcPay = normalizePayMethodsInput(procRow?.payMethods);
        const fromSitePay = normalizePayMethodsInput(
          Array.isArray(bil.payMethods) ? (bil.payMethods as string[]) : typeof bil.payMethods === "string" ? bil.payMethods : null,
        );
        const bestPay = fromProcPay.length > 0 ? fromProcPay : fromSitePay;
        if (bestPay.length > 0) {
          next.payMethods = bestPay;
          if (fromProcPay.length > 0) markSource("采购台");
          else markSource("公开档案");
          changed = true;
        }
      }

      // 8. Contact info
      if (!cur.dirty.contact && !cur.contact) {
        const fromProcContact = (procRow?.contact || "").trim();
        const fromSiteContact = extractSiteContactHint(dp);
        const bestContact = fromProcContact || fromSiteContact;
        if (bestContact) {
          next.contact = bestContact;
          if (fromProcContact) markSource("采购台");
          else markSource("公开档案");
          changed = true;
        }
      }

      // 9. Note
      if (!cur.dirty.note && !cur.note) {
        const bestNote = (procRow?.adminNote || saved?.note || "").trim();
        if (bestNote) {
          next.note = bestNote;
          changed = true;
        }
      }

      if (!changed) return prev;
      return { ...prev, [activeDomain]: next };
    });
  }, [activeDomain, workspaceOpen, activeTab, vault, acctSyncByDomain, siteDetail, matchedProcInfo, procWorkspace]);

  const intelMut = useMutation({
    mutationFn: (payload: {
      domain: string;
      topupActual: string;
      minTopup: string;
      payments: string[];
      notes: string;
      screenshotWebp: string | null;
      category: CaptureCategory;
    }) =>
      postSiteIntel(payload.domain, {
        category: payload.category,
        topupActual: payload.topupActual,
        minTopup: payload.minTopup,
        payments: payload.payments,
        registerGate: "",
        trialBonus: "",
        lineTags: [],
        notes: payload.notes,
        screenshotWebp: payload.screenshotWebp,
        walletRedacted: true,
      }),
    onSuccess: (res, vars) => {
      const msg =
        res?.liveOverrideApplied && res.effectiveRateCny != null
          ? `已匿名分享，实测汇率 ¥${res.effectiveRateCny}=$1 已同步全站报价`
          : res?.crowdEligible && res.crowdAgreeingUsers != null && res.crowdNeededUsers != null
            ? res.crowdNeededUsers > res.crowdAgreeingUsers
              ? `已匿名分享（当前 ${res.crowdAgreeingUsers}/${res.crowdNeededUsers} 人一致确认后自动生效）`
              : "已匿名分享给全站，感谢共建真实数据！"
            : "已匿名分享给全站，感谢共建真实数据！";
      setShareFeedbackByDomain((prev) => ({ ...prev, [vars.domain]: { ok: true, text: msg } }));
      if (res?.liveOverrideApplied) {
        qc.invalidateQueries({ queryKey: ["market"] });
        qc.invalidateQueries({ queryKey: ["leaderboard"] });
        qc.invalidateQueries({ queryKey: ["site-detail", vars.domain] });
        qc.invalidateQueries({ queryKey: ["model-detail"] });
        qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
      }
      patchManageDraft(vars.domain, { attachedShot: null });
      qc.invalidateQueries({ queryKey: ["site-intel", vars.domain] });
      if (activeTab && activeTab.domain === vars.domain) {
        appStore.logMonitor({
          domain: activeTab.domain,
          name: activeTab.name,
          kind: "intel",
          ok: true,
          ms: 0,
          detail: "已匿名分享实测信息给全站",
        });
      }
    },
    onError: (e: unknown, vars) => {
      if (vars.screenshotWebp && activeTab && activeTab.domain === vars.domain) {
        appStore.saveLocalCapture({
          domain: activeTab.domain,
          name: activeTab.name,
          category: vars.category,
          dataUrl: vars.screenshotWebp,
          walletRedacted: true,
        });
      }
      setShareFeedbackByDomain((prev) => ({
        ...prev,
        [vars.domain]: {
          ok: false,
          text: e instanceof Error ? e.message : "分享失败，请至少填写汇率、起充、支付方式或备注之一",
        },
      }));
    },
  });

  const isMinimizedDock = workspaceTabs.length > 0 && !workspaceOpen;
  const isWorkspaceActive = Boolean(workspaceOpen && activeTab);
  const isLegacyCompanion = companionExtVersion === "1.0.0";
  const hasManagedWindow = isCompanionAtLeast110(companionExtVersion);

  // Determine visible panes according to chosen layout (single | split2 | grid4)
  const visibleTabs: OpenSiteTab[] = (() => {
    if (!activeTab) return [];
    if (workspaceLayout === "single" || workspaceTabs.length === 1) return [activeTab];
    const maxN = workspaceLayout === "split2" ? 2 : 4;
    const others = workspaceTabs.filter((t) => t.domain !== activeTab.domain);
    return [activeTab, ...others].slice(0, maxN);
  })();

  // Tile up to 4 native popups side-by-side using exact screen.availLeft/availTop/availWidth/availHeight quadrants
  const handleTilePopups = (path = "") => {
    const targets = workspaceTabs.slice(0, 4);
    if (targets.length === 0) return;

    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const availLeft = Number.isFinite(scr.availLeft) ? Number(scr.availLeft) : 0;
    const availTop = Number.isFinite(scr.availTop) ? Number(scr.availTop) : 0;
    const availW = Math.max(800, window.screen.availWidth || 1440);
    const availH = Math.max(600, window.screen.availHeight || 900);

    const edgePad = 12;
    const bottomReserve = 24;
    const gap = 10;
    // Always reserve right dock space for 中转雷达's password vault sidebar when tiling external windows on wide screens!
    const rightVaultReserve = availW >= 1220 ? 390 : 0;
    const usableW = Math.max(480, availW - rightVaultReserve - edgePad * 2);
    const usableH = availH - edgePad - bottomReserve;
    const cols = targets.length <= 1 ? 1 : 2;
    const rows = targets.length <= 2 ? 1 : 2;
    const winW = Math.max(360, Math.floor((usableW - gap * (cols - 1)) / cols));
    const winH = Math.max(340, Math.floor((usableH - gap * (rows - 1)) / rows));

    const now = Date.now();

    if (hasManagedWindow) {
      const managedItems: Array<{
        url: string;
        domain: string;
        left: number;
        top: number;
        width: number;
        height: number;
        forceNavigate: boolean;
      }> = [];

      targets.forEach((t, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const left = Math.round(availLeft + edgePad + col * (winW + gap));
        const top = Math.round(availTop + edgePad + row * (winH + gap));
        const unresolved = Boolean(t.revealing || t.domain.startsWith("rp_") || isMaskedDomain(t.domain));

        if (!unresolved) {
          const freshGo = t.revealedAt && now - t.revealedAt < 240_000;
          const rawUrl = freshGo
            ? path === "/register"
              ? t.goRegisterUrl || `https://${t.domain}/register`
              : path === "/token"
                ? t.goTokenUrl || `https://${t.domain}/token`
                : t.goUrl || `https://${t.domain}${path}`
            : `https://${t.domain}${path}`;
          managedItems.push({
            url: toAbsolutePublicUrl(rawUrl, t.domain, path),
            domain: t.domain,
            left,
            top,
            width: winW,
            height: winH,
            forceNavigate: Boolean(path),
          });
          return;
        }

        const lookup = t.siteToken || t.domain;
        const cached = getCachedReveal(lookup);
        if (cached && cached.domain && !isMaskedDomain(cached.domain)) {
          appStore.rememberSiteToken(lookup, cached.domain);
          const rawUrl =
            path === "/register"
              ? cached.goRegisterUrl || cached.registerUrl
              : path === "/token"
                ? cached.goTokenUrl || cached.tokenUrl
                : cached.goUrl || cached.baseUrl;
          managedItems.push({
            url: toAbsolutePublicUrl(rawUrl, cached.domain, path),
            domain: cached.domain,
            left,
            top,
            width: winW,
            height: winH,
            forceNavigate: Boolean(path),
          });
          return;
        }

        void revealSite(lookup, path === "/register" ? "register" : path === "/token" ? "token" : "open_window")
          .then((rev) => {
            appStore.rememberSiteToken(lookup, rev.domain);
            const rawUrl =
              path === "/register"
                ? rev.goRegisterUrl || rev.registerUrl
                : path === "/token"
                  ? rev.goTokenUrl || rev.tokenUrl
                  : rev.goUrl || rev.baseUrl;
            window.postMessage(
              {
                type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
                url: toAbsolutePublicUrl(rawUrl, rev.domain, path),
                domain: rev.domain,
                left,
                top,
                width: winW,
                height: winH,
                forceNavigate: Boolean(path),
              },
              window.location.origin,
            );
          })
          .catch(() => {
            // ignore reveal error
          });
      });

      if (managedItems.length > 0) {
        window.postMessage(
          {
            type: "RELAYPRICE_TILE_MANAGED_WINDOWS",
            items: managedItems,
          },
          window.location.origin,
        );
      }
      return;
    }

    targets.forEach((t, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const left = Math.round(availLeft + edgePad + col * (winW + gap));
      const top = Math.round(availTop + edgePad + row * (winH + gap));
      const features = `popup=yes,width=${winW},height=${winH},left=${left},top=${top}`;

      const unresolved = Boolean(t.revealing || t.domain.startsWith("rp_") || isMaskedDomain(t.domain));
      if (!unresolved) {
        const freshGo = t.revealedAt && now - t.revealedAt < 240_000;
        const url = freshGo
          ? path === "/register"
            ? t.goRegisterUrl || `https://${t.domain}/register`
            : path === "/token"
              ? t.goTokenUrl || `https://${t.domain}/token`
              : t.goUrl || `https://${t.domain}${path}`
          : `https://${t.domain}${path}`;
        window.open(url, `rc_tile_${path ? "reg_" : ""}${t.domain}`, `${features},noopener`);
        return;
      }

      const lookup = t.siteToken || t.domain;
      const cached = getCachedReveal(lookup);
      if (cached && cached.domain && !isMaskedDomain(cached.domain)) {
        appStore.rememberSiteToken(lookup, cached.domain);
        const url =
          path === "/register"
            ? cached.goRegisterUrl || cached.registerUrl
            : path === "/token"
              ? cached.goTokenUrl || cached.tokenUrl
              : cached.goUrl || cached.baseUrl;
        window.open(url, `rc_tile_${path ? "reg_" : ""}${cached.domain}`, `${features},noopener`);
        return;
      }

      const placeholder = window.open("about:blank", `rc_tile_${path ? "reg_" : ""}${lookup}`, features);
      void revealSite(lookup, path === "/register" ? "register" : path === "/token" ? "token" : "open_window")
        .then((rev) => {
          appStore.rememberSiteToken(lookup, rev.domain);
          const url =
            path === "/register"
              ? rev.goRegisterUrl || rev.registerUrl
              : path === "/token"
                ? rev.goTokenUrl || rev.tokenUrl
                : rev.goUrl || rev.baseUrl;
          if (placeholder && !placeholder.closed) {
            try {
              placeholder.opener = null;
            } catch {
              // ignore
            }
            placeholder.location.replace(url);
          } else {
            window.open(url, `rc_tile_${path ? "reg_" : ""}${rev.domain}`, `${features},noopener`);
          }
        })
        .catch(() => {
          if (placeholder && !placeholder.closed) placeholder.close();
        });
    });

    const noticeMsg =
      path === "/register"
        ? `已按 2×2 屏幕象限发起 ${targets.length} 个注册独窗（如浏览器拦截弹窗，请点地址栏右上角「允许弹窗」）`
        : `已按 2×2 屏幕象限排布发起 ${targets.length} 个伴随独窗（如浏览器拦截弹窗，请点地址栏右上角「允许弹窗」）`;
    setWorkspaceNotice(noticeMsg);
    setTimeout(() => setWorkspaceNotice((cur) => (cur === noticeMsg ? null : cur)), 6000);
  };

  const getDraft = (domain: string): SiteKeyDraft => {
    const saved = vault.find((v) => v.domain === domain);
    const tab = workspaceTabs.find((t) => t.domain === domain);
    const existing = keyDrafts[domain];
    if (existing) return existing;
    const resolved = resolveKeyContext(tab?.quoteContext, undefined, saved);
    return {
      accountEmail: saved?.accountEmail || "",
      accountSecret: saved?.accountSecret || "",
      loginMethod: saved?.loginMethod || "email",
      apiKey: saved?.apiKey || "",
      groupName: resolved.groupName || saved?.usableGroups?.[0]?.name || "",
      model: resolved.model,
      protocol: resolved.protocol,
      note: saved?.note || "",
    };
  };

  const updateDraft = (domain: string, patch: Partial<SiteKeyDraft>) => {
    setKeyDrafts((prev) => {
      const draft = prev[domain] ?? getDraft(domain);
      const next = { ...draft, ...patch };
      if (next.apiKey.trim() !== draft.apiKey.trim()) next.showHandoff = isValidSkApiKey(next.apiKey);
      return { ...prev, [domain]: next };
    });
  };

  const triggerSilentAccountProbe = (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!isCompanionAtLeast150(companionExtVersion)) return;
    if (acctSyncByDomainRef.current[tab.domain]?.loggedIn) return;
    const now = Date.now();
    const last = lastAutoProbeRef.current[tab.domain] ?? 0;
    if (now - last < 3000) return;
    lastAutoProbeRef.current[tab.domain] = now;
    window.postMessage(
      {
        type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
        requestId: `auto-probe-${tab.domain}-${now}`,
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
        revealMasked: false,
      },
      window.location.origin,
    );
  };

  useEffect(() => {
    if (!workspaceOpen || !activeTab) return;
    if (activeTab.revealing || activeTab.domain.startsWith("rp_") || isMaskedDomain(activeTab.domain)) return;
    if (!isCompanionAtLeast150(companionExtVersion)) return;
    if (acctSyncByDomainRef.current[activeTab.domain]?.loggedIn) return;
    const timer = window.setTimeout(() => {
      triggerSilentAccountProbe(activeTab);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [workspaceOpen, activeTab, companionExtVersion]);

  const triggerSyncAccount = (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!isCompanionAtLeast150(companionExtVersion)) {
      appStore.setExtInstallModalOpen(true);
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: { ok: false, text: "同步分组与 Key 需要安装或升级伴侣插件 v1.5.0+" },
      }));
      return;
    }
    setSyncingDomains((prev) => ({ ...prev, [tab.domain]: true }));
    setSyncNoteByDomain((prev) => ({ ...prev, [tab.domain]: { ok: true, text: "正在同步站内余额、分组与 Key…" } }));
    window.postMessage(
      {
        type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
        revealMasked: true,
      },
      window.location.origin,
    );
    setTimeout(() => {
      setSyncingDomains((prev) => {
        if (!prev[tab.domain]) return prev;
        return { ...prev, [tab.domain]: false };
      });
    }, 10000);
  };

  const triggerAutoGrabFromSite = (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!isCompanionAtLeast140(companionExtVersion)) {
      appStore.setExtInstallModalOpen(true);
      setManageFeedbackByDomain((prev) => ({
        ...prev,
        [tab.domain]: { ok: false, text: "请先安装伴侣插件，才能自动读取左侧站内余额、充值比例与 Key" },
      }));
      return;
    }
    setManageFeedbackByDomain((prev) => ({ ...prev, [tab.domain]: null }));
    if (isCompanionAtLeast150(companionExtVersion)) {
      triggerSyncAccount(tab);
    }
    if (inspectTimerRef.current) window.clearTimeout(inspectTimerRef.current);
    setInspectBusy(true);
    window.postMessage(
      {
        type: "RELAYPRICE_SESSION_INSPECT_REQUEST",
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
      },
      window.location.origin,
    );
    inspectTimerRef.current = window.setTimeout(() => {
      setInspectBusy((busy) => {
        if (busy) {
          setManageFeedbackByDomain((prev) => ({
            ...prev,
            [tab.domain]: prev[tab.domain] ?? {
              ok: false,
              text: "未读取到左侧页面数据，请确认左侧已打开该站并完成登录后重试",
            },
          }));
        }
        return false;
      });
      inspectTimerRef.current = null;
    }, 6000);
  };

  const triggerCreateToken = (tab: OpenSiteTab, groupOverride?: string) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!isCompanionAtLeast150(companionExtVersion)) {
      navigatePaneInSite(tab.domain, "/token");
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: { ok: false, text: "已为你切到左侧令牌页，请直接新建并复制 Key" },
      }));
      return;
    }
    const d = getDraft(tab.domain);
    const chosenGroup = (groupOverride || "").trim() || d.groupName.trim() || "default";
    if (groupOverride && groupOverride.trim() && groupOverride.trim() !== d.groupName.trim()) {
      updateDraft(tab.domain, { groupName: chosenGroup });
    }
    const tokenName = (createTokenNameByDomain[tab.domain] || "").trim() || `rp-${chosenGroup}`;
    setCreatingTokenDomains((prev) => ({ ...prev, [tab.domain]: true }));
    setSyncNoteByDomain((prev) => ({ ...prev, [tab.domain]: { ok: true, text: `正在以分组「${chosenGroup}」新建 Key…` } }));
    window.postMessage(
      {
        type: "RELAYPRICE_CREATE_TOKEN_REQUEST",
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
        name: tokenName,
        group: chosenGroup,
        unlimitedQuota: true,
      },
      window.location.origin,
    );
    setTimeout(() => {
      setCreatingTokenDomains((prev) => {
        if (!prev[tab.domain]) return prev;
        return { ...prev, [tab.domain]: false };
      });
    }, 10000);
  };

  const triggerSaveSessionToCloud = (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!isCloudVaultUnlocked) {
      appStore.setAuthModalOpen(true);
      return;
    }
    const d = getDraft(tab.domain);
    const prevV = vault.find((v) => v.domain === tab.domain);
    if (d.accountEmail.trim() || d.accountSecret.trim() || d.apiKey.trim()) {
      appStore.upsertVault({
        ...(prevV ?? {
          domain: tab.domain,
          name: tab.name,
          baseUrl: `https://${tab.domain}`,
          apiKey: d.apiKey.trim(),
          note: d.note.trim(),
          status: d.apiKey.trim() ? "using" : "registered",
        }),
        accountEmail: d.accountEmail.trim() || prevV?.accountEmail,
        accountSecret: d.accountSecret.trim() || prevV?.accountSecret,
        loginMethod: d.loginMethod || prevV?.loginMethod,
      });
    }
    setSavingCloudDomains((prev) => ({ ...prev, [tab.domain]: true }));
    if (isCompanionAtLeast160(companionExtVersion)) {
      window.postMessage(
        {
          type: "RELAYPRICE_EXPORT_COOKIES_REQUEST",
          domain: tab.domain,
        },
        window.location.origin,
      );
      setTimeout(() => {
        setSavingCloudDomains((prev) => (prev[tab.domain] ? { ...prev, [tab.domain]: false } : prev));
      }, 8000);
    } else {
      const latest = appStore.getSnapshot().vault.find((v) => v.domain === tab.domain);
      void saveEncryptedSiteBundle(
        tab.domain,
        {
          domain: tab.domain,
          username: latest?.accountUsername || "",
          email: latest?.accountEmail || d.accountEmail.trim(),
          password: latest?.accountSecret || d.accountSecret.trim(),
          apiKey: latest?.apiKey || d.apiKey.trim(),
          keys: (latest?.keys ?? []).map((k) => ({ label: k.label, apiKey: k.apiKey, groupName: k.groupName || "" })),
          notes: latest?.note || d.note.trim(),
        },
        authToken,
      ).then((res) => {
        setSavingCloudDomains((prev) => ({ ...prev, [tab.domain]: false }));
        setSyncNoteByDomain((prev) => ({
          ...prev,
          [tab.domain]: res.ok
            ? { ok: true, text: "已同步本站账密与 Key 到云端" }
            : { ok: false, text: `云端同步失败：${res.error || "请稍后重试"}` },
        }));
      });
    }
  };

  const triggerLocalAutofillForTab = (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    if (!companionExtVersion) {
      appStore.setExtInstallModalOpen(true);
      setWorkspaceNotice("一键填表需要安装伴侣插件，也可直接点上方复制邮箱和密码");
      return;
    }
    const savedEntry = vault.find((v) => v.domain === tab.domain);
    const isDetached = savedEntry?.detachUnified === true;
    const draft = keyDrafts[tab.domain];
    const resolvedEmail = (
      draft?.accountEmail?.trim() ||
      (isDetached
        ? savedEntry?.accountEmail || savedEntry?.accountUsername || ""
        : savedEntry?.accountEmail ||
          savedEntry?.accountUsername ||
          unifiedProfile.email ||
          unifiedProfile.username ||
          "")
    ).trim();
    const resolvedUsername = (
      isDetached ? savedEntry?.accountUsername || "" : savedEntry?.accountUsername || unifiedProfile.username || ""
    ).trim();
    const resolvedPwd = (
      draft?.accountSecret?.trim() ||
      (isDetached
        ? savedEntry?.accountSecret || ""
        : savedEntry?.accountSecret || resolveManagedSitePassword(unifiedProfile, tab.domain) || "")
    ).trim();
    if (!resolvedEmail && !resolvedUsername && !resolvedPwd) {
      setSideTab("keys");
      setSidebarOpen(true);
      setWorkspaceNotice(`请先填写 ${tab.name} 的账号或密码，再点「一键填表」`);
      return;
    }
    window.postMessage(
      {
        type: "RELAYPRICE_AUTOFILL_REQUEST",
        targetOrigin: `https://${tab.domain}`,
        domain: tab.domain,
        email: resolvedEmail,
        username: resolvedUsername,
        password: resolvedPwd,
      },
      window.location.origin,
    );
    const pendingMsg = `正在向 ${tab.name} 填入账号与密码…`;
    setWorkspaceNotice(pendingMsg);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent("rp:autofill-timeout-check", { detail: { pendingMsg, name: tab.name } }));
    }, 3000);
  };

  const handleRealWorkbenchCapture = () => {
    appStore.openRealShowcase({
      sites: workspaceTabs.slice(0, 4).map((t) => ({ domain: t.domain, name: t.name })),
      style: "frame",
      caption: `实机同屏实测 ${Math.min(4, workspaceTabs.length)} 家 AI 中转站`,
    });
  };

  const runSingleKeyTest = async (tab: OpenSiteTab, context?: KeyContext) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) {
      setWorkspaceNotice(`${tab.name} 正在解锁地址，请稍候再测通`);
      setTimeout(() => setWorkspaceNotice(null), 3500);
      return false;
    }
    const d = { ...getDraft(tab.domain), ...context };
    const key = d.apiKey.trim();
    if (!key) {
      setSideTab("keys");
      setWorkspaceNotice(`请先在「账号与 Key」填入 ${tab.name} 的 API Key 再测通`);
      setTimeout(() => setWorkspaceNotice(null), 4000);
      return false;
    }
    const resolved = resolveKeyContext(tab.quoteContext, d, vault.find((v) => v.domain === tab.domain), key);
    const model = d.model.trim() || resolved.model;
    const baseUrl = `https://${tab.domain}`;
    const prevVault = vault.find((v) => v.domain === tab.domain);
    const savedKeyId = saveWorkspaceKey(tab.domain, tab.name, {
      label: d.groupName.trim() ? `${d.groupName.trim()} Key` : "已存 Key",
      apiKey: key,
      groupName: d.groupName.trim(),
      model,
      protocol: d.protocol,
    });
    if (d.accountEmail.trim() || d.accountSecret.trim() || !prevVault) {
      const latest = appStore.getSnapshot().vault.find((v) => v.domain === tab.domain);
      if (latest) {
        appStore.upsertVault({
          ...latest,
          accountEmail: d.accountEmail.trim() || latest.accountEmail,
          accountSecret: d.accountSecret.trim() || latest.accountSecret,
          loginMethod: d.loginMethod || latest.loginMethod,
          status: prevVault?.status === "using" ? "using" : "testing",
        });
      }
    }
    setTestingDomains((prev) => ({ ...prev, [tab.domain]: true }));
    try {
      const out = await verifyApiKey({ baseUrl, apiKey: key, model, protocol: d.protocol });
      appStore.updateVaultTest(
        tab.domain,
        {
          ok: out.ok,
          elapsedMs: out.elapsedMs,
          httpStatus: out.httpStatus,
          model,
          returnedModel: out.returnedModel ?? null,
          error: out.error,
          testedAt: out.checkedAt || new Date().toISOString(),
        },
        savedKeyId,
      );
      if (out.ok) {
        const after = appStore.getSnapshot().vault.find((v) => v.domain === tab.domain);
        if (after && after.status !== "using") {
          appStore.upsertVault({ ...after, status: "using" });
        }
      }
      appStore.logMonitor({
        domain: tab.domain,
        name: tab.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${model} 测通 · ${fmtSecZh(out.elapsedMs)}`
          : `测通失败 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
      });
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: out.ok
          ? { ok: true, text: `测通成功：${model} · ${fmtSecZh(out.elapsedMs)}` }
          : { ok: false, text: `测通失败 (HTTP ${out.httpStatus || "超时"})：${(out.error || out.replyPreview || "请检查 Key 或模型名").slice(0, 80)}` },
      }));
      return out.ok;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络请求失败";
      appStore.updateVaultTest(
        tab.domain,
        {
          ok: false,
          elapsedMs: 0,
          httpStatus: 0,
          model,
          error: msg,
          testedAt: new Date().toISOString(),
        },
        savedKeyId,
      );
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: { ok: false, text: `测通失败：${msg}` },
      }));
      return false;
    } finally {
      setTestingDomains((prev) => ({ ...prev, [tab.domain]: false }));
    }
  };

  const runSpecificKeyTest = async (tab: OpenSiteTab, keyItem: VaultKeyItem) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) return;
    const saved = vault.find((v) => v.domain === tab.domain);
    const resolved = resolveKeyContext(
      tab.quoteContext,
      keyDrafts[tab.domain],
      saved,
      keyItem.apiKey,
      `${keyItem.label} ${keyItem.groupName || ""}`,
    );
    const model =
      (keyItem.model && !(keyItem.model === "claude-sonnet-5-5" && resolved.model !== "claude-sonnet-5-5")
        ? keyItem.model
        : resolved.model) || "gpt-6.3-astra";
    const protocol = keyItem.protocol || resolved.protocol;
    setTestingKeyId(keyItem.id);
    setTestingDomains((prev) => ({ ...prev, [tab.domain]: true }));
    try {
      const out = await verifyApiKey({
        baseUrl: `https://${tab.domain}`,
        apiKey: keyItem.apiKey,
        model,
        protocol,
      });
      appStore.updateVaultTest(
        tab.domain,
        {
          ok: out.ok,
          elapsedMs: out.elapsedMs,
          httpStatus: out.httpStatus,
          model,
          returnedModel: out.returnedModel ?? null,
          error: out.error,
          testedAt: out.checkedAt || new Date().toISOString(),
        },
        keyItem.id,
      );
      appStore.logMonitor({
        domain: tab.domain,
        name: tab.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${keyItem.label} (${model}) 测通 · ${fmtSecZh(out.elapsedMs)}`
          : `${keyItem.label} 测通失败 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
      });
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: out.ok
          ? { ok: true, text: `「${keyItem.label}」测通成功 · ${fmtSecZh(out.elapsedMs)}` }
          : { ok: false, text: `「${keyItem.label}」测通失败：${(out.error || out.replyPreview || `HTTP ${out.httpStatus || "超时"}`).slice(0, 80)}` },
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络请求失败";
      appStore.updateVaultTest(
        tab.domain,
        {
          ok: false,
          elapsedMs: 0,
          httpStatus: 0,
          model,
          error: msg,
          testedAt: new Date().toISOString(),
        },
        keyItem.id,
      );
      setSyncNoteByDomain((prev) => ({
        ...prev,
        [tab.domain]: { ok: false, text: `「${keyItem.label}」测通失败：${msg}` },
      }));
    } finally {
      setTestingKeyId((cur) => (cur === keyItem.id ? null : cur));
      setTestingDomains((prev) => ({ ...prev, [tab.domain]: false }));
    }
  };

  const resolveEffectiveProjectId = (dom: string): string => {
    const draft = manageDraftsRef.current[dom] ?? emptyManageDraft();
    const tab = workspaceTabs.find((t) => t.domain === dom);
    return (
      draft.projectId.trim() ||
      tab?.quoteContext?.modelSlug?.trim() ||
      inferModelFromHint(tab?.quoteContext?.rawModel || tab?.quoteContext?.groupName) ||
      "gpt-6.3-astra"
    );
  };

  const buildLocalStructuredNote = (draft: ManageFormDraft): string => {
    const noteText = draft.note.trim();
    if (noteText) return noteText.slice(0, 240);
    const paid = parseOptionalPositiveNum(draft.paidCny);
    const recv = parseOptionalPositiveNum(draft.receivedUsd);
    const rate = paid && recv ? Math.round((paid / recv) * 100) / 100 : parseOptionalPositiveNum(draft.manualRateCny);
    const parts = [
      paid != null ? `实付¥${paid}` : "",
      recv != null ? `到账$${recv}` : "",
      rate != null ? `汇率¥${rate}=$1` : "",
      draft.minTopupCny.trim() ? `起充¥${draft.minTopupCny.trim()}` : "",
      draft.payMethods.length > 0 ? draft.payMethods.join("/") : "",
      draft.contact.trim() ? `联系:${draft.contact.trim()}` : "",
    ].filter(Boolean);
    return parts.join(" · ").slice(0, 240);
  };

  const handleQuickStatusClick = async (statusId: StationManageStatus) => {
    if (!activeTab || !activeDomain) return;
    const meta = getManageStatusMeta(statusId);
    if (!meta) return;
    const curDraft = manageDraftsRef.current[activeDomain] ?? emptyManageDraft();
    const nextDraft: ManageFormDraft = {
      ...curDraft,
      status: statusId,
      dirty: { ...curDraft.dirty, status: true },
    };
    patchManageDraft(activeDomain, { status: statusId }, ["status"]);

    const prevV = vault.find((v) => v.domain === activeDomain);
    if (!activeTabUnresolved) {
      const recvNum = parseOptionalPositiveNum(nextDraft.receivedUsd);
      appStore.upsertVault({
        ...(prevV ?? {
          domain: activeDomain,
          name: activeTab.name || activeDomain,
          baseUrl: `https://${activeDomain}`,
          apiKey: "",
          note: "",
          status: meta.vaultStatus,
        }),
        status: meta.vaultStatus,
        tag: meta.vaultTag,
        balanceNote: prevV?.balanceNote || (recvNum != null ? `$${recvNum}` : undefined),
        note: buildLocalStructuredNote(nextDraft) || prevV?.note || "",
      });
    }

    if (isAdmin && nextDraft.syncToProcurement && canQueryActiveSite) {
      const projectId = resolveEffectiveProjectId(activeDomain);
      const paidNum = parseOptionalPositiveNum(nextDraft.paidCny);
      const recvNum = parseOptionalPositiveNum(nextDraft.receivedUsd);
      const rateNum =
        paidNum && recvNum
          ? Math.round((paidNum / recvNum) * 1000) / 1000
          : parseOptionalPositiveNum(nextDraft.manualRateCny);
      const minTopupNum = parseOptionalNonNegNum(nextDraft.minTopupCny);
      const keyDraft = getDraft(activeDomain);
      setManageSaving(true);
      try {
        await upsertAdminProcurementDecision(adminSecret, projectId, activeDomain, {
          stage: meta.procStage,
          ...(rateNum != null && rateNum >= 0.05 && rateNum <= 20
            ? { verifiedRateCny: rateNum, syncLiveRateOverride: true }
            : {}),
          ...(minTopupNum != null ? { minTopupCny: minTopupNum } : {}),
          ...(nextDraft.payMethods.length > 0 ? { payMethods: nextDraft.payMethods.join(", ") } : {}),
          ...(paidNum != null ? { pilotBudgetCny: paidNum } : {}),
          ...(nextDraft.contact.trim() ? { contactOverride: nextDraft.contact.trim() } : {}),
          ...(nextDraft.note.trim() ? { adminNote: nextDraft.note.trim() } : {}),
          ...(keyDraft.groupName.trim() ? { groupOverride: keyDraft.groupName.trim() } : {}),
          ...(keyDraft.model.trim() ? { rawModelOverride: keyDraft.model.trim() } : {}),
        });
        qc.invalidateQueries({ queryKey: ["admin-procurement"] });
        qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
        setManageFeedbackByDomain((prev) => ({
          ...prev,
          [activeDomain]: { ok: true, text: `已标记为「${meta.label}」并同步采购台` },
        }));
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "网络错误";
        setManageFeedbackByDomain((prev) => ({
          ...prev,
          [activeDomain]: { ok: false, text: `已存本机「${meta.label}」，同步采购台失败：${errMsg}` },
        }));
      } finally {
        setManageSaving(false);
      }
      return;
    }

    setManageFeedbackByDomain((prev) => ({
      ...prev,
      [activeDomain]: { ok: true, text: `已标记为「${meta.label}」并保存到我的站库` },
    }));
  };

  const handleSaveManageRecord = async () => {
    if (!activeTab || !activeDomain) return;
    if (activeTabUnresolved) {
      setManageFeedbackByDomain((prev) => ({
        ...prev,
        [activeDomain]: { ok: false, text: "请等待站点真实域名解锁后再保存记录" },
      }));
      return;
    }
    const draft = manageDraftsRef.current[activeDomain] ?? emptyManageDraft();
    const paidNum = parseOptionalPositiveNum(draft.paidCny);
    const recvNum = parseOptionalPositiveNum(draft.receivedUsd);
    const effectiveRate =
      paidNum && recvNum
        ? Math.round((paidNum / recvNum) * 1000) / 1000
        : parseOptionalPositiveNum(draft.manualRateCny);
    const minTopupNum = parseOptionalNonNegNum(draft.minTopupCny);
    const effectiveStatus: StationManageStatus =
      draft.status || (paidNum != null ? "trial_topup" : "shortlisted");
    const statusMeta = getManageStatusMeta(effectiveStatus)!;
    const prevV = vault.find((v) => v.domain === activeDomain);

    appStore.upsertVault({
      ...(prevV ?? {
        domain: activeDomain,
        name: activeTab.name || activeDomain,
        baseUrl: `https://${activeDomain}`,
        apiKey: "",
        note: "",
        status: statusMeta.vaultStatus,
      }),
      status: statusMeta.vaultStatus,
      tag: statusMeta.vaultTag,
      balanceNote: recvNum != null ? `$${recvNum}` : prevV?.balanceNote,
      note: buildLocalStructuredNote(draft) || prevV?.note || "",
    });
    if (!draft.status) {
      patchManageDraft(activeDomain, { status: effectiveStatus });
    }

    if (isAdmin && draft.syncToProcurement) {
      const projectId = resolveEffectiveProjectId(activeDomain);
      const keyDraft = getDraft(activeDomain);
      const hasValidRate = effectiveRate != null && effectiveRate >= 0.05 && effectiveRate <= 20;
      setManageSaving(true);
      try {
        await upsertAdminProcurementDecision(adminSecret, projectId, activeDomain, {
          stage: statusMeta.procStage,
          verifiedRateCny: hasValidRate ? effectiveRate : null,
          syncLiveRateOverride: Boolean(hasValidRate),
          minTopupCny: minTopupNum,
          payMethods: draft.payMethods.length > 0 ? draft.payMethods.join(", ") : null,
          pilotBudgetCny: paidNum,
          contactOverride: draft.contact.trim() || null,
          adminNote: draft.note.trim() || null,
          groupOverride: keyDraft.groupName.trim() || activeTab.quoteContext?.groupName?.trim() || null,
          rawModelOverride: keyDraft.model.trim() || activeTab.quoteContext?.rawModel?.trim() || null,
        });
        qc.invalidateQueries({ queryKey: ["admin-procurement"] });
        qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
        if (hasValidRate) {
          qc.invalidateQueries({ queryKey: ["site-detail", activeDomain] });
          qc.invalidateQueries({ queryKey: ["market"] });
          qc.invalidateQueries({ queryKey: ["leaderboard"] });
        }
        setManageFeedbackByDomain((prev) => ({
          ...prev,
          [activeDomain]: {
            ok: true,
            text: `已保存并同步采购台${hasValidRate ? `（实付汇率 ¥${effectiveRate.toFixed(2)}=$1）` : ""}`,
          },
        }));
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "网络异常";
        setManageFeedbackByDomain((prev) => ({
          ...prev,
          [activeDomain]: { ok: false, text: `已存本机，云端同步失败：${errMsg}` },
        }));
      } finally {
        setManageSaving(false);
      }
      return;
    }

    setManageFeedbackByDomain((prev) => ({
      ...prev,
      [activeDomain]: {
        ok: true,
        text: `已保存到我的站库${effectiveRate != null ? `（实付汇率 ¥${effectiveRate.toFixed(2)}=$1）` : ""}`,
      },
    }));
  };

  const handleShareAnonIntel = () => {
    if (!activeDomain || activeTabUnresolved) return;
    const draft = manageDraftsRef.current[activeDomain] ?? emptyManageDraft();
    const paidNum = parseOptionalPositiveNum(draft.paidCny);
    const recvNum = parseOptionalPositiveNum(draft.receivedUsd);
    const effectiveRate =
      paidNum && recvNum
        ? Math.round((paidNum / recvNum) * 100) / 100
        : parseOptionalPositiveNum(draft.manualRateCny);
    const minTopupNum = parseOptionalNonNegNum(draft.minTopupCny);
    const safeNote = draft.note.trim();
    if (/sk-[A-Za-z0-9_-]{10,}/.test(safeNote)) {
      setShareFeedbackByDomain((prev) => ({
        ...prev,
        [activeDomain]: { ok: false, text: "备注中疑似包含 API Key，已拦截分享（请勿在备注中放密钥）" },
      }));
      return;
    }
    const topupActual = effectiveRate != null ? `¥${effectiveRate}=$1` : "";
    const minTopup = minTopupNum != null ? `¥${minTopupNum}起充` : "";
    if (!topupActual && !minTopup && draft.payMethods.length === 0 && !safeNote && !draft.attachedShot) {
      setShareFeedbackByDomain((prev) => ({
        ...prev,
        [activeDomain]: { ok: false, text: "请先填写汇率、起充、支付方式或体验备注后再分享" },
      }));
      return;
    }
    setShareFeedbackByDomain((prev) => ({ ...prev, [activeDomain]: null }));
    intelMut.mutate({
      domain: activeDomain,
      topupActual,
      minTopup,
      payments: draft.payMethods,
      notes: safeNote.slice(0, 400),
      screenshotWebp: draft.attachedShot,
      category: draft.attachedCat,
    });
  };

  const handleOpenActiveKeyTester = (overrideModel?: string, overrideGroup?: string) => {
    if (!activeTab) return;
    const d = getDraft(activeTab.domain);
    const ctx = activeTab.quoteContext;
    const unresolved = Boolean(
      activeTab.revealing || activeTab.domain.startsWith("rp_") || isMaskedDomain(activeTab.domain),
    );
    appStore.openKeyTester(
      activeTab.siteToken || activeTab.domain,
      activeTab.name,
      unresolved ? undefined : `https://${activeTab.domain}`,
      {
        model: overrideModel || ctx?.modelSlug || d.model || "gpt-6.3-astra",
        rawModel: (!overrideModel ? ctx?.rawModel : undefined) || undefined,
        group: overrideGroup || ctx?.groupName || d.groupName || undefined,
        protocol: ctx?.protocol || d.protocol,
      },
    );
  };

  const handleBatchTestOpenTabs = async () => {
    const withKeys = workspaceTabs.filter((t) => getDraft(t.domain).apiKey.trim().length > 0);
    if (withKeys.length === 0) {
      setSideTab("keys");
      setSidebarOpen(true);
      setWorkspaceNotice("当前同屏站点还没有填入 Key，请先在「账号与 Key」同步或粘贴后再批量测通");
      setTimeout(() => setWorkspaceNotice(null), 5000);
      return;
    }
    setSideTab("keys");
    setSidebarOpen(true);
    setBatchTesting(true);
    try {
      const results = await Promise.all(withKeys.map((t) => runSingleKeyTest(t)));
      const passCount = results.filter(Boolean).length;
      setWorkspaceNotice(`批量测通完成：${passCount}/${withKeys.length} 家连通正常`);
      setTimeout(() => setWorkspaceNotice(null), 5000);
    } finally {
      setBatchTesting(false);
    }
  };

  const copySnippet = async (id: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKeyId(id);
      setTimeout(() => setCopiedKeyId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      setWorkspaceNotice("浏览器拒绝访问剪贴板，请手动选中复制");
      setTimeout(() => setWorkspaceNotice(null), 3500);
    }
  };

  const st = siteDetail?.station;
  const dedupedPeers = useMemo(() => {
    const rawPeers = siteHistory?.peers ?? [];
    if (rawPeers.length === 0) return [];
    const seenNames = new Set<string>();
    const seenDomains = new Set<string>();
    const activeStName = (st?.name || "").trim().toLowerCase();
    const activeTabName = (activeTab?.name || "").trim().toLowerCase();
    if (activeStName) seenNames.add(activeStName);
    if (activeTabName) seenNames.add(activeTabName);
    if (activeDomain) seenDomains.add(activeDomain.toLowerCase());
    const out: typeof rawPeers = [];
    for (const p of rawPeers) {
      const normDom = (p.domain || "").trim().toLowerCase();
      const normName = (p.name || "").trim().toLowerCase();
      if (!normDom || seenDomains.has(normDom)) continue;
      if (normName && seenNames.has(normName)) continue;
      if (normName) seenNames.add(normName);
      seenDomains.add(normDom);
      out.push(p);
      if (out.length >= 3) break;
    }
    return out;
  }, [siteHistory?.peers, st?.name, activeTab?.name, activeDomain]);
  const activeTabUnresolved = Boolean(
    !activeTab || activeTab.revealing || activeTab.domain.startsWith("rp_") || isMaskedDomain(activeTab.domain),
  );
  const handoffDraft = keyDrafts[activeDomain];

  const siteLogs = monitorLog.filter((m) => m.domain === activeDomain).slice(0, 8);
  const siteLocalCaps = localCaptures.filter((c) => c.domain === activeDomain);
  const communityIntel = siteIntel?.items ?? [];

  const handleQuickAddSite = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = addDomainVal
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .toLowerCase();
    if (!cleaned || !cleaned.includes(".")) return;
    appStore.addWorkspaceTab(cleaned, cleaned, true);
    setAddDomainVal("");
    setAddDomainOpen(false);
  };

  const isTwoCol = !soloDomain && visibleTabs.length >= 2;
  const isTwoRow = !soloDomain && visibleTabs.length >= 3;
  const effectiveScale = viewportScale ?? 1;
  const splitStyle: CSSProperties = {
    ...(isTwoCol ? ({ "--ws-col": `calc(${colSplitPct}% - 4px)` } as CSSProperties) : {}),
    ...(isTwoRow ? ({ "--ws-row": `calc(${rowSplitPct}% - 4px)` } as CSSProperties) : {}),
  };

  const handleMobileHeaderAutofill = () => {
    if (!activeTab || activeTabUnresolved) return;
    if (!companionExtVersion) {
      setSideTab("keys");
      setSidebarOpen(true);
      return;
    }
    triggerLocalAutofillForTab(activeTab);
  };

  const handleMobileHeaderRealWindow = () => {
    if (!activeTab || activeTabUnresolved) return;
    const freshGo = activeTab.revealedAt && Date.now() - activeTab.revealedAt < 240_000;
    const url = (freshGo && activeTab.goUrl) || `https://${activeTab.domain}`;
    if (hasManagedWindow) {
      window.postMessage(
        {
          type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
          url: toAbsolutePublicUrl(url, activeTab.domain, ""),
          domain: activeTab.domain,
          left: 16,
          top: 40,
          width: Math.min(1040, Math.max(480, (window.screen.availWidth || 1040) - 40)),
          height: Math.min(820, Math.max(520, (window.screen.availHeight || 820) - 80)),
          forceNavigate: false,
        },
        window.location.origin,
      );
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      {isMinimizedDock ? (
        <div className="fixed inset-x-2.5 bottom-2.5 z-40 pb-safe sm:inset-x-auto sm:bottom-4 sm:right-4 sm:pb-0">
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-900 px-3.5 py-2 text-xs text-white shadow-2xl sm:justify-start dark:border-slate-700">
            <div className="flex min-w-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
              <span className="truncate font-bold">观察舱 · {workspaceTabs.length} 站运行中</span>
              <span className="hidden sm:inline max-w-[160px] truncate text-slate-300">
                ({workspaceTabs.map((t) => t.name).join(" / ")})
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => appStore.restoreWorkspace()}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 font-bold text-white hover:bg-blue-500"
              >
                <Maximize2 className="h-3 w-3" /> 展开观察
              </button>
              <button
                type="button"
                onClick={() => appStore.closeAllWorkspace()}
                title="关闭全部观察站"
                className="rounded-md p-1 text-slate-400 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {!isWorkspaceActive && workspaceNotice ? (
        <div className="fixed inset-x-3 top-14 z-50 flex max-w-md items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-semibold text-blue-800 shadow-lg sm:inset-x-auto sm:top-16 sm:right-4 dark:border-blue-900 dark:bg-slate-900 dark:text-blue-200">
          <span>{workspaceNotice}</span>
          <button type="button" onClick={() => setWorkspaceNotice(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {isWorkspaceActive && activeTab ? (
        <>
      {/* Drag shield so cross-origin iframes never swallow mousemove/mouseup while resizing */}
      {dragging && (
        <div
          className={`fixed inset-0 z-[60] ${dragging === "row" ? "cursor-row-resize" : "cursor-col-resize"}`}
        />
      )}
      {/* Solid scrim (NO backdrop-blur over iframes -> eliminates Windows Chrome compositor lag!) */}
      <div
        className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 ${
          isFullscreen ? "p-0" : "p-0 md:p-2.5"
        }`}
      >
        <div
          ref={modalBoxRef}
          className={`flex flex-col overflow-hidden bg-slate-100 shadow-2xl dark:bg-slate-950 ${
            isFullscreen
              ? "h-[100dvh] w-screen max-w-none rounded-none border-0"
              : "h-[100dvh] w-screen rounded-none border-0 md:h-[95vh] md:w-full md:max-w-[1680px] md:rounded-2xl md:border md:border-slate-200 dark:md:border-slate-800"
          }`}
        >
          {/* Top Multi-Site Workspace Chrome */}
          <div className="flex flex-nowrap md:flex-wrap items-center justify-between gap-x-1.5 md:gap-x-2 gap-y-1.5 border-b border-slate-200 bg-white px-2.5 md:px-3 py-1.5 md:py-2 dark:border-slate-800 dark:bg-slate-900">
            {/* Multi-Site Tabs */}
            <div className="rp-no-scrollbar flex min-w-0 md:min-w-[160px] flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto">
              {workspaceTabs.map((t) => {
                const isAct = t.domain === activeTab.domain;
                return (
                  <div
                    key={t.domain}
                    className={`group flex shrink-0 items-center gap-1.5 rounded-lg border px-2 md:px-2.5 py-1 text-xs font-semibold transition-colors ${
                      isAct
                        ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/70 dark:text-blue-200"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => appStore.focusWorkspaceTab(t.domain)}
                      className="flex items-center gap-1.5 max-w-[100px] sm:max-w-[124px]"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          t.paused
                            ? "bg-slate-400"
                            : t.revealing
                              ? "bg-blue-500 animate-pulse"
                              : t.revealError
                                ? "bg-rose-500"
                                : t.domain.startsWith("rp_") || isMaskedDomain(t.domain)
                                  ? "bg-amber-500"
                                  : "bg-emerald-500"
                        }`}
                      />
                      <span className="truncate">{t.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => appStore.removeWorkspaceTab(t.domain)}
                      className="text-slate-400 hover:text-rose-600"
                      aria-label={`关闭 ${t.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}

              {workspaceTabs.length < 6 &&
                (addDomainOpen ? (
                  <form onSubmit={handleQuickAddSite} className="hidden md:flex items-center gap-1 shrink-0">
                    <input
                      type="text"
                      autoFocus
                      value={addDomainVal}
                      onChange={(e) => setAddDomainVal(e.target.value)}
                      placeholder="输入域名如 dmxapi.com"
                      className="w-36 rounded-lg border border-blue-400 bg-white px-2 py-1 text-xs focus:outline-none dark:bg-slate-800"
                    />
                    <button type="submit" className="whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-2 py-1 text-xs font-bold text-white">
                      添加
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddDomainOpen(false)}
                      className="shrink-0 rounded-lg p-1 text-slate-400 hover:text-slate-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddDomainOpen(true)}
                    className="hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700"
                  >
                    <Plus className="h-3.5 w-3.5" /> 加站同屏
                  </button>
                ))}
            </div>

            {/* Layout & Global Workspace Controls (Mobile: clean single-row action set; Desktop: full controls) */}
            <div className="flex shrink-0 flex-nowrap md:flex-wrap items-center gap-1 md:gap-1.5">
              {/* Mobile Quick Autofill / Vault Credentials */}
              <button
                type="button"
                disabled={activeTabUnresolved}
                onClick={handleMobileHeaderAutofill}
                title="一键填表或打开本站账密"
                className="inline-flex md:hidden min-h-[32px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg bg-emerald-600 px-2 py-1 text-[11.5px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                填表
              </button>

              {/* Companion Extension Status Badge */}
              <button
                type="button"
                onClick={() => appStore.setExtInstallModalOpen(true)}
                title={
                  companionExtVersion
                    ? hasManagedWindow
                      ? `4 窗伴侣插件 v${companionExtVersion} 已连接：按标签页动态防拒连 + 伴侣真窗 + 一键本地填表`
                      : `4 窗伴侣插件 v${companionExtVersion} 已连接（建议升级 v1.2.0 修复跨域名跳转拒连、开启伴侣真窗与内置更新检测）`
                    : "安装 4 窗伴侣插件 v1.2.0，全站站内直开防拒连 + 伴侣真窗原生登录与一键填表"
                }
                className={
                  companionExtVersion
                    ? "hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300"
                }
              >
                {companionExtVersion ? `⚡ 伴侣已连 v${companionExtVersion}` : "⚡ 装4窗伴侣"}
              </button>

              {isLegacyCompanion && (
                <button
                  type="button"
                  onClick={() => appStore.setExtInstallModalOpen(true)}
                  title="v1.0.0 在站点跨域名跳转（如 vsllm.com → vsllm.cc）时可能被 Chrome 拦截，点击升级 v1.1.0 彻底修复并解锁伴侣真窗"
                  className="hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-extrabold text-amber-800 shadow-xs hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/70 dark:text-amber-200 dark:hover:bg-amber-900/70"
                >
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>升级伴侣 v1.2.0（修跳转与防掉登录）</span>
                </button>
              )}

              {hasManagedWindow && activeTab && !activeTabUnresolved && (
                <button
                  type="button"
                  onClick={() => {
                    const url = `https://${activeTab.domain}`;
                    window.postMessage(
                      {
                        type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
                        url,
                        domain: activeTab.domain,
                        left: 16,
                        top: 40,
                        width: Math.min(1040, Math.max(680, (window.screen.availWidth || 1440) - 420)),
                        height: Math.min(820, Math.max(580, (window.screen.availHeight || 900) - 90)),
                        forceNavigate: false,
                      },
                      window.location.origin,
                    );
                  }}
                  title="在独立窗口登录当前站点（遇第三方登录或人机验证时使用，登录后仍会自动回填 Key）"
                  className="hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>真窗登录</span>
                </button>
              )}

              <div className="hidden md:inline-flex shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-800">
                {(
                  [
                    ["single", "单站", Square],
                    ["split2", "2分屏", Columns2],
                    ["grid4", "4同屏", Grid2x2],
                  ] as Array<[WorkspaceLayout, string, typeof Square]>
                ).map(([mode, lbl, Icon]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setSoloDomain(null);
                      appStore.setWorkspaceLayout(mode);
                    }}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-semibold ${
                      workspaceLayout === mode
                        ? "bg-blue-600 text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Icon className="h-3 w-3" /> {lbl}
                  </button>
                ))}
              </div>

              {/* Virtual Resolution / Zoom Control */}
              <div ref={scaleMenuRef} className="relative hidden md:inline-flex shrink-0 items-center rounded-lg border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => updateViewportScale(effectiveScale - 0.1)}
                  disabled={effectiveScale <= 0.45}
                  title="缩小画面以模拟更大桌面分辨率"
                  className="px-1.5 py-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setScaleMenuOpen((v) => !v)}
                  title="调整子窗缩放与虚拟桌面分辨率（4同屏推荐 65%–75%）"
                  className="inline-flex items-center gap-0.5 whitespace-nowrap px-1.5 py-1 font-mono text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  {Math.round(effectiveScale * 100)}%
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </button>
                <button
                  type="button"
                  onClick={() => updateViewportScale(effectiveScale + 0.1)}
                  disabled={effectiveScale >= 1}
                  title="放大画面（最高 100% 原尺寸）"
                  className="px-1.5 py-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                {scaleMenuOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1.5 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-900">
                    <div className="px-2 py-1 text-[10.5px] font-semibold text-slate-400">
                      小窗分辨率 / 缩放比例
                    </div>
                    {SCALE_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => {
                          updateViewportScale(p.value);
                          setScaleMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left ${
                          Math.abs(effectiveScale - p.value) < 0.02
                            ? "bg-blue-50 font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                            : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                        }`}
                      >
                        <span className="font-mono">{p.label}</span>
                        <span className="text-[11px] text-slate-400">{p.hint}</span>
                      </button>
                    ))}
                    {(colSplitPct !== 50 || rowSplitPct !== 50 || sidebarWidth !== 340 || viewportScale !== null) && (
                      <button
                        type="button"
                        onClick={() => {
                          setColSplitPct(50);
                          setRowSplitPct(50);
                          setSidebarWidth(340);
                          setViewportScale(null);
                          try {
                            localStorage.removeItem("rc_v2_ws_scale");
                            localStorage.removeItem("rc_v2_ws_sidebar_w");
                          } catch {
                            // ignore
                          }
                          setScaleMenuOpen(false);
                        }}
                        className="mt-1 flex w-full items-center gap-1.5 border-t border-slate-100 px-2 py-1.5 text-left text-[11px] font-semibold text-slate-500 hover:text-blue-600 dark:border-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" /> 复位缩放与分屏比例
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Fullscreen & Sidebar Visibility Toggles */}
              <div className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setIsFullscreen((v) => !v)}
                  title={isFullscreen ? "退出全屏" : "铺满全屏放大窗口"}
                  className={`hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold transition-colors ${
                    isFullscreen
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                  <span className="hidden xl:inline">{isFullscreen ? "还原" : "全屏"}</span>
                </button>
                <span className="hidden md:block h-4 w-px bg-slate-200 dark:bg-slate-700" />
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  title={sidebarOpen ? "收起右侧管理栏" : "展开右侧管理栏"}
                  className={`inline-flex min-h-[32px] md:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-[11.5px] md:text-xs font-semibold transition-colors ${
                    sidebarOpen
                      ? "bg-blue-50 text-blue-700 md:bg-transparent md:text-slate-600 md:hover:bg-slate-100 dark:bg-blue-950/60 dark:text-blue-300 md:dark:bg-transparent md:dark:text-slate-300 md:dark:hover:bg-slate-700"
                      : "text-slate-700 md:bg-blue-50 md:text-blue-700 hover:bg-slate-100 dark:text-slate-200 md:dark:bg-blue-950/60 md:dark:text-blue-300"
                  }`}
                >
                  {sidebarOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
                  <span className="md:hidden">{sidebarOpen ? "返回网页" : "管理/Key"}</span>
                  <span className="hidden xl:inline">{sidebarOpen ? "藏侧栏" : "开侧栏"}</span>
                </button>
              </div>

              {/* Mobile Quick Real Window Open */}
              <button
                type="button"
                disabled={activeTabUnresolved}
                onClick={handleMobileHeaderRealWindow}
                title="在新标签页原生打开当前站点"
                className="inline-flex md:hidden min-h-[32px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg bg-blue-600 px-2 py-1 text-[11.5px] font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <ExternalLink className="h-3 w-3" />
                <span>真窗</span>
              </button>

              <div ref={moreMenuRef} className="relative hidden md:block shrink-0">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  更多 <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
                {moreMenuOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleOpenActiveKeyTester();
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Zap className="h-3.5 w-3.5 text-amber-500" /> 深度测当前 Key
                    </button>
                    <button
                      type="button"
                      disabled={batchTesting}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void handleBatchTestOpenTabs();
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {batchTesting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      批量测 Key（{workspaceTabs.filter((t) => getDraft(t.domain).apiKey.trim().length > 0).length}）
                    </button>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleRealWorkbenchCapture();
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950/50"
                    >
                      <Camera className="h-3.5 w-3.5 text-blue-600" /> 实机截图
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setCaptureOpen(true);
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/50"
                    >
                      <Camera className="h-3.5 w-3.5" /> 脱敏截图
                    </button>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setSoloDomain(null);
                        appStore.setWorkspaceLayout(workspaceTabs.length <= 2 ? "split2" : "grid4");
                        setSidebarOpen(true);
                        setSideTab("keys");
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Grid2x2 className="h-3.5 w-3.5 text-slate-500" /> 站内同屏 + 右侧 Key 管理
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleTilePopups("");
                      }}
                      title="在屏幕左侧平铺独立窗口，右侧留出空间显示管理栏"
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <LayoutPanelLeft className="h-3.5 w-3.5 text-slate-500" /> 外部真窗平铺
                    </button>
                  </div>
                )}
              </div>

              <div className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => appStore.minimizeWorkspace()}
                  title="最小化到右下角继续挑选更多站点"
                  className="hidden md:inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Minimize2 className="h-3.5 w-3.5" /> 收起
                </button>
                <span className="hidden md:block h-4 w-px bg-slate-200 dark:bg-slate-700" />
                <button
                  type="button"
                  onClick={() => appStore.closeAllWorkspace()}
                  title="关闭全部观察窗口"
                  aria-label="关闭观察舱"
                  className="inline-flex min-h-[32px] min-w-[32px] md:min-h-0 md:min-w-0 shrink-0 items-center justify-center px-2 py-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-300 dark:hover:bg-rose-950/40"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Main Split: Left Multi-Site Grid + Resizable Handle + Collapsible Smart Sidebar */}
          <div
            className={`relative grid flex-1 min-h-0 grid-cols-1 ${
              sidebarOpen
                ? "md:[grid-template-columns:minmax(0,1fr)_320px] lg:[grid-template-columns:minmax(0,1fr)_6px_var(--ws-side)]"
                : ""
            }`}
            style={sidebarOpen ? ({ "--ws-side": `${sidebarWidth}px` } as CSSProperties) : undefined}
          >
            {/* Left Live Observation Deck */}
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-1.5 md:p-2 md:overflow-hidden">
              {workspaceNotice && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                  <span>{workspaceNotice}</span>
                  <button type="button" onClick={() => setWorkspaceNotice(null)} className="shrink-0 opacity-70 hover:opacity-100">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div
                ref={gridBoxRef}
                style={splitStyle}
                className={`relative grid flex-1 min-h-0 gap-2 ${
                  soloDomain || visibleTabs.length === 1
                    ? "grid-cols-1 grid-rows-1"
                    : visibleTabs.length === 2
                      ? "grid-cols-1 md:[grid-template-columns:var(--ws-col)_minmax(0,1fr)] grid-rows-1"
                      : "grid-cols-1 md:[grid-template-columns:var(--ws-col)_minmax(0,1fr)] md:[grid-template-rows:var(--ws-row)_minmax(0,1fr)]"
                }`}
              >
                {visibleTabs.map((t) => {
                  const savedEntry = vault.find((v) => v.domain === t.domain);
                  const isDetached = savedEntry?.detachUnified === true;
                  const draft = keyDrafts[t.domain];
                  const resolvedEmail = (
                    draft?.accountEmail?.trim() ||
                    (isDetached
                      ? savedEntry?.accountEmail || savedEntry?.accountUsername || ""
                      : savedEntry?.accountEmail ||
                        savedEntry?.accountUsername ||
                        unifiedProfile.email ||
                        unifiedProfile.username ||
                        "")
                  ).trim();
                  const resolvedUsername = (
                    isDetached
                      ? savedEntry?.accountUsername || ""
                      : savedEntry?.accountUsername || unifiedProfile.username || ""
                  ).trim();
                  const resolvedPwd = (
                    isDetached
                      ? savedEntry?.accountSecret || ""
                      : savedEntry?.accountSecret ||
                        (!t.revealing && !t.domain.startsWith("rp_") && !isMaskedDomain(t.domain)
                          ? resolveManagedSitePassword(unifiedProfile, t.domain)
                          : "") ||
                        ""
                  ).trim();
                  const isSolo = soloDomain === t.domain;
                  return (
                    <SiteViewport
                      key={t.domain}
                      tab={t}
                      active={t.domain === activeTab.domain}
                      compact={visibleTabs.length > 1 && !isSolo}
                      scale={effectiveScale}
                      hidden={Boolean(soloDomain && !isSolo)}
                      canSolo={visibleTabs.length > 1}
                      isSolo={isSolo}
                      onToggleSolo={() => setSoloDomain((cur) => (cur === t.domain ? null : t.domain))}
                      vaultEntry={savedEntry}
                      resolvedEmail={resolvedEmail}
                      resolvedUsername={resolvedUsername}
                      resolvedPwd={resolvedPwd}
                      companionExtVersion={companionExtVersion}
                      acctSync={acctSyncByDomain[t.domain]}
                      selectedGroup={
                        draft?.groupName ||
                        t.quoteContext?.groupName ||
                        acctSyncByDomain[t.domain]?.defaultGroup ||
                        savedEntry?.usableGroups?.[0]?.name ||
                        ""
                      }
                      syncingAccount={Boolean(syncingDomains[t.domain])}
                      creatingToken={Boolean(creatingTokenDomains[t.domain])}
                      onSelectGroup={(group) => updateDraft(t.domain, { groupName: group })}
                      onSyncAccount={() => triggerSyncAccount(t)}
                      onQuickCreateToken={(group) => triggerCreateToken(t, group)}
                      onFrameLoaded={() => triggerSilentAccountProbe(t)}
                      onOpenExtModal={() => appStore.setExtInstallModalOpen(true)}
                      onAutofillNotify={(msg) => {
                        setWorkspaceNotice(msg);
                        setTimeout(() => setWorkspaceNotice((cur) => (cur === msg ? null : cur)), 4500);
                      }}
                      onFocus={() => appStore.focusWorkspaceTab(t.domain)}
                      onCapture={() => {
                        appStore.focusWorkspaceTab(t.domain);
                        setCaptureOpen(true);
                      }}
                      navRequest={paneNavRequests[t.domain] ?? null}
                    />
                  );
                })}

                {/* Draggable Vertical Column Split Handle */}
                {isTwoCol && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    title="左右拖动调整分屏宽度（双击恢复 50/50）"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setDragging("col");
                    }}
                    onDoubleClick={() => setColSplitPct(50)}
                    style={{ left: `calc(${colSplitPct}% - 4px)` }}
                    className="group absolute inset-y-0 z-20 hidden w-2 cursor-col-resize items-center justify-center md:flex"
                  >
                    <span className="h-12 w-1 rounded-full bg-slate-300/80 transition-colors group-hover:bg-blue-500 dark:bg-slate-700" />
                  </div>
                )}

                {/* Draggable Horizontal Row Split Handle */}
                {isTwoRow && (
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    title="上下拖动调整分屏高度（双击恢复 50/50）"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setDragging("row");
                    }}
                    onDoubleClick={() => setRowSplitPct(50)}
                    style={{ top: `calc(${rowSplitPct}% - 4px)` }}
                    className="group absolute inset-x-0 z-20 hidden h-2 cursor-row-resize items-center justify-center md:flex"
                  >
                    <span className="h-1 w-12 rounded-full bg-slate-300/80 transition-colors group-hover:bg-blue-500 dark:bg-slate-700" />
                  </div>
                )}
              </div>
            </div>

            {/* Draggable Sidebar Resize Bar */}
            {sidebarOpen && (
              <div
                role="separator"
                aria-orientation="vertical"
                title="左右拖动调整侧边栏宽度（双击恢复默认）"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDragging("sidebar");
                }}
                onDoubleClick={() => {
                  setSidebarWidth(340);
                  try {
                    localStorage.setItem("rc_v2_ws_sidebar_w", "340");
                  } catch {
                    // ignore
                  }
                }}
                className="group hidden cursor-col-resize items-center justify-center bg-slate-200/70 transition-colors hover:bg-blue-500/70 lg:flex dark:bg-slate-800"
              >
                <span className="h-10 w-0.5 rounded-full bg-slate-400/70 group-hover:bg-white" />
              </div>
            )}

            {/* Right Management Sidebar: 站点管理 | 账号与 Key */}
            {sidebarOpen && (() => {
              const activeSavedEntry = activeDomain ? vault.find((v) => v.domain === activeDomain) : undefined;
              const activeSavedKeysCount = activeSavedEntry?.keys?.length ?? (activeSavedEntry?.apiKey ? 1 : 0);
              return (
            <aside className="absolute inset-0 z-20 flex min-h-0 flex-col bg-white md:static md:z-auto md:w-[320px] md:border-l md:border-slate-200 lg:w-auto lg:border-l-0 dark:bg-slate-900 dark:md:border-slate-800">
              {/* Mobile Overlay Return Bar */}
              <div className="flex md:hidden shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600" />
                  <span className="truncate text-xs font-bold text-slate-900 dark:text-white">
                    {activeTab.name} · 站点管理
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
                >
                  返回网页
                </button>
              </div>
              {canQueryActiveSite && handoffDraft?.showHandoff && isValidSkApiKey(handoffDraft.apiKey) && (() => {
                const apiKey = handoffDraft.apiKey.trim();
                const saved = vault.find((v) => v.domain === activeDomain);
                const { model, groupName, protocol } = resolveKeyContext(
                  activeTab.quoteContext,
                  handoffDraft,
                  saved,
                  apiKey,
                  handoffDraft.groupName,
                );
                const isPrimary = activeManageDraft.status === "live_prod" || saved?.tag === "主力";
                const testing = Boolean(testingDomains[activeDomain]);
                return (
                  <section
                    aria-label="已捕获 Key 快捷操作"
                    className="shrink-0 border-b border-emerald-200/80 bg-emerald-50/55 px-3 py-2 text-[11px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/25 dark:text-emerald-200"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-bold text-emerald-800 dark:text-emerald-300">已填入 Key</span>
                      <span
                        className="min-w-0 flex-1 truncate text-slate-600 dark:text-slate-300"
                        title={`${activeTab.name} · ${model}${groupName ? ` · ${groupName}` : ""}`}
                      >
                        {activeTab.name} · {model}
                        {groupName ? ` · ${groupName}` : ""}
                      </span>
                      <button
                        type="button"
                        aria-label="关闭提示条"
                        onClick={() => updateDraft(activeDomain, { showHandoff: false })}
                        className="shrink-0 rounded p-0.5 text-emerald-700/70 hover:bg-emerald-100 hover:text-emerald-900 dark:hover:bg-emerald-900/50"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                    <div className="mt-1.5 grid grid-cols-3 gap-1.5 font-semibold">
                      <button
                        type="button"
                        disabled={testing}
                        onClick={() => void runSingleKeyTest(activeTab, { model, groupName, protocol })}
                        className="min-w-0 truncate rounded-md bg-emerald-700 px-2 py-1 text-center text-white hover:bg-emerald-800 disabled:opacity-60"
                      >
                        {testing ? "测通中…" : "测通"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          appStore.openConfigGenerator({
                            name: activeTab.name,
                            baseUrl: `https://${activeTab.domain}`,
                            apiKey,
                            model,
                            rawModel: model,
                            group: groupName,
                            protocol,
                          })
                        }
                        className="min-w-0 truncate rounded-md border border-emerald-300/80 bg-white px-2 py-1 text-center text-emerald-800 hover:bg-emerald-100/70 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-200"
                      >
                        配客户端
                      </button>
                      <button
                        type="button"
                        disabled={isPrimary || manageSaving}
                        onClick={() => {
                          saveWorkspaceKey(activeDomain, activeTab.name, {
                            label: groupName ? `${groupName} Key` : "主力 Key",
                            apiKey,
                            model,
                            groupName,
                            protocol,
                          });
                          void handleQuickStatusClick("live_prod");
                        }}
                        className="min-w-0 truncate rounded-md border border-emerald-300/80 bg-white px-2 py-1 text-center text-emerald-800 enabled:hover:bg-emerald-100/70 disabled:bg-emerald-100/60 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-200"
                      >
                        {isPrimary ? "已主力" : "设为主力"}
                      </button>
                    </div>
                  </section>
                );
              })()}
              {/* Sidebar 2-Tab Navigation */}
              <div className="shrink-0 border-b border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
                <Tabs value={sideTab} onValueChange={(v) => setSideTab(v as "manage" | "keys")}>
                  <TabsList className="grid h-8 w-full grid-cols-2">
                    <TabsTrigger value="manage" className="gap-1.5 px-2 py-1 text-xs font-semibold">
                      <ClipboardList className="size-3.5" />
                      站点管理
                    </TabsTrigger>
                    <TabsTrigger value="keys" className="gap-1.5 px-2 py-1 text-xs font-semibold">
                      <KeyRound className="size-3.5" />
                      账号与 Key
                      {activeSavedKeysCount > 0 && (
                        <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-100 px-1 text-[10px] font-bold text-emerald-700 tnum dark:bg-emerald-950 dark:text-emerald-300">
                          {activeSavedKeysCount}
                        </span>
                      )}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="flex-1 overflow-y-auto px-3.5 py-3">
                {/* TAB 1: 站点管理 — Flat, hairline-separated 3-section Supplier Management Panel */}
                {sideTab === "manage" && (() => {
                  const ctx = activeTab.quoteContext;
                  const draft = getDraft(activeDomain);
                  const liveSync = acctSyncByDomain[activeDomain];
                  const savedKeys = Array.isArray(activeSavedEntry?.keys) ? activeSavedEntry.keys : [];
                  const syncedGroups =
                    liveSync && liveSync.groups.length > 0
                      ? liveSync.groups
                      : Array.isArray(activeSavedEntry?.usableGroups)
                        ? activeSavedEntry.usableGroups
                        : [];
                  const liveBalanceLabel =
                    (liveSync?.balanceText || "").trim() ||
                    (typeof liveSync?.balance === "number" && Number.isFinite(liveSync.balance)
                      ? `$${liveSync.balance.toFixed(2)}`
                      : "") ||
                    (activeSavedEntry?.balanceNote || "").trim();
                  const liveBalNumericStr = parsePositiveNumberString(liveSync?.balance ?? liveBalanceLabel);
                  const statusMeta = getManageStatusMeta(activeManageDraft.status);
                  const paidNum = parseOptionalPositiveNum(activeManageDraft.paidCny);
                  const recvNum = parseOptionalPositiveNum(activeManageDraft.receivedUsd);
                  const computedRate = paidNum && recvNum ? paidNum / recvNum : null;
                  const manageFeedback = manageFeedbackByDomain[activeDomain];
                  const shareFeedback = shareFeedbackByDomain[activeDomain];
                  const grabbing = Boolean(syncingDomains[activeDomain] || inspectBusy);

                  // Build clean project options for admin procurement sync
                  const projectOptions: Array<{ id: string; label: string }> = [];
                  const seenProj = new Set<string>();
                  for (const p of procWorkspace?.projects ?? []) {
                    if (!p.id || seenProj.has(p.id)) continue;
                    seenProj.add(p.id);
                    projectOptions.push({ id: p.id, label: p.title || p.modelSlug || p.id });
                  }
                  for (const preset of FLAGSHIP_PROJECT_PRESETS) {
                    if (seenProj.has(preset.slug)) continue;
                    seenProj.add(preset.slug);
                    projectOptions.push({ id: preset.slug, label: preset.label });
                  }
                  const currentProjectId = activeManageDraft.projectId.trim() || resolveEffectiveProjectId(activeDomain);
                  const isKnownProject = projectOptions.some((opt) => opt.id === currentProjectId);

                  const selectedModel = ctx?.rawModel || ctx?.modelSlug || draft.model || "gpt-6.3-astra";
                  const selectedGroup = ctx?.groupName || draft.groupName || "default";
                  const communityCount = communityIntel.length + siteLocalCaps.length;
                  const hasAssetRow = Boolean(liveBalanceLabel || savedKeys.length > 0 || syncedGroups.length > 0);

                  return (
                    <div className="text-xs">
                      {/* Top Live Asset Summary + One-Click Auto-Grab */}
                      <div className="border-b border-slate-200/80 pb-3 dark:border-slate-800">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-sm font-bold text-slate-900 dark:text-white">
                              {activeTab.name}
                            </span>
                            {statusMeta && (
                              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${statusMeta.badgeCls}`}>
                                {statusMeta.emoji} {statusMeta.shortLabel}
                              </span>
                            )}
                          </div>
                          {!activeTabUnresolved && (
                            <Link
                              href={`/site/${encodeURIComponent(activeDomain)}`}
                              onClick={() => appStore.minimizeWorkspace()}
                              className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              详情 →
                            </Link>
                          )}
                        </div>

                        {hasAssetRow && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600 tnum dark:text-slate-300">
                            {liveBalanceLabel && (
                              <span>
                                站内余额 <strong className="font-mono text-emerald-700 dark:text-emerald-400">{liveBalanceLabel}</strong>
                              </span>
                            )}
                            {savedKeys.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setSideTab("keys")}
                                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                              >
                                已存 {savedKeys.length} 把 Key
                              </button>
                            )}
                            {syncedGroups.length > 0 && <span>可选 {syncedGroups.length} 组</span>}
                          </div>
                        )}

                        {!activeTabUnresolved && (
                          <button
                            type="button"
                            disabled={grabbing}
                            onClick={() => triggerAutoGrabFromSite(activeTab)}
                            className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/75 px-3 py-1.5 text-[11.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-950/70"
                          >
                            {grabbing ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Zap className="size-3.5" />
                            )}
                            <span>{grabbing ? "正在读取左侧站内数据…" : "⚡ 从左侧自动抓取并填入"}</span>
                          </button>
                        )}

                        {activeManageDraft.autoFilledFrom.length > 0 && (
                          <p className="mt-1.5 text-[10.5px] text-emerald-700 dark:text-emerald-400">
                            已自动填入：{activeManageDraft.autoFilledFrom.join("、")}
                          </p>
                        )}
                      </div>

                      {/* Section 1: 一键定性（我的站库 / 采购状态） */}
                      <section className="border-b border-slate-200/80 py-3 dark:border-slate-800">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">1. 一键定性</h3>
                          <span className="text-[10.5px] text-slate-400">
                            {isAdmin && activeManageDraft.syncToProcurement ? "同步站库与采购台" : "保存到我的站库"}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {MANAGE_STATUS_OPTIONS.map((opt) => {
                            const selected = activeManageDraft.status === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={manageSaving}
                                onClick={() => void handleQuickStatusClick(opt.id)}
                                className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11.5px] font-semibold transition-colors disabled:opacity-60 ${
                                  selected
                                    ? opt.activeCls
                                    : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                                }`}
                              >
                                <span>{opt.emoji}</span>
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>

                        {isAdmin && (
                          <div className="mt-2.5 space-y-1.5">
                            <div className="flex items-center gap-2">
                              <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={activeManageDraft.syncToProcurement}
                                  onChange={(e) =>
                                    patchManageDraft(activeDomain, { syncToProcurement: e.target.checked })
                                  }
                                  className="h-3.5 w-3.5 rounded border-slate-300 accent-blue-600"
                                />
                                <span>关联采购项目</span>
                              </label>
                              {activeManageDraft.syncToProcurement && (
                                <select
                                  aria-label="选择关联采购项目"
                                  value={customProjectMode || !isKnownProject ? "__custom__" : currentProjectId}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === "__custom__") {
                                      setCustomProjectMode(true);
                                    } else {
                                      setCustomProjectMode(false);
                                      patchManageDraft(activeDomain, { projectId: val }, ["projectId"]);
                                    }
                                  }}
                                  className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                >
                                  {projectOptions.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                      {opt.label}
                                    </option>
                                  ))}
                                  <option value="__custom__">自定义项目标识…</option>
                                </select>
                              )}
                            </div>
                            {activeManageDraft.syncToProcurement && (customProjectMode || !isKnownProject) && (
                              <input
                                type="text"
                                value={activeManageDraft.projectId}
                                onChange={(e) =>
                                  patchManageDraft(activeDomain, { projectId: e.target.value }, ["projectId"])
                                }
                                placeholder="输入项目标识，如 gpt-6.3-astra"
                                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                              />
                            )}
                          </div>
                        )}
                      </section>

                      {/* Section 2: 实充与商务记录 */}
                      <section className="space-y-2.5 border-b border-slate-200/80 py-3 dark:border-slate-800">
                        <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">2. 实充与商务记录</h3>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              实付人民币 (¥)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              value={activeManageDraft.paidCny}
                              onChange={(e) =>
                                patchManageDraft(activeDomain, { paidCny: e.target.value }, ["paidCny"])
                              }
                              placeholder="如 10"
                              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tnum focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                实到账额度 ($)
                              </label>
                              {liveBalNumericStr && liveBalNumericStr !== activeManageDraft.receivedUsd && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    patchManageDraft(activeDomain, { receivedUsd: liveBalNumericStr }, ["receivedUsd"])
                                  }
                                  className="text-[10px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                                >
                                  填 ${liveBalNumericStr}
                                </button>
                              )}
                            </div>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              value={activeManageDraft.receivedUsd}
                              onChange={(e) =>
                                patchManageDraft(activeDomain, { receivedUsd: e.target.value }, ["receivedUsd"])
                              }
                              placeholder="如 10"
                              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tnum focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                        </div>

                        {computedRate != null ? (
                          <div className="flex items-center justify-between rounded-md bg-emerald-50 px-2.5 py-1.5 text-[11.5px] font-semibold text-emerald-800 tnum dark:bg-emerald-950/50 dark:text-emerald-300">
                            <span>实付汇率：¥{computedRate.toFixed(2)} = $1</span>
                            <span className="text-[10.5px] font-normal opacity-80">自动换算</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <label className="shrink-0 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              实付汇率 (¥/$1)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0.05"
                              max="20"
                              step="any"
                              value={activeManageDraft.manualRateCny}
                              onChange={(e) =>
                                patchManageDraft(activeDomain, { manualRateCny: e.target.value }, ["manualRateCny"])
                              }
                              placeholder="填金额自动算，或直接填如 1.00"
                              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11.5px] tnum focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                        )}

                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            最低起充 (¥)
                          </label>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {MIN_TOPUP_QUICK.map((amt) => {
                              const str = String(amt);
                              const activeAmt = activeManageDraft.minTopupCny === str;
                              return (
                                <button
                                  key={amt}
                                  type="button"
                                  onClick={() =>
                                    patchManageDraft(
                                      activeDomain,
                                      { minTopupCny: activeAmt ? "" : str },
                                      ["minTopupCny"],
                                    )
                                  }
                                  className={`rounded-md border px-2 py-1 text-[11px] font-semibold tnum transition-colors ${
                                    activeAmt
                                      ? "border-slate-900 bg-slate-900 text-white dark:border-blue-500 dark:bg-blue-600"
                                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  }`}
                                >
                                  ¥{amt}
                                </button>
                              );
                            })}
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              value={activeManageDraft.minTopupCny}
                              onChange={(e) =>
                                patchManageDraft(activeDomain, { minTopupCny: e.target.value }, ["minTopupCny"])
                              }
                              placeholder="其他金额"
                              className="w-20 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] tnum focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            实测支付方式
                          </label>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {MANAGE_PAY_OPTIONS.map((pay) => {
                              const on = activeManageDraft.payMethods.includes(pay);
                              return (
                                <button
                                  key={pay}
                                  type="button"
                                  onClick={() => {
                                    const nextPay = on
                                      ? activeManageDraft.payMethods.filter((x) => x !== pay)
                                      : [...activeManageDraft.payMethods, pay];
                                    patchManageDraft(activeDomain, { payMethods: nextPay }, ["payMethods"]);
                                  }}
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                                    on
                                      ? "border-emerald-600 bg-emerald-600 text-white"
                                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  }`}
                                >
                                  {pay}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            站长联系
                          </label>
                          <input
                            type="text"
                            value={activeManageDraft.contact}
                            onChange={(e) =>
                              patchManageDraft(activeDomain, { contact: e.target.value }, ["contact"])
                            }
                            placeholder="微信 / QQ群 / TG，方便后续谈大额折扣"
                            className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            备注
                          </label>
                          <textarea
                            rows={2}
                            maxLength={400}
                            value={activeManageDraft.note}
                            onChange={(e) =>
                              patchManageDraft(activeDomain, { note: e.target.value }, ["note"])
                            }
                            placeholder="如：已充 $10，GPT-6.3 不降智，晚高峰稳"
                            className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                          />
                        </div>

                        {activeManageDraft.attachedShot && (
                          <div className="relative overflow-hidden rounded-md border border-emerald-200 bg-slate-950">
                            <img
                              src={activeManageDraft.attachedShot}
                              alt="脱敏截图预览"
                              className="max-h-28 w-full object-contain"
                            />
                            <button
                              type="button"
                              onClick={() => patchManageDraft(activeDomain, { attachedShot: null })}
                              aria-label="移除已附截图"
                              className="absolute right-1.5 top-1.5 rounded bg-slate-900/80 p-1 text-white hover:bg-rose-600"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        )}

                        {manageFeedback && (
                          <p
                            className={`text-[11.5px] font-medium leading-snug ${
                              manageFeedback.ok
                                ? "text-emerald-700 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }`}
                          >
                            {manageFeedback.text}
                          </p>
                        )}

                        <button
                          type="button"
                          disabled={manageSaving || activeTabUnresolved}
                          onClick={() => void handleSaveManageRecord()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 py-2 text-xs font-bold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                        >
                          {manageSaving && <Loader2 className="size-3.5 animate-spin" />}
                          <span>{manageSaving ? "正在保存…" : "保存管理记录"}</span>
                        </button>

                        <div className="pt-0.5 text-center">
                          <button
                            type="button"
                            disabled={intelMut.isPending || activeTabUnresolved}
                            onClick={handleShareAnonIntel}
                            className="text-[11px] font-medium text-slate-500 underline-offset-2 hover:text-blue-600 hover:underline disabled:opacity-50 dark:text-slate-400 dark:hover:text-blue-400"
                          >
                            {intelMut.isPending ? "正在匿名分享…" : "顺手匿名分享实测给全站（不含密钥与联系方式）"}
                          </button>
                          {shareFeedback && (
                            <p
                              className={`mt-1 text-[11px] ${
                                shareFeedback.ok
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {shareFeedback.text}
                            </p>
                          )}
                        </div>
                      </section>

                      {/* Section 3: 当前线路与本站速览 */}
                      <section className="space-y-2.5 pt-3">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">3. 当前线路与本站速览</h3>
                          {st && (
                            <Link
                              href={`/site/${encodeURIComponent(activeDomain)}`}
                              onClick={() => appStore.minimizeWorkspace()}
                              className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              全部 {st.modelCount} 模型 →
                            </Link>
                          )}
                        </div>

                        {activeTabUnresolved ? (
                          <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500">
                            <span>{activeTab.revealError || "正在解锁站点真实地址…"}</span>
                            <button
                              type="button"
                              onClick={() =>
                                appStore.openMiniBrowser(
                                  activeTab.siteToken || activeTab.domain,
                                  activeTab.name,
                                  activeTab.siteToken,
                                  false,
                                  activeTab.quoteContext,
                                )
                              }
                              className="shrink-0 font-semibold text-blue-600 hover:underline"
                            >
                              重试
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1.5 text-[11.5px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono font-bold text-slate-900 dark:text-slate-100" title={selectedModel}>
                                {selectedModel}
                              </span>
                              <div className="flex shrink-0 items-center gap-1 font-mono text-[10.5px]">
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                  {selectedGroup}
                                </span>
                                {ctx?.groupRatio != null && Number.isFinite(ctx.groupRatio) && (
                                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                    ×{ctx.groupRatio}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600 tnum dark:text-slate-300">
                              <span>
                                {ctx?.billingMode === "call" && ctx.callCny != null
                                  ? `按次 ¥${ctx.callCny.toFixed(4)}/次`
                                  : ctx?.inputCny != null || ctx?.outputCny != null
                                    ? `输入 ¥${ctx.inputCny ?? "—"} · 输出 ¥${ctx.outputCny ?? "—"}`
                                    : st?.topupPrice != null
                                      ? `公开充值比例 ¥${Number(st.topupPrice.toFixed(2))}=$1`
                                      : "点下方模型可快速切换测通目标"}
                              </span>
                              {ctx?.monthlyCny != null && (
                                <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                                  {fmtMoney(ctx.monthlyCny)}/月
                                  {ctx.savingsPct != null && ctx.savingsPct > 0 ? `（省${Math.round(ctx.savingsPct)}%）` : ""}
                                </span>
                              )}
                            </div>

                            {siteDetailPending ? (
                              <p className="text-[11px] text-slate-400">正在加载公开运行数据…</p>
                            ) : siteDetailError ? (
                              <button
                                type="button"
                                onClick={() => void refetchSiteDetail()}
                                className="text-[11px] font-medium text-blue-600 hover:underline"
                              >
                                站点档案加载失败，点此重试
                              </button>
                            ) : st ? (
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 tnum dark:text-slate-400">
                                <span>30天在线 {st.uptime30d != null ? `${Math.round(st.uptime30d)}%` : "监测中"}</span>
                                {st.medianMs != null && <span>· 中位 {fmtSecZh(st.medianMs)}</span>}
                                {st.trafficRank != null && <span>· {fmtRank(st.trafficRank)}</span>}
                                {st.grade && <span>· 评级 {st.grade}</span>}
                              </div>
                            ) : null}
                          </div>
                        )}

                        {/* Quick Clickable Flagship Quotes -> switches target model & group */}
                        {siteDetail && Array.isArray(siteDetail.flagshipQuotes) && siteDetail.flagshipQuotes.length > 0 && (
                          <div className="divide-y divide-slate-100 border-t border-slate-100 pt-1 dark:divide-slate-800 dark:border-slate-800">
                            {siteDetail.flagshipQuotes.slice(0, 4).map((q) => {
                              const isCurrentModel =
                                draft.model.toLowerCase() === q.modelSlug.toLowerCase() ||
                                selectedModel.toLowerCase() === q.modelSlug.toLowerCase();
                              return (
                                <button
                                  key={q.modelSlug}
                                  type="button"
                                  onClick={() => {
                                    const nextProto: "openai" | "anthropic" = q.modelSlug.toLowerCase().includes("claude")
                                      ? "anthropic"
                                      : "openai";
                                    updateDraft(activeDomain, {
                                      model: q.modelSlug,
                                      groupName: q.groupName || draft.groupName,
                                      protocol: nextProto,
                                    });
                                    if (!activeManageDraft.dirty.projectId) {
                                      patchManageDraft(activeDomain, { projectId: q.modelSlug });
                                    }
                                    setManageFeedbackByDomain((prev) => ({
                                      ...prev,
                                      [activeDomain]: {
                                        ok: true,
                                        text: `已将测通与建 Key 目标切为 ${q.displayName}${q.groupName ? `（${q.groupName}）` : ""}`,
                                      },
                                    }));
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 py-1.5 text-left text-[11.5px] transition-colors hover:text-blue-600 ${
                                    isCurrentModel ? "font-semibold text-blue-700 dark:text-blue-300" : "text-slate-700 dark:text-slate-300"
                                  }`}
                                >
                                  <span className="min-w-0 truncate">
                                    {q.displayName}
                                    {q.groupName && (
                                      <span className="ml-1 font-mono text-[10px] text-slate-400">{q.groupName}</span>
                                    )}
                                  </span>
                                  <span className="shrink-0 font-mono text-[11px] font-semibold text-rose-700 tnum dark:text-rose-400">
                                    {fmtMoney(q.monthlyCny)}/月
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Quick Peer Stations Add to Split Screen */}
                        {dedupedPeers.length > 0 && (
                          <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
                            <div className="mb-1 text-[10.5px] font-semibold text-slate-400">同类站点拉入同屏对比</div>
                            <div className="divide-y divide-slate-100 dark:divide-slate-800">
                              {dedupedPeers.map((p) => {
                                const alreadyOpen = workspaceTabs.some((x) => x.domain === p.domain);
                                return (
                                  <div key={p.domain} className="flex items-center justify-between gap-2 py-1.5">
                                    <div className="min-w-0">
                                      <div className="truncate font-medium text-slate-800 dark:text-slate-200">{p.name}</div>
                                      <div className="text-[10px] text-slate-400 tnum">
                                        {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%在线` : "监测中"}
                                        {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={alreadyOpen}
                                      onClick={() => {
                                        appStore.addWorkspaceTab(p.domain, p.name, true);
                                        if (workspaceLayout === "single") appStore.setWorkspaceLayout("split2");
                                      }}
                                      className="shrink-0 rounded-md border border-slate-200 px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                                    >
                                      {alreadyOpen ? "已打开" : "+ 同屏"}
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Collapsible Community Notes & Local Captures (hidden completely when 0) */}
                        {communityCount > 0 && (
                          <div className="border-t border-slate-200/80 pt-2 dark:border-slate-800">
                            <button
                              type="button"
                              onClick={() => setCommunityOpen((v) => !v)}
                              className="flex w-full items-center justify-between py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                              <span>社区补充与本机截图（{communityCount}）</span>
                              {communityOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                            </button>
                            {communityOpen && (
                              <div className="mt-2 space-y-2">
                                {siteLocalCaps.length > 0 && (
                                  <div className="grid grid-cols-2 gap-1.5">
                                    {siteLocalCaps.map((cap) => (
                                      <div
                                        key={cap.id}
                                        className="relative overflow-hidden rounded-md border border-slate-200 bg-slate-950 dark:border-slate-700"
                                      >
                                        <img src={cap.dataUrl} alt={cap.category} className="h-16 w-full object-cover" />
                                        <button
                                          type="button"
                                          onClick={() => appStore.removeLocalCapture(cap.id)}
                                          aria-label="删除截图"
                                          className="absolute right-1 top-1 rounded bg-slate-900/80 p-0.5 text-white hover:bg-rose-600"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {communityIntel.map((it) => (
                                  <div
                                    key={it.id}
                                    className="space-y-1 border-t border-slate-100 pt-2 text-[11px] first:border-t-0 first:pt-0 dark:border-slate-800"
                                  >
                                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                                      <span>实测补充</span>
                                      <span>{formatRelativeTime(it.createdAt)}</span>
                                    </div>
                                    <div className="flex flex-wrap gap-1">
                                      {it.topupActual && (
                                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                          实充 {it.topupActual}
                                        </span>
                                      )}
                                      {it.minTopup && (
                                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                          {it.minTopup}
                                        </span>
                                      )}
                                      {(Array.isArray(it.payments) ? it.payments : []).map((p) => (
                                        <span
                                          key={p}
                                          className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                                        >
                                          {p}
                                        </span>
                                      ))}
                                    </div>
                                    {it.notes && <p className="text-slate-600 dark:text-slate-300">{it.notes}</p>}
                                    {it.screenshotWebp && (
                                      <img
                                        src={it.screenshotWebp}
                                        alt="脱敏截图"
                                        className="max-h-32 w-full rounded-md border border-slate-200 bg-slate-950 object-contain dark:border-slate-800"
                                      />
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </section>
                    </div>
                  );
                })()}

                {/* TAB 2: 账号与 Key — Plain-Chinese 3-Step Key Manager */}
                {sideTab === "keys" && (() => {
                  const t = activeTab;
                  const saved = activeSavedEntry;
                  const d = getDraft(t.domain);
                  const liveSync = acctSyncByDomain[t.domain];
                  const isRevealed = Boolean(revealedDomains[t.domain]);
                  const isPwdVisible = Boolean(pwdVisibleDomains[t.domain]);
                  const isTesting = Boolean(testingDomains[t.domain]);
                  const isSyncing = Boolean(syncingDomains[t.domain]);
                  const isCreatingTok = Boolean(creatingTokenDomains[t.domain]);
                  const syncNote = syncNoteByDomain[t.domain];
                  const isUnresolvedTab = activeTabUnresolved;
                  const derivedPwd = !isUnresolvedTab ? resolveManagedSitePassword(unifiedProfile, t.domain) : "";
                  const effectivePwd = d.accountSecret || saved?.accountSecret || derivedPwd;
                  const usableGroups =
                    liveSync && liveSync.groups.length > 0
                      ? liveSync.groups
                      : Array.isArray(saved?.usableGroups)
                        ? saved.usableGroups
                        : [];
                  const savedKeys = Array.isArray(saved?.keys) ? saved.keys : [];
                  const liveBalanceLabel =
                    (liveSync?.balanceText || "").trim() ||
                    (typeof liveSync?.balance === "number" && Number.isFinite(liveSync.balance)
                      ? `$${liveSync.balance.toFixed(2)}`
                      : "") ||
                    (saved?.balanceNote || "").trim();
                  const todayDate = getLocalDateStr();
                  const tabCheckinTracked = Boolean(
                    saved &&
                      (saved.checkinSupported === true ||
                        (saved.checkinSupported !== false && saved.tag === "免费试")),
                  );
                  const tabCheckedInToday = Boolean(saved && saved.lastCheckinDate === todayDate);

                  return (
                    <div className="text-xs">
                      {/* Multi-Station Switcher (only shown when > 1 station is open) */}
                      {workspaceTabs.length > 1 && (
                        <div className="mb-2.5 flex flex-wrap items-center gap-1 border-b border-slate-200/80 pb-2.5 dark:border-slate-800">
                          {workspaceTabs.map((tabItem) => {
                            const isCur = tabItem.domain === t.domain;
                            const tabSaved = vault.find((v) => v.domain === tabItem.domain);
                            const tabKeyCount = tabSaved?.keys?.length ?? (tabSaved?.apiKey ? 1 : 0);
                            return (
                              <button
                                key={tabItem.domain}
                                type="button"
                                onClick={() => appStore.focusWorkspaceTab(tabItem.domain)}
                                className={`inline-flex max-w-[140px] items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                                  isCur
                                    ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200"
                                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                <span className="truncate">{tabItem.name}</span>
                                {tabKeyCount > 0 && (
                                  <span className="shrink-0 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                                    {tabKeyCount}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Live Asset Summary Row */}
                      <div className="border-b border-slate-200/80 pb-2.5 dark:border-slate-800">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-bold text-slate-900 dark:text-white">{t.name}</span>
                          {tabCheckinTracked && !isUnresolvedTab && (
                            <button
                              type="button"
                              disabled={tabCheckedInToday}
                              onClick={() => {
                                appStore.markSiteCheckedIn(t.domain);
                                setWorkspaceNotice(`已标记 ${t.name} 今日签到完成`);
                                setTimeout(() => setWorkspaceNotice(null), 3500);
                              }}
                              className={`shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                                tabCheckedInToday
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-emerald-600 text-white hover:bg-emerald-700"
                              }`}
                            >
                              {tabCheckedInToday ? "✓ 今日已签" : "标记今日已签"}
                            </button>
                          )}
                        </div>
                        {(liveBalanceLabel || savedKeys.length > 0 || usableGroups.length > 0) && (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600 tnum dark:text-slate-300">
                            {liveBalanceLabel && (
                              <span>
                                站内余额 <strong className="font-mono text-emerald-700 dark:text-emerald-400">{liveBalanceLabel}</strong>
                              </span>
                            )}
                            {savedKeys.length > 0 && <span>已存 {savedKeys.length} 把 Key</span>}
                            {usableGroups.length > 0 && <span>可选 {usableGroups.length} 组</span>}
                          </div>
                        )}
                      </div>

                      {/* Step 1: 账号与快捷填表 */}
                      <section className="space-y-2 border-b border-slate-200/80 py-3 dark:border-slate-800">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">1. 账号与快捷填表</h3>
                          {!isUnresolvedTab && (
                            <div className="flex items-center gap-2 text-[11px] font-medium">
                              <button
                                type="button"
                                onClick={() => navigatePaneInSite(t.domain, "/login")}
                                className="text-blue-600 hover:underline dark:text-blue-400"
                              >
                                登录页
                              </button>
                              <button
                                type="button"
                                onClick={() => navigatePaneInSite(t.domain, "/register")}
                                className="text-emerald-600 hover:underline dark:text-emerald-400"
                              >
                                注册页
                              </button>
                              <button
                                type="button"
                                onClick={() => navigatePaneInSite(t.domain, "/token")}
                                className="text-slate-500 hover:text-slate-800 hover:underline dark:text-slate-400"
                              >
                                令牌页
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-[1fr_84px] gap-1.5">
                          <input
                            type="text"
                            value={d.accountEmail}
                            onChange={(e) => updateDraft(t.domain, { accountEmail: e.target.value })}
                            placeholder="账号或邮箱"
                            className="min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                          />
                          <select
                            value={d.loginMethod}
                            onChange={(e) => updateDraft(t.domain, { loginMethod: e.target.value as SiteLoginMethod })}
                            aria-label="登录方式"
                            className="rounded-md border border-slate-200 bg-white px-1.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                          >
                            <option value="email">邮箱密码</option>
                            <option value="github">GitHub</option>
                            <option value="linuxdo">Linux.do</option>
                            <option value="google">Google</option>
                            <option value="wechat">微信</option>
                            <option value="other">其他</option>
                          </select>
                        </div>

                        {d.loginMethod === "email" && (
                          <div className="flex items-center gap-1">
                            <input
                              type={isPwdVisible ? "text" : "password"}
                              value={d.accountSecret}
                              onChange={(e) => updateDraft(t.domain, { accountSecret: e.target.value })}
                              placeholder={derivedPwd ? "留空将自动使用统一密码" : "密码"}
                              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() => setPwdVisibleDomains((p) => ({ ...p, [t.domain]: !p[t.domain] }))}
                              title={isPwdVisible ? "隐藏密码" : "显示密码"}
                              className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              {isPwdVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                            {effectivePwd && (
                              <button
                                type="button"
                                onClick={() => void copySnippet(`pwd:${t.domain}`, effectivePwd)}
                                title="复制密码"
                                className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                              >
                                {copiedKeyId === `pwd:${t.domain}` ? "✓" : "复制"}
                              </button>
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            disabled={isUnresolvedTab}
                            onClick={() => {
                              appStore.upsertVault({
                                ...(saved ?? {
                                  domain: t.domain,
                                  name: t.name,
                                  baseUrl: `https://${t.domain}`,
                                  apiKey: d.apiKey.trim(),
                                  note: d.note.trim(),
                                  status: "registered",
                                }),
                                accountEmail: d.accountEmail.trim() || saved?.accountEmail,
                                accountSecret: (d.accountSecret.trim() || derivedPwd) || saved?.accountSecret,
                                loginMethod: d.loginMethod,
                                status: saved?.status === "using" ? "using" : "registered",
                              });
                              setSyncNoteByDomain((prev) => ({
                                ...prev,
                                [t.domain]: { ok: true, text: "已保存本站账号与密码" },
                              }));
                            }}
                            className="rounded-md border border-slate-200 bg-white py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            保存账密
                          </button>
                          <button
                            type="button"
                            disabled={isUnresolvedTab}
                            onClick={() => triggerLocalAutofillForTab(t)}
                            className="rounded-md bg-emerald-600 py-1.5 text-[11.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            ⚡ 一键填表
                          </button>
                        </div>

                        {(unifiedProfile.email || unifiedProfile.masterPassword) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10.5px] text-slate-500">
                            <span>常用账号：</span>
                            {unifiedProfile.email && (
                              <button
                                type="button"
                                onClick={() => void copySnippet("uni:e", unifiedProfile.email)}
                                className="text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {copiedKeyId === "uni:e" ? "✓ 已复制邮箱" : "复制邮箱"}
                              </button>
                            )}
                            {unifiedProfile.masterPassword && !isUnresolvedTab && (
                              <button
                                type="button"
                                onClick={() =>
                                  void copySnippet(
                                    `uni:p:${t.domain}`,
                                    resolveManagedSitePassword(unifiedProfile, t.domain),
                                  )
                                }
                                className="text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {copiedKeyId === `uni:p:${t.domain}` ? "✓ 已复制密码" : "复制统一密码"}
                              </button>
                            )}
                          </div>
                        )}
                      </section>

                      {/* Step 2: 同步与新建 Key */}
                      {!isUnresolvedTab && (
                        <section className="space-y-2 border-b border-slate-200/80 py-3 dark:border-slate-800">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">2. 同步分组与新建 Key</h3>
                            {isCloudVaultUnlocked ? (
                              <button
                                type="button"
                                disabled={Boolean(savingCloudDomains[t.domain])}
                                onClick={() => triggerSaveSessionToCloud(t)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                              >
                                {savingCloudDomains[t.domain] ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ShieldCheck className="h-3 w-3" />
                                )}
                                同步云端
                              </button>
                            ) : authToken ? (
                              <button
                                type="button"
                                onClick={() => appStore.setAuthModalOpen(true)}
                                className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                              >
                                <Lock className="h-3 w-3" /> 解锁云端同步
                              </button>
                            ) : null}
                          </div>

                          <button
                            type="button"
                            disabled={isSyncing}
                            onClick={() => triggerSyncAccount(t)}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/75 py-1.5 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100/80 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                            {isSyncing ? "正在同步站内分组与 Key…" : "同步站内分组与 Key"}
                          </button>

                          {usableGroups.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {usableGroups.map((g) => {
                                const activeGrp = d.groupName === g.name;
                                return (
                                  <button
                                    key={g.name}
                                    type="button"
                                    onClick={() => updateDraft(t.domain, { groupName: g.name })}
                                    title={g.desc || `选择分组 ${g.name}`}
                                    className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                                      activeGrp
                                        ? "border-blue-600 bg-blue-600 text-white"
                                        : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                    }`}
                                  >
                                    {g.name}
                                    {g.ratio != null ? ` · ${g.ratio}x` : ""}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={d.groupName}
                              onChange={(e) => updateDraft(t.domain, { groupName: e.target.value })}
                              placeholder="分组名"
                              className="w-24 shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                            <input
                              type="text"
                              value={createTokenNameByDomain[t.domain] ?? ""}
                              onChange={(e) =>
                                setCreateTokenNameByDomain((prev) => ({ ...prev, [t.domain]: e.target.value }))
                              }
                              placeholder="新 Key 名称"
                              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                            <button
                              type="button"
                              disabled={isCreatingTok}
                              onClick={() => triggerCreateToken(t)}
                              className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                            >
                              {isCreatingTok ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                              新建 Key
                            </button>
                          </div>

                          {syncNote && (
                            <p
                              className={`text-[11px] leading-snug ${
                                syncNote.ok
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-amber-700 dark:text-amber-400"
                              }`}
                            >
                              {syncNote.text}
                            </p>
                          )}
                        </section>
                      )}

                      {/* Step 3: 已存 Key 清单 & 测通接入 */}
                      <section className="space-y-2.5 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">3. 已存 Key 与测通接入</h3>
                          {savedKeys.length > 0 && (
                            <span className="text-[11px] font-medium text-slate-400 tnum">共 {savedKeys.length} 把</span>
                          )}
                        </div>

                        {savedKeys.length > 0 && (
                          <div className="divide-y divide-slate-200/70 border-y border-slate-200/70 dark:divide-slate-800 dark:border-slate-800">
                            {savedKeys.map((k) => {
                              const isSelectedKey = d.apiKey.trim() === k.apiKey;
                              const isEditing = editingKeyId === k.id;
                              const isThisTesting = testingKeyId === k.id;
                              const keyResolved = resolveKeyContext(
                                t.quoteContext,
                                d,
                                saved,
                                k.apiKey,
                                `${k.label} ${k.groupName || ""}`,
                              );
                              const keyModel =
                                (k.model && !(k.model === "claude-sonnet-5-5" && keyResolved.model !== "claude-sonnet-5-5")
                                  ? k.model
                                  : keyResolved.model) || "gpt-6.3-astra";
                              const keyProtocol = k.protocol || keyResolved.protocol;

                              if (isEditing) {
                                return (
                                  <div key={k.id} className="space-y-2 bg-slate-50/70 py-2.5 px-1 dark:bg-slate-800/40">
                                    <div className="grid grid-cols-2 gap-1.5">
                                      <input
                                        type="text"
                                        value={editKeyForm.label}
                                        onChange={(e) => setEditKeyForm((f) => ({ ...f, label: e.target.value }))}
                                        placeholder="Key 名称（如 GPT 主力）"
                                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                                      />
                                      <input
                                        type="text"
                                        value={editKeyForm.groupName}
                                        onChange={(e) => setEditKeyForm((f) => ({ ...f, groupName: e.target.value }))}
                                        placeholder="所属分组"
                                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                                      />
                                    </div>
                                    {usableGroups.length > 0 && (
                                      <div className="flex flex-wrap gap-1">
                                        {usableGroups.map((g) => (
                                          <button
                                            key={g.name}
                                            type="button"
                                            onClick={() => setEditKeyForm((f) => ({ ...f, groupName: g.name }))}
                                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                              editKeyForm.groupName === g.name
                                                ? "border-blue-600 bg-blue-600 text-white"
                                                : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                            }`}
                                          >
                                            {g.name}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                    <div className="grid grid-cols-[1fr_88px] gap-1.5">
                                      <input
                                        type="text"
                                        value={editKeyForm.model}
                                        onChange={(e) => setEditKeyForm((f) => ({ ...f, model: e.target.value }))}
                                        placeholder="测通模型，如 gpt-6.3-astra"
                                        className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                                      />
                                      <select
                                        value={editKeyForm.protocol}
                                        onChange={(e) =>
                                          setEditKeyForm((f) => ({
                                            ...f,
                                            protocol: e.target.value as "openai" | "anthropic",
                                          }))
                                        }
                                        className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                                      >
                                        <option value="openai">OpenAI</option>
                                        <option value="anthropic">Anthropic</option>
                                      </select>
                                    </div>
                                    <div className="flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setEditingKeyId(null)}
                                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const cleanLabel = editKeyForm.label.trim() || k.label;
                                          const cleanGroup = editKeyForm.groupName.trim();
                                          const cleanModel = editKeyForm.model.trim() || "gpt-6.3-astra";
                                          appStore.updateKeyInSite(t.domain, k.id, {
                                            label: cleanLabel,
                                            groupName: cleanGroup,
                                            model: cleanModel,
                                            protocol: editKeyForm.protocol,
                                          });
                                          if (isSelectedKey) {
                                            updateDraft(t.domain, {
                                              groupName: cleanGroup,
                                              model: cleanModel,
                                              protocol: editKeyForm.protocol,
                                            });
                                          }
                                          setEditingKeyId(null);
                                          setSyncNoteByDomain((prev) => ({
                                            ...prev,
                                            [t.domain]: { ok: true, text: `已更新 Key「${cleanLabel}」` },
                                          }));
                                        }}
                                        className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                                      >
                                        保存修改
                                      </button>
                                    </div>
                                  </div>
                                );
                              }

                              return (
                                <div
                                  key={k.id}
                                  className={`py-2 transition-colors ${
                                    isSelectedKey ? "bg-blue-50/40 px-1.5 -mx-1.5 rounded-md dark:bg-blue-950/25" : ""
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateDraft(t.domain, {
                                        apiKey: k.apiKey,
                                        groupName: k.groupName || d.groupName,
                                        model: keyModel,
                                        protocol: keyProtocol,
                                      })
                                    }
                                    className="block w-full text-left"
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        <span className="truncate font-bold text-slate-900 dark:text-slate-100">
                                          {k.label}
                                        </span>
                                        {k.groupName && (
                                          <span className="max-w-[110px] shrink-0 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                            {k.groupName}
                                          </span>
                                        )}
                                      </div>
                                      {k.lastTest && (
                                        <span
                                          className={`shrink-0 text-[10.5px] font-semibold tnum ${
                                            k.lastTest.ok
                                              ? "text-emerald-600 dark:text-emerald-400"
                                              : "text-rose-600 dark:text-rose-400"
                                          }`}
                                        >
                                          {k.lastTest.ok ? `✓ ${fmtSecZh(k.lastTest.elapsedMs)}` : "失败"}
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
                                      <span className="truncate">
                                        {k.apiKey.length > 14
                                          ? `${k.apiKey.slice(0, 8)}•••${k.apiKey.slice(-4)}`
                                          : k.apiKey}
                                      </span>
                                      <span className="shrink-0 truncate">{keyModel}</span>
                                    </div>
                                  </button>

                                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isThisTesting || isUnresolvedTab}
                                      onClick={() => void runSpecificKeyTest(t, k)}
                                      className="inline-flex items-center gap-0.5 rounded border border-emerald-200 bg-emerald-50/70 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                    >
                                      {isThisTesting && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                                      {isThisTesting ? "测通中…" : "测通"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void copySnippet(`k:${k.id}`, k.apiKey)}
                                      className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                    >
                                      {copiedKeyId === `k:${k.id}` ? <Check className="h-2.5 w-2.5 text-emerald-600" /> : <Copy className="h-2.5 w-2.5" />}
                                      {copiedKeyId === `k:${k.id}` ? "已复制" : "复制"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        appStore.openConfigGenerator({
                                          name: t.name,
                                          baseUrl: `https://${t.domain}`,
                                          apiKey: k.apiKey,
                                          model: keyModel,
                                          rawModel: keyModel,
                                          group: k.groupName || d.groupName,
                                          protocol: keyProtocol,
                                        })
                                      }
                                      className="rounded border border-blue-200 bg-blue-50/60 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
                                    >
                                      配客户端
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingKeyId(k.id);
                                        setEditKeyForm({
                                          label: k.label,
                                          groupName: k.groupName || "",
                                          model: keyModel,
                                          protocol: keyProtocol,
                                        });
                                      }}
                                      className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                    >
                                      <Edit3 className="h-2.5 w-2.5" /> 编辑
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => appStore.removeKeyFromSite(t.domain, k.id)}
                                      title="从本机记录移除"
                                      className="ml-auto rounded px-1 py-0.5 text-[10.5px] text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                                    >
                                      删
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Active Key Input + Model + 3-Button Action Row */}
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center gap-1">
                            <input
                              type={isRevealed ? "text" : "password"}
                              value={d.apiKey}
                              onChange={(e) => updateDraft(t.domain, { apiKey: e.target.value })}
                              placeholder="粘贴或同步 sk-... API Key"
                              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() => setRevealedDomains((p) => ({ ...p, [t.domain]: !p[t.domain] }))}
                              title={isRevealed ? "隐藏 Key" : "显示 Key"}
                              className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                          </div>

                          <div className="grid grid-cols-[1fr_88px] gap-1.5">
                            <input
                              type="text"
                              value={d.model}
                              onChange={(e) => updateDraft(t.domain, { model: e.target.value })}
                              placeholder="测试模型，如 gpt-6.3-astra"
                              className="min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />
                            <select
                              value={d.protocol}
                              onChange={(e) => updateDraft(t.domain, { protocol: e.target.value as "openai" | "anthropic" })}
                              aria-label="接口协议"
                              className="rounded-md border border-slate-200 bg-white px-1.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            >
                              <option value="openai">OpenAI</option>
                              <option value="anthropic">Anthropic</option>
                            </select>
                          </div>

                          <div className="grid grid-cols-[1.2fr_0.8fr_1fr] gap-1.5 pt-1">
                            <button
                              type="button"
                              disabled={isTesting || isUnresolvedTab}
                              onClick={() => void runSingleKeyTest(t)}
                              className="inline-flex items-center justify-center gap-1 rounded-md bg-blue-600 px-2 py-1.5 text-[11.5px] font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                            >
                              {isTesting && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>{isTesting ? "测通中…" : "保存并测通"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isUnresolvedTab}
                              onClick={() => {
                                const key = d.apiKey.trim();
                                if (!key) {
                                  setSyncNoteByDomain((prev) => ({
                                    ...prev,
                                    [t.domain]: { ok: false, text: "请先填入 API Key 再保存" },
                                  }));
                                  return;
                                }
                                const resolved = resolveKeyContext(t.quoteContext, d, saved, key, d.groupName);
                                saveWorkspaceKey(t.domain, t.name, {
                                  label: d.groupName.trim() ? `${d.groupName.trim()} Key` : "已存 Key",
                                  apiKey: key,
                                  groupName: d.groupName.trim(),
                                  model: d.model.trim() || resolved.model,
                                  protocol: d.protocol,
                                });
                                setSyncNoteByDomain((prev) => ({
                                  ...prev,
                                  [t.domain]: { ok: true, text: `已保存 ${t.name} 的 Key 到本机清单` },
                                }));
                              }}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              仅保存
                            </button>
                            <button
                              type="button"
                              disabled={isUnresolvedTab}
                              onClick={() => {
                                const keyToUse = d.apiKey.trim() || savedKeys[0]?.apiKey || "";
                                if (!keyToUse) {
                                  setSyncNoteByDomain((prev) => ({
                                    ...prev,
                                    [t.domain]: { ok: false, text: "请先填入或同步一把 Key 再配客户端" },
                                  }));
                                  return;
                                }
                                const resolved = resolveKeyContext(t.quoteContext, d, saved, keyToUse, d.groupName);
                                appStore.openConfigGenerator({
                                  name: t.name,
                                  baseUrl: `https://${t.domain}`,
                                  apiKey: keyToUse,
                                  model: d.model.trim() || resolved.model,
                                  rawModel: d.model.trim() || resolved.model,
                                  group: d.groupName.trim() || resolved.groupName,
                                  protocol: d.protocol || resolved.protocol,
                                });
                              }}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              一键配客户端
                            </button>
                          </div>
                        </div>
                      </section>

                      {/* Collapsed Operation Log (hidden completely when 0) */}
                      {siteLogs.length > 0 && (
                        <div className="border-t border-slate-200/80 pt-2 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => setLogsOpen((v) => !v)}
                            className="flex w-full items-center justify-between py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                          >
                            <span className="inline-flex items-center gap-1">
                              <Activity className="h-3 w-3 text-slate-400" />
                              操作记录（{siteLogs.length}）
                            </span>
                            {logsOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                          </button>
                          {logsOpen && (
                            <ul className="mt-1.5 divide-y divide-slate-100 dark:divide-slate-800">
                              {siteLogs.map((ev) => (
                                <li key={ev.id} className="py-1.5 text-[11px]">
                                  <div className="flex items-center justify-between">
                                    <span className={`font-semibold ${ev.ok ? "text-emerald-600" : "text-rose-600"}`}>
                                      {ev.ok ? "正常" : "异常"}
                                    </span>
                                    <span className="font-mono text-[10px] text-slate-400">
                                      {ev.ts && Number.isFinite(Date.parse(ev.ts))
                                        ? new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })
                                        : "—"}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-slate-600 dark:text-slate-300">{ev.detail}</div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
                <div className="pb-safe md:hidden" />
              </div>
            </aside>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Wallet-Redacted Screenshot Capture Studio */}
      {captureOpen && (
        <CaptureRedactorModal
          domain={activeTab.domain}
          name={activeTab.name}
          onClose={() => setCaptureOpen(false)}
          onComplete={({ dataUrl, category, shareToD1 }) => {
            appStore.saveLocalCapture({
              domain: activeTab.domain,
              name: activeTab.name,
              category,
              dataUrl,
              walletRedacted: true,
            });
            setCaptureOpen(false);
            if (shareToD1) {
              patchManageDraft(activeTab.domain, { attachedShot: dataUrl, attachedCat: category });
              setSideTab("manage");
              setManageFeedbackByDomain((prev) => ({
                ...prev,
                [activeTab.domain]: {
                  ok: true,
                  text: "已附加脱敏截图，点击下方「顺手匿名分享实测给全站」即可一并提交",
                },
              }));
            }
          }}
        />
      )}
        </>
      ) : null}

      {/* Globally mounted Chrome Companion Extension install & status modal */}
      <ExtensionInstallModal
        open={extInstallModalOpen}
        onClose={() => appStore.setExtInstallModalOpen(false)}
        connectedVersion={companionExtVersion}
      />
    </>
  );
}
