import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  CalendarCheck,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  Star,
  Terminal,
  Trash2,
  Unlink,
  User,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { classifyTimestampFreshness, fmtRank, fmtSecZh, type SiteDetailResponse } from "@relay/shared";
import {
  appStore,
  resolveManagedSitePassword,
  type SiteLoginMethod,
  type SiteUsageStatus,
  type UnifiedRegProfile,
  type VaultEntry,
  type VaultKeyItem,
} from "../lib/store";
import { buildClaudeCodeQuickEnv, buildOpenAiQuickEnv } from "../lib/clientConfigTemplates";
import { reliableAlternativesHref } from "./VaultAlertsPanel";
import { HeartbeatBarChart, LatencyBadge, ScoreRingGauge } from "./MarketDataVisuals";

export const STATUS_META: Record<
  SiteUsageStatus,
  { label: string; shortLabel: string; cls: string; selectCls: string }
> = {
  using: {
    label: "主力在用",
    shortLabel: "主力",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    selectCls:
      "border-emerald-200/90 bg-emerald-50/80 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  registered: {
    label: "已注册",
    shortLabel: "已注册",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/90 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
    selectCls:
      "border-blue-200/90 bg-blue-50/80 text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300",
  },
  testing: {
    label: "试水中",
    shortLabel: "试水",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/90 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
    selectCls:
      "border-amber-200/90 bg-amber-50/80 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300",
  },
  paused: {
    label: "已停用",
    shortLabel: "停用",
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
    selectCls:
      "border-slate-200 bg-slate-100/90 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400",
  },
};

export const LOGIN_METHODS: Array<{ id: SiteLoginMethod; label: string }> = [
  { id: "email", label: "邮箱密码" },
  { id: "github", label: "GitHub" },
  { id: "linuxdo", label: "Linux.do" },
  { id: "google", label: "Google" },
  { id: "wechat", label: "微信/QQ" },
  { id: "other", label: "其他方式" },
];

export const VAULT_TAGS = ["主力", "备用", "低价", "免费试"];

export function maskSecret(raw: string): string {
  const s = raw.trim();
  if (!s) return "未填写";
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 7)}••••••${s.slice(-4)}`;
}

export function maskCompactKey(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.length <= 10) return `${s.slice(0, 3)}••${s.slice(-3)}`;
  return `${s.slice(0, 5)}•••${s.slice(-4)}`;
}

export function productionAltHref(model?: string | null, fallbackRoot = false): string {
  const m = (model || "").trim();
  if (m) return `/?model=${encodeURIComponent(m)}&scene=production`;
  return fallbackRoot ? "/" : "/?scene=production";
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export type InspectorFocusIntent = "default" | "add-key" | "edit-account";

export interface HealthyFallbackKey {
  domain: string;
  siteName: string;
  baseUrl: string;
  keyId: string;
  model: string;
  protocol: "openai" | "anthropic";
  elapsedMs: number;
}

function buildFallbackSetupHref(fb: HealthyFallbackKey): string {
  const qs = new URLSearchParams();
  qs.set("mode", fb.domain.includes("agentied.top") ? "onekey" : "custom");
  qs.set("baseUrl", fb.baseUrl);
  qs.set("name", fb.siteName);
  if (fb.model) qs.set("model", fb.model);
  if (fb.protocol) qs.set("protocol", fb.protocol);
  return `/setup?${qs.toString()}`;
}

export function getEntryKeys(entry: VaultEntry): VaultKeyItem[] {
  if (entry.keys && entry.keys.length > 0) return entry.keys;
  if (entry.apiKey.trim()) {
    return [
      {
        id: "k-primary",
        label: "默认 Key",
        apiKey: entry.apiKey,
        model: entry.model || "claude-sonnet-5-5",
        protocol: entry.protocol || "openai",
        lastTest: entry.lastTest ?? null,
        createdAt: entry.savedAt,
      },
    ];
  }
  return [];
}

interface VaultInspectorPanelProps {
  entry: VaultEntry;
  detail?: SiteDetailResponse;
  unifiedProfile: UnifiedRegProfile;
  hasUnifiedConfig: boolean;
  configBaseUrl: string | null;
  isFlagged?: boolean;
  flagReason?: string | null;
  todayStr: string;
  isTrackedCheckin: boolean;
  testingMap: Record<string, boolean>;
  copiedId: string | null;
  healthyFallbackKeys: HealthyFallbackKey[];
  focusIntent: InspectorFocusIntent;
  focusSeq: number;
  onFocusConsumed?: () => void;
  onClose: () => void;
  onCopy: (id: string, text: string, hint?: string) => Promise<void>;
  onRunKeyTest: (entry: VaultEntry, keyItem?: VaultKeyItem) => Promise<boolean>;
  onOpenClientConfig: (entry: VaultEntry, key?: VaultKeyItem) => void;
  onToast: (msg: string, ms?: number) => void;
  onDeleted: (domain: string) => void;
}

export function VaultInspectorPanel({
  entry,
  detail,
  unifiedProfile,
  hasUnifiedConfig,
  configBaseUrl,
  isFlagged = false,
  flagReason,
  todayStr,
  isTrackedCheckin,
  testingMap,
  copiedId,
  healthyFallbackKeys,
  focusIntent,
  focusSeq,
  onFocusConsumed,
  onClose,
  onCopy,
  onRunKeyTest,
  onOpenClientConfig,
  onToast,
  onDeleted,
}: VaultInspectorPanelProps) {
  const st = detail?.station;
  const displayName = st?.name || entry.name;
  const muted =
    classifyTimestampFreshness(st?.fetchedAt, { staleAfterHours: 12, expiredAfterHours: 48 }).state !== "fresh";
  const inf = ((st?.deepProfile || {}) as Record<string, Record<string, string | undefined>>).infra || {};

  const curStatus: SiteUsageStatus = entry.status ?? (entry.apiKey ? "using" : "registered");
  const statusMeta = STATUS_META[curStatus];
  const siteKeys = getEntryKeys(entry);
  const primaryKey = siteKeys[0];
  const primaryApiKey = (primaryKey?.apiKey || entry.apiKey || "").trim();

  const methodLabel = LOGIN_METHODS.find((m) => m.id === (entry.loginMethod || "email"))?.label || "邮箱密码";
  const isDetached = entry.detachUnified === true;
  const isBoundUnified = !isDetached && hasUnifiedConfig;
  const resolvedEmail = isDetached
    ? (entry.accountEmail || entry.accountUsername || "").trim()
    : (entry.accountEmail || entry.accountUsername || unifiedProfile.email || unifiedProfile.username || "").trim();
  const resolvedSecret = isDetached
    ? (entry.accountSecret || "").trim()
    : (entry.accountSecret || resolveManagedSitePassword(unifiedProfile, entry.domain) || "").trim();
  const hasOwnCreds = Boolean(
    entry.accountEmail?.trim() || entry.accountUsername?.trim() || entry.accountSecret?.trim(),
  );
  const showDerivedTag =
    !isDetached &&
    unifiedProfile.perSiteDerived &&
    Boolean(unifiedProfile.masterPassword.trim()) &&
    (!entry.accountSecret?.trim() ||
      entry.accountSecret.trim() === resolveManagedSitePassword(unifiedProfile, entry.domain));

  const checkedInToday = entry.lastCheckinDate === todayStr;

  const failedKey = siteKeys.find((k) => k.lastTest?.ok === false);
  const needsAlternative = curStatus === "paused" || entry.lastTest?.ok === false || Boolean(failedKey);
  const alternativeModel =
    failedKey?.lastTest?.model ||
    failedKey?.model ||
    (entry.lastTest?.ok === false && entry.lastTest.model) ||
    siteKeys[0]?.model ||
    entry.model;
  const recordedModel = (
    failedKey?.lastTest?.model ||
    entry.keys?.find((k) => k.model?.trim())?.model ||
    entry.lastTest?.model ||
    entry.model ||
    ""
  ).trim();
  const hasModelOrKey = Boolean(recordedModel || primaryApiKey || siteKeys.length > 0);

  // Local Inspector UI State
  const buildAccountFormFromEntry = () => ({
    accountEmail: isDetached
      ? entry.accountEmail || entry.accountUsername || ""
      : entry.accountEmail || unifiedProfile.email.trim() || unifiedProfile.username.trim() || "",
    loginMethod: entry.loginMethod || "email",
    accountSecret: isDetached
      ? entry.accountSecret || ""
      : entry.accountSecret || resolveManagedSitePassword(unifiedProfile, entry.domain) || "",
    balanceNote: entry.balanceNote || "",
    note: entry.note || "",
  });

  const emptyAcctForm = {
    accountEmail: "",
    loginMethod: "email" as SiteLoginMethod,
    accountSecret: "",
    balanceNote: "",
    note: "",
  };

  const emptyKeyForm = {
    label: "",
    apiKey: "",
    groupName: "",
    model: entry.model || "claude-sonnet-5-5",
    protocol: (entry.protocol || "openai") as "openai" | "anthropic",
  };

  const [editingAcct, setEditingAcct] = useState(() => focusIntent === "edit-account");
  const [showEditSecret, setShowEditSecret] = useState(false);
  const [acctForm, setAcctForm] = useState<{
    accountEmail: string;
    loginMethod: SiteLoginMethod;
    accountSecret: string;
    balanceNote: string;
    note: string;
  }>(() => (focusIntent === "edit-account" ? buildAccountFormFromEntry() : emptyAcctForm));

  const [addingKey, setAddingKey] = useState(() => focusIntent === "add-key");
  const [newKeyForm, setNewKeyForm] = useState<{
    label: string;
    apiKey: string;
    groupName: string;
    model: string;
    protocol: "openai" | "anthropic";
  }>(() => emptyKeyForm);

  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [showEditKeySecret, setShowEditKeySecret] = useState(false);
  const [editKeyForm, setEditKeyForm] = useState<{
    label: string;
    apiKey: string;
    groupName: string;
    model: string;
    protocol: "openai" | "anthropic";
  }>(() => emptyKeyForm);

  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const addKeyInputRef = useRef<HTMLInputElement | null>(null);
  const prevDomainRef = useRef(entry.domain);

  // Clear all transient credential/key drafts on domain change
  useEffect(() => {
    if (prevDomainRef.current === entry.domain) return;
    prevDomainRef.current = entry.domain;
    setEditingAcct(false);
    setShowEditSecret(false);
    setAcctForm(emptyAcctForm);
    setAddingKey(false);
    setEditingKeyId(null);
    setShowEditKeySecret(false);
    setEditKeyForm(emptyKeyForm);
    setNewKeyForm(emptyKeyForm);
    setConfirmDelete(false);
    setRevealed({});
  }, [entry.domain]);

  // Apply explicit one-shot focus intent and notify parent so resizes don't re-trigger it
  useEffect(() => {
    if (focusIntent === "default") return;
    if (focusIntent === "add-key") {
      setEditingKeyId(null);
      setShowEditKeySecret(false);
      setAddingKey(true);
    } else if (focusIntent === "edit-account") {
      setShowEditSecret(false);
      setAcctForm(buildAccountFormFromEntry());
      setEditingAcct(true);
    }
    onFocusConsumed?.();
  }, [entry.domain, focusIntent, focusSeq]);

  useEffect(() => {
    if (addingKey) {
      const id = requestAnimationFrame(() => addKeyInputRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [addingKey]);

  const openEditAccount = () => {
    setShowEditSecret(false);
    setAcctForm({
      accountEmail: isDetached
        ? entry.accountEmail || entry.accountUsername || ""
        : entry.accountEmail || unifiedProfile.email.trim() || unifiedProfile.username.trim() || "",
      loginMethod: entry.loginMethod || "email",
      accountSecret: isDetached
        ? entry.accountSecret || ""
        : entry.accountSecret || resolveManagedSitePassword(unifiedProfile, entry.domain) || "",
      balanceNote: entry.balanceNote || "",
      note: entry.note || "",
    });
    setEditingAcct(true);
  };

  const saveEditAccount = () => {
    const nextEmail = acctForm.accountEmail.trim();
    const nextSecret = acctForm.accountSecret.trim();
    const uniEmail = unifiedProfile.email.trim() || unifiedProfile.username.trim();
    const uniSecret = resolveManagedSitePassword(unifiedProfile, entry.domain);
    const divergedFromUnified =
      hasUnifiedConfig &&
      ((Boolean(uniEmail) && nextEmail !== uniEmail) || (Boolean(uniSecret) && nextSecret !== uniSecret));

    appStore.upsertVault({
      ...entry,
      accountEmail: nextEmail,
      accountUsername: nextEmail ? entry.accountUsername : "",
      loginMethod: acctForm.loginMethod,
      accountSecret: nextSecret,
      balanceNote: acctForm.balanceNote.trim(),
      note: acctForm.note.trim(),
      detachUnified: entry.detachUnified || divergedFromUnified ? true : entry.detachUnified,
    });
    setEditingAcct(false);
    onToast(
      !entry.detachUnified && divergedFromUnified
        ? `已更新 ${displayName} 的独立账号档案（已自动转为独立凭据）`
        : `已保存 ${displayName} 的账号信息`,
    );
  };

  const handleConfirmAddKey = () => {
    if (!newKeyForm.apiKey.trim()) {
      onToast("请输入 API Key");
      return;
    }
    appStore.addKeyToSite(entry.domain, entry.name, {
      label: newKeyForm.label.trim() || `Key #${(entry.keys?.length || 0) + 1}`,
      apiKey: newKeyForm.apiKey.trim(),
      groupName: newKeyForm.groupName.trim(),
      model: newKeyForm.model.trim() || "claude-sonnet-5-5",
      protocol: newKeyForm.protocol,
    });
    setNewKeyForm({
      label: "",
      apiKey: "",
      groupName: "",
      model: entry.model || "claude-sonnet-5-5",
      protocol: entry.protocol || "openai",
    });
    setAddingKey(false);
    onToast(`已为 ${displayName} 新增 API Key`);
  };

  const startEditKey = (k: VaultKeyItem) => {
    setEditingKeyId(k.id);
    setShowEditKeySecret(false);
    setEditKeyForm({
      label: k.label,
      apiKey: k.apiKey,
      groupName: k.groupName || "",
      model: k.model || entry.model || "claude-sonnet-5-5",
      protocol: k.protocol || entry.protocol || "openai",
    });
  };

  const saveEditKey = (keyId: string) => {
    if (!editKeyForm.apiKey.trim()) {
      onToast("API Key 不能为空");
      return;
    }
    appStore.updateKeyInSite(entry.domain, keyId, {
      label: editKeyForm.label.trim() || "默认 Key",
      apiKey: editKeyForm.apiKey.trim(),
      groupName: editKeyForm.groupName.trim(),
      model: editKeyForm.model.trim() || "claude-sonnet-5-5",
      protocol: editKeyForm.protocol,
    });
    setEditingKeyId(null);
    onToast(`已更新 ${displayName} 的 Key 配置`);
  };

  const handleSetPrimaryKey = (keyId: string) => {
    const existing = getEntryKeys(entry);
    const target = existing.find((k) => k.id === keyId);
    if (!target) return;
    const reordered = [target, ...existing.filter((k) => k.id !== keyId)];
    appStore.upsertVault({
      ...entry,
      apiKey: target.apiKey,
      model: target.model || entry.model,
      protocol: target.protocol || entry.protocol,
      lastTest: target.lastTest ?? null,
      keys: reordered,
    });
    onToast(`已将「${target.label}」设为 ${displayName} 主 Key`);
  };

  const primaryCcSnippet =
    configBaseUrl && primaryApiKey ? buildClaudeCodeQuickEnv(configBaseUrl, primaryApiKey, primaryKey?.model || entry.model) : null;
  const primaryEnvSnippet =
    configBaseUrl && primaryApiKey ? buildOpenAiQuickEnv(configBaseUrl, primaryApiKey, primaryKey?.model || entry.model) : null;

  return (
    <aside
      aria-label={`${displayName} 凭据与密钥详情`}
      className="min-w-0 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800"
    >
      {/* Inspector Header */}
      <div className="bg-slate-50/65 px-3.5 py-3 dark:bg-slate-950/45">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {st ? (
              <ScoreRingGauge score={st.score} isWarn={isFlagged} size={30} />
            ) : (
              <span className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {(displayName[0] || "S").toUpperCase()}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-[14px] font-semibold text-slate-900 dark:text-white">
                  {displayName}
                </h2>
                {isFlagged && (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                    title={flagReason || "该站当前处于风险隔离状态"}
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    风险隔离
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                <span className="truncate">{entry.domain}</span>
                <button
                  type="button"
                  onClick={() => void onCopy(`dom:${entry.domain}`, entry.baseUrl || `https://${entry.domain}`, `已复制接口地址`)}
                  className="shrink-0 text-slate-400 hover:text-blue-600"
                  title="复制接口地址"
                  aria-label="复制接口地址"
                >
                  {copiedId === `dom:${entry.domain}` ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭详情面板"
            className="shrink-0 rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Status + Quick Navigation Strip */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="站点使用状态"
              value={curStatus}
              onChange={(e) =>
                appStore.upsertVault({
                  ...entry,
                  status: e.target.value as SiteUsageStatus,
                })
              }
              className={`rounded-md border px-2 py-1 text-[11px] font-semibold focus:outline-none ${statusMeta.selectCls}`}
            >
              <option value="using">主力在用</option>
              <option value="registered">已注册</option>
              <option value="testing">试水中</option>
              <option value="paused">已停用</option>
            </select>

            <button
              type="button"
              onClick={() => appStore.openMiniBrowser(entry.domain, displayName)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <ExternalLink className="h-3 w-3" />
              站内开窗
            </button>

            <Link
              href={`/s/${encodeURIComponent(entry.domain)}`}
              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              站点档案 ↗
            </Link>
          </div>

          {st && (
            <div className="flex items-center gap-1.5 text-[11px] text-slate-600 tnum dark:text-slate-300">
              <HeartbeatBarChart
                hbStrip={(st.hbStrip || "").replace(/1/g, "o").replace(/0/g, "x").replace(/W/g, "s")}
                muted={muted}
                size="sm"
              />
              <span className="font-semibold">
                {st.uptime30d != null ? `${Math.round(st.uptime30d)}%` : "待采样"}
              </span>
              {st.medianMs != null && <LatencyBadge medianMs={st.medianMs} muted={muted} />}
            </div>
          )}
        </div>

        {(inf.cdn || inf.countryLabel || st?.trafficRank != null) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
            {inf.countryLabel && <span>{inf.countryLabel}</span>}
            {inf.cdn && <span>· {inf.cdn}</span>}
            {st?.trafficRank != null && (
              <span className="font-mono font-medium text-indigo-600 dark:text-indigo-400">
                · {fmtRank(st.trafficRank)}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Section 1: 账号凭据 */}
      <div className="px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <User className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">账号凭据</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {methodLabel}
            </span>
            {isBoundUnified ? (
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                统一身份
              </span>
            ) : isDetached ? (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                独立凭据
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {isBoundUnified && (
              <button
                type="button"
                onClick={() => {
                  appStore.unbindSiteUnified(entry.domain, "detach_keep");
                  onToast(`已将 ${displayName} 解绑统一密码，转为独立凭据`);
                }}
                title="解绑统一密码继承，修改统一密码不影响该站"
                className="inline-flex items-center gap-0.5 text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-300"
              >
                <Unlink className="h-3 w-3" />
                解绑
              </button>
            )}
            {isDetached && hasUnifiedConfig && (
              <button
                type="button"
                onClick={() => {
                  appStore.rebindSiteUnified(entry.domain);
                  onToast(`已将 ${displayName} 重新绑定至统一身份`);
                }}
                title="重新绑定至统一身份并按当前统一配置刷新邮箱与派生密码"
                className="inline-flex items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
              >
                <Link2 className="h-3 w-3" />
                重绑
              </button>
            )}
            {(hasOwnCreds || isBoundUnified) && (
              <button
                type="button"
                onClick={() => {
                  appStore.unbindSiteUnified(entry.domain, "clear_creds");
                  setEditingAcct(false);
                  onToast(`已清空 ${displayName} 的登录账号与密码（API Key 已保留）`);
                }}
                title="仅清空登录账号与密码，完整保留 API Key 与测速记录"
                className="inline-flex items-center gap-0.5 text-slate-500 hover:text-rose-600 dark:text-slate-400"
              >
                <Eraser className="h-3 w-3" />
                清空
              </button>
            )}
            <button
              type="button"
              onClick={() => (editingAcct ? setEditingAcct(false) : openEditAccount())}
              className="inline-flex items-center gap-0.5 font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              <Edit3 className="h-3 w-3" />
              {editingAcct ? "取消" : "编辑"}
            </button>
          </div>
        </div>

        {editingAcct ? (
          <div className="mt-2.5 space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[110px_1fr]">
              <select
                value={acctForm.loginMethod}
                onChange={(e) => setAcctForm((f) => ({ ...f, loginMethod: e.target.value as SiteLoginMethod }))}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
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
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="relative flex items-center">
                <input
                  type={showEditSecret ? "text" : "password"}
                  value={acctForm.accountSecret}
                  onChange={(e) => setAcctForm((f) => ({ ...f, accountSecret: e.target.value }))}
                  placeholder="密码或 2FA 备忘"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-8 font-mono text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => setShowEditSecret((s) => !s)}
                  title={showEditSecret ? "隐藏密码" : "查看密码"}
                  className="absolute right-2 text-slate-400 hover:text-slate-700"
                >
                  {showEditSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <input
                type="text"
                value={acctForm.balanceNote}
                onChange={(e) => setAcctForm((f) => ({ ...f, balanceNote: e.target.value }))}
                placeholder="余额/充值备注（如 已充¥20）"
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <input
              type="text"
              value={acctForm.note}
              onChange={(e) => setAcctForm((f) => ({ ...f, note: e.target.value }))}
              placeholder="使用备注（如 Claude Code 缓存稳）"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingAcct(false)}
                className="rounded-md border border-slate-200 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={saveEditAccount}
                className="rounded-md bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700"
              >
                保存账号
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 space-y-1.5 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-11 shrink-0 text-[11px] text-slate-400">账号</span>
                <span className="truncate font-mono text-slate-800 dark:text-slate-100">
                  {resolvedEmail || <span className="font-sans text-slate-400">未填写</span>}
                </span>
              </div>
              {resolvedEmail && (
                <button
                  type="button"
                  onClick={() => void onCopy(`acc:${entry.domain}`, resolvedEmail, `已复制账号 ${resolvedEmail}`)}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {copiedId === `acc:${entry.domain}` ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  复制
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-11 shrink-0 text-[11px] text-slate-400">密码</span>
                {resolvedSecret ? (
                  <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                    {revealed[`sec:${entry.domain}`] ? resolvedSecret : maskSecret(resolvedSecret)}
                    {showDerivedTag && (
                      <span className="ml-1 font-sans text-[10px] text-indigo-500">(派生)</span>
                    )}
                  </span>
                ) : (
                  <span className="text-slate-400">未填写</span>
                )}
              </div>
              {resolvedSecret && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setRevealed((p) => ({ ...p, [`sec:${entry.domain}`]: !p[`sec:${entry.domain}`] }))
                    }
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                    title={revealed[`sec:${entry.domain}`] ? "隐藏密码" : "显示密码"}
                  >
                    {revealed[`sec:${entry.domain}`] ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onCopy(
                        `pwd:${entry.domain}`,
                        resolvedSecret,
                        `已复制 ${displayName} 的${showDerivedTag ? "派生" : ""}密码`,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/50"
                  >
                    {copiedId === `pwd:${entry.domain}` ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <KeyRound className="h-3 w-3" />
                    )}
                    复制
                  </button>
                </div>
              )}
            </div>

            {(entry.balanceNote || entry.note) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                {entry.balanceNote && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                    {entry.balanceNote}
                  </span>
                )}
                {entry.note && <span className="text-slate-500 dark:text-slate-400">{entry.note}</span>}
              </div>
            )}
          </div>
        )}

        {/* Daily Check-In Tracking Row */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              appStore.toggleCheckinTracking(entry.domain);
              onToast(
                isTrackedCheckin
                  ? `已关闭 ${displayName} 的每日签到追踪`
                  : `已将 ${displayName} 加入今日签到队列`,
              );
            }}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors ${
              isTrackedCheckin
                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900"
                : "text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
            }`}
          >
            <CalendarCheck className="h-3 w-3" />
            {isTrackedCheckin ? "每日签到追踪中" : "开启每日签到追踪"}
          </button>

          {isTrackedCheckin && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => appStore.openMiniBrowser(entry.domain, displayName)}
                className="rounded-md border border-slate-200 px-2 py-0.5 font-medium text-blue-600 hover:bg-blue-50 dark:border-slate-700 dark:text-blue-400"
              >
                去签到
              </button>
              <button
                type="button"
                disabled={checkedInToday}
                onClick={() => {
                  appStore.markSiteCheckedIn(entry.domain);
                  onToast(`✓ 已标记 ${displayName} 今日签到完成`);
                }}
                className={`inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 font-semibold ${
                  checkedInToday
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "bg-emerald-600 text-white hover:bg-emerald-700"
                }`}
              >
                <Check className="h-3 w-3" />
                {checkedInToday ? "今日已签" : "标已签"}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Section 2: API Key 管理 */}
      <div className="px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">API Key 管理</span>
            {siteKeys.length > 0 && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                {siteKeys.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingKeyId(null);
              setAddingKey((v) => !v);
            }}
            className="inline-flex items-center gap-0.5 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
          >
            {addingKey ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
            {addingKey ? "取消" : "新增 Key"}
          </button>
        </div>

        {/* Inline Add Key Form */}
        {addingKey && (
          <div className="mt-2.5 space-y-2 border-l-2 border-blue-500 bg-blue-50/35 py-2 pl-2.5 pr-1 dark:bg-blue-950/20">
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <input
                type="text"
                value={newKeyForm.label}
                onChange={(e) => setNewKeyForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="Key 名称（如 Claude 专用）"
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="text"
                value={newKeyForm.groupName}
                onChange={(e) => setNewKeyForm((f) => ({ ...f, groupName: e.target.value }))}
                placeholder="分组名（选填如 default）"
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <input
              ref={addKeyInputRef}
              type="password"
              value={newKeyForm.apiKey}
              onChange={(e) => setNewKeyForm((f) => ({ ...f, apiKey: e.target.value }))}
              placeholder="粘贴 sk-... 新令牌"
              className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_92px_auto]">
              <input
                type="text"
                value={newKeyForm.model}
                onChange={(e) => setNewKeyForm((f) => ({ ...f, model: e.target.value }))}
                placeholder="测试模型"
                className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
              <select
                value={newKeyForm.protocol}
                onChange={(e) =>
                  setNewKeyForm((f) => ({ ...f, protocol: e.target.value as "openai" | "anthropic" }))
                }
                className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11.5px] dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
              </select>
              <button
                type="button"
                onClick={handleConfirmAddKey}
                className="rounded-md bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700"
              >
                保存
              </button>
            </div>
          </div>
        )}

        {siteKeys.length === 0 ? (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-dashed border-slate-200 pt-2.5 text-[11.5px] text-slate-400 dark:border-slate-800">
            <span>暂未保存 API Key</span>
            <button
              type="button"
              onClick={() =>
                window.open(`https://${entry.domain}/token`, `rc_tok_${entry.domain}`, "width=1080,height=760,noopener")
              }
              className="font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              前往令牌页获取 ↗
            </button>
          </div>
        ) : (
          <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800/80">
            {siteKeys.map((k, idx) => {
              const revKey = `key:${entry.domain}:${k.id}`;
              const isRev = Boolean(revealed[revKey]);
              const tId = `${entry.domain}:${k.id}`;
              const isTesting = Boolean(testingMap[tId]);
              const isEditingThisKey = editingKeyId === k.id;
              const ccSnippet = configBaseUrl ? buildClaudeCodeQuickEnv(configBaseUrl, k.apiKey, k.model) : null;
              const envSnippet = configBaseUrl ? buildOpenAiQuickEnv(configBaseUrl, k.apiKey, k.model) : null;

              return (
                <div key={k.id} className="py-2.5 first:pt-1.5 last:pb-0 space-y-1.5">
                  {isEditingThisKey ? (
                    <div className="space-y-1.5 border-l-2 border-blue-500 pl-2.5">
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={editKeyForm.label}
                          onChange={(e) => setEditKeyForm((f) => ({ ...f, label: e.target.value }))}
                          placeholder="Key 名称"
                          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                        />
                        <input
                          type="text"
                          value={editKeyForm.groupName}
                          onChange={(e) => setEditKeyForm((f) => ({ ...f, groupName: e.target.value }))}
                          placeholder="分组名"
                          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                      <div className="relative flex items-center">
                        <input
                          type={showEditKeySecret ? "text" : "password"}
                          value={editKeyForm.apiKey}
                          onChange={(e) => setEditKeyForm((f) => ({ ...f, apiKey: e.target.value }))}
                          placeholder="sk-..."
                          className="w-full rounded-md border border-slate-200 bg-slate-50 py-1 pl-2 pr-8 font-mono text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={() => setShowEditKeySecret((s) => !s)}
                          title={showEditKeySecret ? "隐藏 Key 明文" : "查看 Key 明文"}
                          aria-label={showEditKeySecret ? "隐藏 Key 明文" : "查看 Key 明文"}
                          className="absolute right-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          {showEditKeySecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                      <div className="grid grid-cols-[1fr_92px] gap-1.5">
                        <input
                          type="text"
                          value={editKeyForm.model}
                          onChange={(e) => setEditKeyForm((f) => ({ ...f, model: e.target.value }))}
                          placeholder="默认测试模型"
                          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                        />
                        <select
                          value={editKeyForm.protocol}
                          onChange={(e) =>
                            setEditKeyForm((f) => ({ ...f, protocol: e.target.value as "openai" | "anthropic" }))
                          }
                          className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11.5px] dark:border-slate-700 dark:bg-slate-950"
                        >
                          <option value="openai">OpenAI</option>
                          <option value="anthropic">Anthropic</option>
                        </select>
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingKeyId(null)}
                          className="rounded px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => saveEditKey(k.id)}
                          className="rounded bg-blue-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                        >
                          保存修改
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Key Meta Header */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                            {k.label}
                          </span>
                          {idx === 0 && siteKeys.length > 1 && (
                            <span className="rounded bg-blue-50 px-1 py-[0.5px] text-[9.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                              主用
                            </span>
                          )}
                          {k.groupName && (
                            <span className="rounded bg-slate-100 px-1.5 py-[0.5px] text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {k.groupName}
                            </span>
                          )}
                          <span className="font-mono text-[10px] text-slate-400">
                            {k.protocol === "anthropic" ? "Anthropic" : "OpenAI"}
                          </span>
                          {k.model && (
                            <span className="truncate max-w-[130px] font-mono text-[10px] text-slate-400" title={k.model}>
                              · {k.model}
                            </span>
                          )}
                        </div>

                        {k.lastTest ? (
                          <span
                            className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-semibold tnum ${
                              k.lastTest.ok
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                            }`}
                            title={k.lastTest.error || (k.lastTest.returnedModel ? `返回模型：${k.lastTest.returnedModel}` : undefined)}
                          >
                            {k.lastTest.ok ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <XCircle className="h-3 w-3" />
                            )}
                            {k.lastTest.ok ? fmtSecZh(k.lastTest.elapsedMs) : `HTTP ${k.lastTest.httpStatus || "超时"}`}
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-slate-400">未测</span>
                        )}
                      </div>

                      {/* Key Value Line */}
                      <div className="flex min-w-0 items-center gap-1 rounded-md bg-slate-50 px-2 py-1 font-mono text-[11px] dark:bg-slate-950/80">
                        <span
                          className={`min-w-0 flex-1 text-slate-700 dark:text-slate-200 ${
                            isRev ? "break-all" : "truncate"
                          }`}
                        >
                          {isRev ? k.apiKey : maskSecret(k.apiKey)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setRevealed((p) => ({ ...p, [revKey]: !p[revKey] }))}
                          className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          title={isRev ? "隐藏明文" : "查看明文"}
                        >
                          {isRev ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onCopy(`raw:${tId}`, k.apiKey, `已复制 ${displayName} · ${k.label}`)}
                          className="shrink-0 rounded p-1 text-slate-500 hover:text-blue-600"
                          title="复制 Key"
                        >
                          {copiedId === `raw:${tId}` ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      {/* Key Actions Bar */}
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          disabled={isTesting}
                          onClick={() => void onRunKeyTest(entry, k)}
                          className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-0.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                        >
                          {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                          {isTesting ? "测速中" : "测速"}
                        </button>

                        <button
                          type="button"
                          disabled={!configBaseUrl}
                          onClick={() => onOpenClientConfig(entry, k)}
                          className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-1.5 py-0.5 font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
                        >
                          <Terminal className="h-3 w-3" />
                          配端
                        </button>

                        {ccSnippet && (
                          <button
                            type="button"
                            onClick={() =>
                              void onCopy(`cc:${tId}`, ccSnippet, `已复制 ${displayName} (${k.label}) Claude Code 配置`)
                            }
                            className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-1.5 py-0.5 font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300"
                          >
                            {copiedId === `cc:${tId}` ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            CC
                          </button>
                        )}

                        {envSnippet && (
                          <button
                            type="button"
                            onClick={() =>
                              void onCopy(`env:${tId}`, envSnippet, `已复制 ${displayName} (${k.label}) .env 配置`)
                            }
                            className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-1.5 py-0.5 font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300"
                          >
                            {copiedId === `env:${tId}` ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            .env
                          </button>
                        )}

                        {configBaseUrl && (
                          <Link
                            href={`/playground?mode=byok&baseUrl=${encodeURIComponent(configBaseUrl)}&name=${encodeURIComponent(displayName)}&model=${encodeURIComponent(k.model || entry.model || "deepseek-v3.2")}`}
                            className="rounded px-1.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                          >
                            沙盒 PK ↗
                          </Link>
                        )}

                        <div className="ml-auto flex items-center gap-1">
                          {idx > 0 && (
                            <button
                              type="button"
                              onClick={() => handleSetPrimaryKey(k.id)}
                              title="设为主 Key"
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 hover:bg-amber-50 hover:text-amber-700 dark:text-slate-400"
                            >
                              <Star className="h-3 w-3" />
                              设主用
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => startEditKey(k)}
                            title="编辑此 Key"
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
                          >
                            <Edit3 className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              appStore.removeKeyFromSite(entry.domain, k.id);
                              onToast(`已从本地密码本移出 ${displayName} 的 ${k.label}（原站未吊销）`);
                            }}
                            title="从本地密码本移除此 Key"
                            aria-label="从本地密码本移除此 Key"
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {/* Dead-Key Fallback Routing */}
                      {k.lastTest && !k.lastTest.ok && (() => {
                        const fallbackKey =
                          healthyFallbackKeys.find((h) => h.domain !== entry.domain) ??
                          healthyFallbackKeys.find((h) => h.domain === entry.domain && h.keyId !== k.id) ??
                          null;
                        return (
                          <div className="flex flex-wrap items-center justify-between gap-1.5 border-l-2 border-rose-400 bg-rose-50/70 px-2 py-1 text-[11px] dark:border-rose-800 dark:bg-rose-950/35">
                            <span className="font-medium text-rose-700 dark:text-rose-300">
                              测速异常{k.lastTest.httpStatus ? ` (HTTP ${k.lastTest.httpStatus})` : ""}
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                              {fallbackKey && (
                                <Link
                                  href={buildFallbackSetupHref(fallbackKey)}
                                  className="font-semibold text-blue-700 hover:underline dark:text-blue-300"
                                >
                                  切备用（{fallbackKey.siteName}）→
                                </Link>
                              )}
                              <Link href="/free" className="font-medium text-emerald-700 hover:underline dark:text-emerald-300">
                                公益站
                              </Link>
                              <Link href="/api" className="font-medium text-indigo-700 hover:underline dark:text-indigo-300">
                                自营通道
                              </Link>
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 3: 配置与快捷操作 */}
      <div className="px-3.5 py-3 space-y-2.5 text-[11.5px]">
        {/* Tags Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">站点标签</span>
          <div className="flex flex-wrap items-center gap-1">
            {VAULT_TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                onClick={() => appStore.upsertVault({ ...entry, tag: entry.tag === tg ? "" : tg })}
                className={`rounded px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                  entry.tag === tg
                    ? "bg-blue-600 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {tg}
              </button>
            ))}
          </div>
        </div>

        {/* Quick Client & External Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!configBaseUrl}
            onClick={() => onOpenClientConfig(entry)}
            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-45 dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            <Terminal className="h-3 w-3" />
            配客户端 ↗
          </button>

          {primaryCcSnippet && (
            <button
              type="button"
              onClick={() => void onCopy(`ins-cc:${entry.domain}`, primaryCcSnippet, `已复制 ${displayName} Claude Code 环境变量`)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {copiedId === `ins-cc:${entry.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              复制 Claude Code
            </button>
          )}

          {primaryEnvSnippet && (
            <button
              type="button"
              onClick={() => void onCopy(`ins-env:${entry.domain}`, primaryEnvSnippet, `已复制 ${displayName} OpenAI .env`)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {copiedId === `ins-env:${entry.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              复制 OpenAI .env
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px]">
          <button
            type="button"
            onClick={() =>
              window.open(
                `https://${entry.domain}/${curStatus === "registered" ? "register" : "login"}`,
                `rc_login_${entry.domain}`,
                "width=1080,height=760,noopener",
              )
            }
            className="font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
          >
            {curStatus === "registered" ? "去官网注册 ↗" : "登录官网 ↗"}
          </button>
          <button
            type="button"
            onClick={() =>
              window.open(`https://${entry.domain}/token`, `rc_tok_${entry.domain}`, "width=1080,height=760,noopener")
            }
            className="font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
          >
            令牌页 ↗
          </button>
          {hasModelOrKey ? (
            <Link
              href={productionAltHref(recordedModel, true)}
              className={`font-semibold hover:underline ${
                needsAlternative
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-emerald-700 dark:text-emerald-400"
              }`}
            >
              找更便宜平替 ↗
            </Link>
          ) : needsAlternative ? (
            <Link
              href={reliableAlternativesHref(alternativeModel || undefined)}
              className="font-semibold text-blue-600 hover:underline dark:text-blue-300"
            >
              找同模型平替 →
            </Link>
          ) : null}
        </div>

        {/* Danger Zone with 2-step Guard */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
          {confirmDelete ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-rose-700 dark:text-rose-300">
                仅从本地密码本移出（不删除原站账号）？
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded border border-slate-200 px-2 py-0.5 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    appStore.removeVault(entry.domain);
                    onDeleted(entry.domain);
                    onToast(`已从密码本移出 ${displayName}（原站账号/Key 需在原站处理）`);
                  }}
                  className="rounded bg-rose-600 px-2.5 py-0.5 font-semibold text-white hover:bg-rose-700"
                >
                  确认移出
                </button>
              </div>
            </div>
          ) : (
            <>
              <span className="text-[10.5px] text-slate-400">
                仅存本地加密密码本 · 删除不影响原站
              </span>
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3 w-3" />
                删除站点
              </button>
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
