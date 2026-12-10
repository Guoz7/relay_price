import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Grid2x2,
  KeyRound,
  LayoutPanelLeft,
  Lightbulb,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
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
  fetchSiteDetail,
  fetchSiteHistory,
  fetchSiteIntel,
  getCachedReveal,
  isMaskedDomain,
  postSiteIntel,
  probeSiteEmbed,
  reportSiteTelemetry,
  revealSite,
  verifyApiKey,
} from "../lib/api";
import {
  appStore,
  type OpenSiteTab,
  resolveManagedSitePassword,
  useAppStore,
  type VaultEntry,
  type WorkspaceLayout,
} from "../lib/store";
import { type CaptureCategory, CaptureRedactorModal } from "./CaptureRedactorModal";
import { ExtensionInstallModal } from "./ExtensionInstallModal";

const TOPUP_PRESETS = ["¥1=$1", "¥2=$1", "¥5=$1", "¥7.3=$1"];
const MIN_TOPUP_PRESETS = ["¥1起充", "¥5起充", "¥10起充", "¥50起充"];
const PAY_OPTIONS = ["支付宝", "微信", "USDT", "卡密", "银行卡/Stripe"];
const GATE_OPTIONS = ["直接注册", "需邮箱验证", "需邀请码", "需实名", "暂停注册"];
const LINE_TAGS = ["官转稳定", "Claude Code 可用", "有真缓存", "客服响应快", "偶发限流", "疑似降智/慢"];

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
  onOpenExtModal: () => void;
  onAutofillNotify: (msg: string) => void;
  onFocus: () => void;
  onCapture: () => void;
}

/**
 * Single lag-free site viewport:
 * - Safely waits for rp_... / masked domain reveal before loading any iframe or probe
 * - When RelayPrice Chrome Companion is connected, skips X-Frame-Options probe block screen and enables 1-click local autofill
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
  onOpenExtModal,
  onAutofillNotify,
  onFocus,
  onCapture,
}: SiteViewportProps) {
  const [frameKey, setFrameKey] = useState(0);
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
    setAutofilledFlash(true);
    setTimeout(() => setAutofilledFlash((cur) => (cur ? false : cur)), 2200);
    onAutofillNotify(`⚡ 已向 ${tab.name} 窗口本地填入账号与专属密码（不自动提交、不碰验证码）`);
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
          <button
            type="button"
            disabled={isUnresolved}
            onClick={(e) => {
              e.stopPropagation();
              openStandalone("/register");
            }}
            title={`打开 ${tab.name} 注册页`}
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
              openStandalone("/token");
            }}
            title={`打开 ${tab.name} 令牌/Key 管理页`}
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
            className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300"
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
            className="rounded-md p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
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
              className={`rounded-md p-1 transition-colors ${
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
                ? "伴侣独立真窗原生打开：原生 Cookie / 畅过 Turnstile 人机盾 / 照样支持一键本地填表与回填 API Key"
                : "独立弹出窗口原生打开（升级伴侣 v1.1.0 可在真窗内继续自动填表与回填 Key）"
            }
            className="inline-flex items-center gap-0.5 rounded-md bg-blue-600 px-1.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <ExternalLink className="h-3 w-3" />
            {!compact && <span>真窗</span>}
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

      {/* Viewport Body */}
      <div
        className="relative flex-1 min-h-0 overflow-hidden bg-white dark:bg-slate-950"
        style={{ clipPath: "inset(0)" }}
      >
        {tab.paused ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <Pause className="h-7 w-7 text-slate-300" />
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300">已暂停画面渲染，零 CPU 占用</p>
            <p className="text-[11px] text-slate-400">右侧参谋建议、测 Key 与资料收集仍可正常使用</p>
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
              src={targetUrl}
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
              <span className={compact ? "hidden xl:inline" : ""}>（Cookie 不掉线 · 支持自动填表与回填 Key）</span>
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
    authToken,
  } = useAppStore();
  const qc = useQueryClient();

  const [sideTab, setSideTab] = useState<"advisor" | "intel" | "vault">("advisor");
  const [captureOpen, setCaptureOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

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
  const [keyDrafts, setKeyDrafts] = useState<
    Record<string, { accountEmail: string; apiKey: string; model: string; protocol: "openai" | "anthropic"; note: string }>
  >({});
  const [revealedDomains, setRevealedDomains] = useState<Record<string, boolean>>({});
  const [testingDomains, setTestingDomains] = useState<Record<string, boolean>>({});
  const [batchTesting, setBatchTesting] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  // Crowd intel form state
  const [intelCat, setIntelCat] = useState<CaptureCategory>("pricing");
  const [topupActual, setTopupActual] = useState("");
  const [minTopup, setMinTopup] = useState("");
  const [payments, setPayments] = useState<string[]>([]);
  const [registerGate, setRegisterGate] = useState("");
  const [trialBonus, setTrialBonus] = useState("");
  const [lineTags, setLineTags] = useState<string[]>([]);
  const [intelNotes, setIntelNotes] = useState("");
  const [attachedShot, setAttachedShot] = useState<string | null>(null);
  const [intelMsg, setIntelMsg] = useState<string | null>(null);
  const [intelErr, setIntelErr] = useState<string | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [probeFreeBusy, setProbeFreeBusy] = useState(false);
  const [discoveredFreeModelsByDomain, setDiscoveredFreeModelsByDomain] = useState<Record<string, string[]>>({});
  const [freeProbeResultByDomain, setFreeProbeResultByDomain] = useState<
    Record<
      string,
      {
        ok: boolean;
        loggedIn: boolean;
        modelUsed?: string;
        httpStatus?: number;
        ttftMs?: number;
        elapsedMs?: number;
        hasResponseId?: boolean;
        freeModels?: string[];
        errorPreview?: string;
        reason: string;
        telemetrySubmitted?: boolean;
        checkedAt: string;
      }
    >
  >({});
  const inspectTimerRef = useRef<number | null>(null);
  const freeProbeTimerRef = useRef<number | null>(null);

  const activeTab = useMemo(
    () => workspaceTabs.find((t) => t.domain === workspaceActive) ?? workspaceTabs[0] ?? null,
    [workspaceTabs, workspaceActive],
  );
  const activeDomain = activeTab?.domain ?? "";
  const activeDomainRef = useRef(activeDomain);
  activeDomainRef.current = activeDomain;
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;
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

        setKeyDrafts((prev) => ({
          ...prev,
          [targetDom]: {
            accountEmail: prev[targetDom]?.accountEmail ?? saved?.accountEmail ?? "",
            apiKey,
            model: prev[targetDom]?.model ?? saved?.model ?? "claude-sonnet-5-5",
            protocol: prev[targetDom]?.protocol ?? saved?.protocol ?? "openai",
            note: prev[targetDom]?.note ?? saved?.note ?? "",
          },
        }));
        setSideTab("vault");
        setSidebarOpen(true);

        const notice = `⚡ 已捕获并回填 ${targetName} 的 API Key（${apiKey.slice(0, 8)}…），点右侧「保存并测速」即可验证`;
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 6500);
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
        const tabs = appStore.getSnapshot().workspaceTabs;
        const hostBrand = host ? getBrandRootLabel(host) : "";
        const matchedTab =
          (reqDomain ? tabs.find((t) => t.domain.toLowerCase() === reqDomain) : undefined) ||
          tabs.find((t) => t.domain.toLowerCase() === host) ||
          (hostBrand.length >= 3 ? tabs.find((t) => getBrandRootLabel(t.domain) === hostBrand) : undefined);
        const label = matchedTab?.name || reqDomain || host || "目标站点";
        const notice = ok
          ? `⚡ 已为 ${label} 本地填入 ${filledCount} 项（${fields.join(" / ") || "账号/密码"}），请自行完成验证码并提交`
          : `未在 ${label} 当前页面检测到注册/登录输入框，请先切到注册或登录页后再点「⚡ 本地填表」`;
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5000);
      } else if (msg.type === "RELAYPRICE_MANAGED_WINDOW_RESULT") {
        const action = msg.action === "tile" ? "tile" : "open";
        const ok = Boolean(msg.ok);
        if (action === "tile") {
          const count = typeof msg.openedCount === "number" ? msg.openedCount : 0;
          const notice = ok
            ? `⚡ 已用伴侣真窗平铺 ${count} 个原生窗口（原生 Cookie / 过 Turnstile 盾 / 支持一键本地填表与回填 Key）`
            : "伴侣真窗平铺未完成，请确认已升级至伴侣 v1.1.0 并刷新本页后重试";
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5500);
        } else {
          const dom = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
          const matched = appStore.getSnapshot().workspaceTabs.find((t) => t.domain.toLowerCase() === dom);
          const label = matched?.name || dom || "目标站点";
          const reused = Boolean(msg.reused);
          const notice = ok
            ? reused
              ? `⚡ 已聚焦 ${label} 伴侣真窗（可直接一键填表或登录后回填 Key）`
              : `⚡ 已在伴侣真窗中原生打开 ${label}（支持原生 Cookie、过人机盾、一键填表与回填 Key）`
            : `未能通过伴侣真窗打开 ${label}，请刷新本页激活 v1.1.0 插件后重试`;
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
              ? "请先在左侧站内窗口或伴侣真窗打开目标站点后再点「免充值读本号资料」"
              : "暂未读取到站内接口数据，请升级伴侣扩展至 v1.4.0 或切到站点充值页后重试";
          setWorkspaceNotice(notice);
          setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 5500);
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

        const loggedIn = Boolean(msg.loggedIn);
        const rateHint = typeof msg.topupActualHint === "string" ? msg.topupActualHint.trim() : "";
        const minHint = typeof msg.minTopupHint === "string" ? msg.minTopupHint.trim() : "";
        const trialHint = typeof msg.trialBonusHint === "string" ? msg.trialBonusHint.trim() : "";
        const gateHint = typeof msg.registerGate === "string" ? msg.registerGate.trim() : "";
        const payList = Array.isArray(msg.payMethods)
          ? msg.payMethods.filter((p): p is string => typeof p === "string" && PAY_OPTIONS.includes(p))
          : [];
        const freeModels = Array.isArray(msg.freeModels)
          ? msg.freeModels.filter((m): m is string => typeof m === "string" && m.trim().length > 0).slice(0, 5)
          : [];
        const rawSummary = typeof msg.summaryNote === "string" ? msg.summaryNote.trim() : "";
        const summaryNote =
          freeModels.length > 0 && rawSummary && !rawSummary.includes("0元可测模型")
            ? `${rawSummary} · 0元可测模型:${freeModels.join("、")}`
            : rawSummary;

        if (loggedIn && targetDom) {
          setDiscoveredFreeModelsByDomain((prev) => ({ ...prev, [targetDom]: freeModels }));
        }
        if (rateHint) setTopupActual(rateHint);
        if (minHint) setMinTopup(minHint);
        if (payList.length > 0) setPayments(Array.from(new Set(payList)));
        if (gateHint && GATE_OPTIONS.includes(gateHint)) setRegisterGate(gateHint);
        if (trialHint) setTrialBonus(trialHint);
        if (summaryNote) {
          setIntelNotes((prev) => {
            const cleaned = prev.trim();
            if (!cleaned) return summaryNote;
            if (cleaned.includes(summaryNote)) return cleaned;
            return `${summaryNote}\n${cleaned}`.slice(0, 500);
          });
        }
        setSideTab("intel");
        setSidebarOpen(true);

        const notice = loggedIn
          ? freeModels.length > 0
            ? `⚡ 已读取免费账号一手资料，并发现 ${freeModels.length} 款 ¥0 可测模型（${freeModels.slice(0, 2).join("、")}），可直接点「🧪 0元免费验活」`
            : "⚡ 已通过免费账号读取本站一手资料（暂未发现 ¥0 免费模型，仍可直接查看汇率/起充/分组/可用模型数）"
          : "⚡ 已读取公开页资料（若想一并读取新号赠送体验金、可用分组与 0 元可测模型，请先用免费号登录再点一次）";
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 6500);
      } else if (msg.type === "RELAYPRICE_FREE_PROBE_RESULT") {
        if (freeProbeTimerRef.current) {
          window.clearTimeout(freeProbeTimerRef.current);
          freeProbeTimerRef.current = null;
        }
        setProbeFreeBusy(false);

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
        const loggedIn = Boolean(msg.loggedIn);
        const modelUsed = typeof msg.modelUsed === "string" ? msg.modelUsed.trim() : undefined;
        const httpStatus = typeof msg.httpStatus === "number" ? Math.round(msg.httpStatus) : undefined;
        const ttftMs =
          typeof msg.ttftMs === "number" && Number.isFinite(msg.ttftMs) ? Math.round(msg.ttftMs) : undefined;
        const elapsedMs =
          typeof msg.elapsedMs === "number" && Number.isFinite(msg.elapsedMs) ? Math.round(msg.elapsedMs) : undefined;
        const hasResponseId = typeof msg.hasResponseId === "boolean" ? msg.hasResponseId : undefined;
        const freeModels = Array.isArray(msg.freeModels)
          ? msg.freeModels.filter((m): m is string => typeof m === "string" && m.trim().length > 0).slice(0, 5)
          : undefined;
        const errorPreview = typeof msg.errorPreview === "string" ? msg.errorPreview.trim() : undefined;
        const reason = typeof msg.reason === "string" ? msg.reason : "unknown";

        if (targetDom) {
          if (loggedIn && freeModels) {
            setDiscoveredFreeModelsByDomain((prev) => ({ ...prev, [targetDom]: freeModels }));
          }
          setFreeProbeResultByDomain((prev) => ({
            ...prev,
            [targetDom]: {
              ok,
              loggedIn,
              modelUsed,
              httpStatus,
              ttftMs,
              elapsedMs,
              hasResponseId,
              freeModels,
              errorPreview,
              reason,
              checkedAt: new Date().toISOString(),
            },
          }));
        }

        setSideTab("intel");
        setSidebarOpen(true);

        const latencyMs = ttftMs ?? elapsedMs ?? 0;
        if (targetDom && (ok || (httpStatus !== undefined && httpStatus > 0))) {
          appStore.logMonitor({
            domain: targetDom,
            name: targetName,
            kind: "key_test",
            ok,
            ms: latencyMs,
            detail: ok
              ? `[0元免费验活] ${modelUsed || "免费模型"} 通畅 · 首字 ${fmtSecZh(latencyMs)}`
              : `[0元免费验活] ${modelUsed || "免费模型"} 异常 (HTTP ${httpStatus || "连接失败"}): ${(errorPreview || reason).slice(0, 60)}`,
          });
        } else if (targetDom) {
          appStore.logMonitor({
            domain: targetDom,
            name: targetName,
            kind: "key_test",
            ok: false,
            ms: 0,
            detail: `[0元免费验活] 未执行 (${reason})`,
          });
        }

        const shouldSendTelemetry = Boolean(
          authTokenRef.current &&
            targetDom &&
            modelUsed &&
            (ok || (httpStatus !== undefined && httpStatus > 0)),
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
              if (r?.ok) {
                setFreeProbeResultByDomain((prev) => {
                  const cur = prev[targetDom];
                  return cur ? { ...prev, [targetDom]: { ...cur, telemetrySubmitted: true } } : prev;
                });
                void qcRef.current.invalidateQueries({ queryKey: ["site-telemetry"] });
              }
            })
            .catch(() => {
              // Gracefully ignore 401/network errors when not logged into RelayPrice
            });
        }

        let notice = "";
        if (ok) {
          notice = `🧪 免费验活通过：${targetName} · ${modelUsed || "免费模型"} · 首字 ${fmtSecZh(latencyMs)}`;
        } else if (reason === "no_matching_frame") {
          notice = "请先在左侧站内窗口或伴侣真窗打开目标站点后再点「🧪 0元免费验活」";
        } else if (!loggedIn || reason === "not_logged_in") {
          notice = `请先在左侧窗口或伴侣真窗登录 ${targetName} 免费账号（无需充值），再点「🧪 0元免费验活」`;
        } else if (reason === "no_free_model") {
          notice = `${targetName} 本账号未发现严格 ¥0 免费模型，可去站点切免费分组或在「Key 管理」贴测试 Key`;
        } else if (reason === "no_active_token") {
          notice = `${targetName} 已发现 ¥0 模型，但账号内尚无可用的启用令牌（请先去站点「令牌」页新建 1 个令牌）`;
        } else {
          notice = `🧪 免费验活失败 (HTTP ${httpStatus || "超时"}): ${errorPreview || reason}`;
        }
        setWorkspaceNotice(notice);
        setTimeout(() => setWorkspaceNotice((cur) => (cur === notice ? null : cur)), 6500);
      }
    };

    window.addEventListener("message", onMessage);
    window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
    return () => {
      window.removeEventListener("message", onMessage);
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
    if (!activeDomain) return;
    setIntelMsg(null);
    setIntelErr(null);
    setAttachedShot(null);
  }, [activeDomain]);

  useEffect(() => {
    setKeyDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const t of workspaceTabs) {
        if (!next[t.domain]) {
          const saved = vault.find((v) => v.domain === t.domain);
          next[t.domain] = {
            accountEmail: saved?.accountEmail || "",
            apiKey: saved?.apiKey || "",
            model: saved?.model || "claude-sonnet-5-5",
            protocol: saved?.protocol || "openai",
            note: saved?.note || "",
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [workspaceTabs, vault]);

  // Fetch live D1 site profile + peers + community intel for the focused station!
  const { data: siteDetail } = useQuery({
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

  const intelMut = useMutation({
    mutationFn: () =>
      postSiteIntel(activeDomain, {
        category: intelCat,
        topupActual: topupActual.trim(),
        minTopup: minTopup.trim(),
        payments,
        registerGate: registerGate.trim(),
        trialBonus: trialBonus.trim(),
        lineTags,
        notes: intelNotes.trim(),
        screenshotWebp: attachedShot,
        walletRedacted: true,
      }),
    onSuccess: (res) => {
      if (res?.liveOverrideApplied && res.effectiveRateCny != null) {
        const gradeLabel = res.liveOverrideGrade === "L-A" ? "L-A 实测已核" : "L-B 交叉已核";
        setIntelMsg(
          `✅ 实测汇率 ¥${res.effectiveRateCny}=$1（${gradeLabel}）已实时生效！排行榜报价已自动更新`,
        );
        qc.invalidateQueries({ queryKey: ["market"] });
        qc.invalidateQueries({ queryKey: ["leaderboard"] });
        qc.invalidateQueries({ queryKey: ["site-detail"] });
        qc.invalidateQueries({ queryKey: ["model-detail"] });
        qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
      } else if (res?.crowdEligible && res.crowdAgreeingUsers != null && res.crowdNeededUsers != null) {
        const rem = Math.max(0, res.crowdNeededUsers - res.crowdAgreeingUsers);
        setIntelMsg(
          rem > 0
            ? `已记录你的实测汇率（当前 ${res.crowdAgreeingUsers}/${res.crowdNeededUsers} 位 7 天+ 用户一致，还差 ${rem} 位交叉确认即自动生效）`
            : "已匿名提交并同步到实时库，感谢共建真实档案！",
        );
      } else {
        setIntelMsg("已匿名提交并同步到实时库，感谢共建真实档案！");
      }
      setIntelErr(null);
      setTopupActual("");
      setMinTopup("");
      setPayments([]);
      setRegisterGate("");
      setTrialBonus("");
      setLineTags([]);
      setIntelNotes("");
      setAttachedShot(null);
      qc.invalidateQueries({ queryKey: ["site-intel", activeDomain] });
      if (activeTab) {
        appStore.logMonitor({
          domain: activeTab.domain,
          name: activeTab.name,
          kind: "intel",
          ok: true,
          ms: 0,
          detail: res?.liveOverrideApplied
            ? `实测汇率 ¥${res.effectiveRateCny}=$1 已实时生效`
            : "已提交站点实测资料与脱敏存证",
        });
      }
    },
    onError: (e: unknown) => {
      if (attachedShot && activeTab) {
        appStore.saveLocalCapture({
          domain: activeTab.domain,
          name: activeTab.name,
          category: intelCat,
          dataUrl: attachedShot,
          walletRedacted: true,
        });
      }
      setIntelErr(e instanceof Error ? e.message : "提交失败，请至少填写一项资料或附带脱敏截图");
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
    const usableW = availW - edgePad * 2;
    const usableH = availH - edgePad - bottomReserve;
    const cols = targets.length <= 1 ? 1 : 2;
    const rows = targets.length <= 2 ? 1 : 2;
    const winW = Math.max(420, Math.floor((usableW - gap * (cols - 1)) / cols));
    const winH = Math.max(360, Math.floor((usableH - gap * (rows - 1)) / rows));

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

  const getDraft = (domain: string) => {
    const saved = vault.find((v) => v.domain === domain);
    return (
      keyDrafts[domain] ?? {
        accountEmail: saved?.accountEmail || "",
        apiKey: saved?.apiKey || "",
        model: saved?.model || "claude-sonnet-5-5",
        protocol: saved?.protocol || "openai",
        note: saved?.note || "",
      }
    );
  };

  const updateDraft = (
    domain: string,
    patch: Partial<{ accountEmail: string; apiKey: string; model: string; protocol: "openai" | "anthropic"; note: string }>,
  ) => {
    setKeyDrafts((prev) => ({
      ...prev,
      [domain]: { ...getDraft(domain), ...patch },
    }));
  };

  const handleRealWorkbenchCapture = () => {
    appStore.openRealShowcase({
      sites: workspaceTabs.slice(0, 4).map((t) => ({ domain: t.domain, name: t.name })),
      style: "frame",
      caption: `实机同屏实测 ${Math.min(4, workspaceTabs.length)} 家 AI 中转站`,
    });
  };

  const runSingleKeyTest = async (tab: OpenSiteTab) => {
    if (tab.revealing || tab.domain.startsWith("rp_") || isMaskedDomain(tab.domain)) {
      setWorkspaceNotice(`${tab.name} 正在安全解锁站点地址，请稍候片刻再测速`);
      setTimeout(() => setWorkspaceNotice(null), 3500);
      return false;
    }
    const d = getDraft(tab.domain);
    const key = d.apiKey.trim();
    if (!key) {
      if (d.accountEmail.trim() || d.note.trim()) {
        appStore.upsertVault({
          domain: tab.domain,
          name: tab.name,
          baseUrl: `https://${tab.domain}`,
          apiKey: "",
          accountEmail: d.accountEmail.trim(),
          note: d.note.trim(),
          status: "registered",
        });
        setWorkspaceNotice(`已保存 ${tab.name} 的账号记录，填入 API Key 后即可一键测速`);
        setTimeout(() => setWorkspaceNotice(null), 3500);
        return false;
      }
      setSideTab("vault");
      setWorkspaceNotice(`请先在右侧「Key 管理」粘贴 ${tab.name} 的 sk-... 令牌再测速`);
      setTimeout(() => setWorkspaceNotice(null), 4000);
      return false;
    }
    const model = d.model.trim() || "claude-sonnet-5-5";
    const baseUrl = `https://${tab.domain}`;
    appStore.upsertVault({
      domain: tab.domain,
      name: tab.name,
      baseUrl,
      apiKey: key,
      accountEmail: d.accountEmail.trim(),
      note: d.note.trim(),
      model,
      protocol: d.protocol,
      status: "using",
    });
    setTestingDomains((prev) => ({ ...prev, [tab.domain]: true }));
    try {
      const out = await verifyApiKey({ baseUrl, apiKey: key, model, protocol: d.protocol });
      appStore.updateVaultTest(tab.domain, {
        ok: out.ok,
        elapsedMs: out.elapsedMs,
        httpStatus: out.httpStatus,
        model,
        returnedModel: out.returnedModel ?? null,
        error: out.error,
        testedAt: out.checkedAt || new Date().toISOString(),
      });
      appStore.logMonitor({
        domain: tab.domain,
        name: tab.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${model} 通畅 · ${fmtSecZh(out.elapsedMs)}`
          : `测试失败 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
      });
      return out.ok;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络请求失败";
      appStore.updateVaultTest(tab.domain, {
        ok: false,
        elapsedMs: 0,
        httpStatus: 0,
        model,
        error: msg,
        testedAt: new Date().toISOString(),
      });
      return false;
    } finally {
      setTestingDomains((prev) => ({ ...prev, [tab.domain]: false }));
    }
  };

  const handleBatchTestOpenTabs = async () => {
    const withKeys = workspaceTabs.filter((t) => getDraft(t.domain).apiKey.trim().length > 0);
    if (withKeys.length === 0) {
      setSideTab("vault");
      setWorkspaceNotice("当前同屏站点还没有填入 Key：点站点卡片「注册↗」或右上「更多 → 并排注册」拿令牌，贴入右侧「Key 管理」即可一键测速");
      setTimeout(() => setWorkspaceNotice(null), 5500);
      return;
    }
    setSideTab("vault");
    setBatchTesting(true);
    try {
      const results = await Promise.all(withKeys.map((t) => runSingleKeyTest(t)));
      const passCount = results.filter(Boolean).length;
      setWorkspaceNotice(`并发测速完成：${passCount}/${withKeys.length} 家 Key 连通正常，已写入本机实测成绩（可一键生成宣传海报）`);
      setTimeout(() => setWorkspaceNotice(null), 5500);
    } finally {
      setBatchTesting(false);
    }
  };

  const copySnippet = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKeyId(id);
      setTimeout(() => setCopiedKeyId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  // Compute dynamic smart sidebar advice from live D1 station telemetry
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
      if (out.length >= 4) break;
    }
    return out;
  }, [siteHistory?.peers, st?.name, activeTab?.name, activeDomain]);
  const advice = (() => {
    if (!st) {
      return {
        tone: "blue" as const,
        headline: "正在读取全网 30 天监控档案…",
        checks: [
          "参考价：核对官网标称充值汇率与实际模型单价是否一致",
          "在线与速度：拿回 API Key 后点顶栏「测全部 Key」即可实测延迟",
          "充值/支付提醒：建议先用免费额度或最低起充金额试水",
        ],
        techDetails: [] as string[],
      };
    }
    const isProbed = st.verifLevel === "L2+" || st.verifLevel === "L4+";
    const isUnstable = (st.uptime30d != null && st.uptime30d < 95) || st.stabilityScore < 80;
    const isSlow = st.medianMs != null && st.medianMs > 3000;

    const dp = (st.deepProfile || {}) as Record<string, any>;
    const bil = dp.billing || {};
    const cap = dp.capabilities || {};
    const inf = dp.infra || {};
    const sup = dp.support || {};

    // Top 3 plain-Chinese consumer checklist items
    const priceCheck =
      st.topupPrice != null
        ? `参考价：官网标称充 ¥${Number(st.topupPrice.toFixed(2))} = $1，进充值页核对实际付款是否一致`
        : "参考价：暂未公开充值比例，请参考上方旗舰月估并进官网充值页确认";

    const speedDesc = st.verifTtftMs
      ? `实测首字约 ${fmtSecZh(st.verifTtftMs)}`
      : st.medianMs
        ? `中位响应约 ${fmtSecZh(st.medianMs)}`
        : "响应监测中";
    const uptimeDesc = st.uptime30d != null ? `30天在线 ${Math.round(st.uptime30d)}%` : "30天持续监测中";
    const healthCheck = `在线与速度：${uptimeDesc} · ${speedDesc}${isProbed ? "（已实测核验）" : "，拿到 Key 后点「测全部 Key」可立即验真"}`;

    const payParts: string[] = [];
    if (Array.isArray(bil.payMethods) && bil.payMethods.length > 0) {
      payParts.push(`支持 ${bil.payMethods.join(" / ")}`);
    } else {
      payParts.push("支持方式请以官网充值页为准");
    }
    if (bil.minTopup) payParts.push(`起充 ${bil.minTopup}`);
    if (st.hasCaveatGroups) payParts.push("含低价特惠分组，建 Key 注意选组");
    if (bil.quotaExpireEnabled) {
      payParts.push(`额度有有效期${bil.quotaExpireDays ? `（${bil.quotaExpireDays}天）` : ""}`);
    }
    if (cap.mainlandIpBlock) payParts.push("注意部分节点限制大陆直连 IP");
    const payCheck = `充值/支付提醒：${payParts.join("；")}，建议先小额试水`;

    const checks = [priceCheck, healthCheck, payCheck];

    // Technical / Ops details tucked neatly into collapsed <details>
    const techDetails: string[] = [];
    techDetails.push(
      `协议接口：${st.endpoints.includes("anthropic") ? "支持原生 Anthropic 协议（可直接用于 Claude Code / Cursor）" : "仅标注 OpenAI 兼容端点，用于 Claude Code 建议先测 1 条对话"}`,
    );
    techDetails.push(
      st.hasCaveatGroups
        ? `分组配置：共 ${st.groupCount} 个分组（含特惠/逆向分组），建令牌时请确认分组倍率`
        : `分组配置：共 ${st.groupCount} 个纯常规分组`,
    );
    if (st.verifTps) techDetails.push(`实测输出速度：${st.verifTps} 字/秒`);
    if (inf.cdn || inf.countryLabel || inf.asn || cap.responsesApi || cap.corsEnabled) {
      techDetails.push(
        `线路画像：${[inf.cdn, inf.countryLabel, inf.asn ? `AS${inf.asn}` : null].filter(Boolean).join(" · ") || "常规线路"}${cap.responsesApi ? " · 支持 Codex Responses" : ""}${cap.corsEnabled ? " · 浏览器 CORS 直连" : ""}`,
      );
    }
    if (inf.statusPage?.url) {
      techDetails.push(
        `独立状态页：${inf.statusPage.engine || "监控面板"}${inf.statusPage.uptime24h != null ? `（24h ${inf.statusPage.uptime24h}%）` : ""}`,
      );
    }
    if (inf.ownerCluster && inf.ownerCluster.count >= 2) {
      techDetails.push(
        `同源集群提示：与 ${inf.ownerCluster.siblings?.slice(0, 2).join("、")} 等共 ${inf.ownerCluster.count} 站共享运营信号${inf.ownerCluster.signals?.length ? `（${inf.ownerCluster.signals.slice(0, 2).join("/")}）` : ""}`,
      );
    }
    if (sup.noticeExcerpt) {
      techDetails.push(`站内公告摘录：${String(sup.noticeExcerpt).slice(0, 72)}…`);
    }

    if (isUnstable || isSlow) {
      return {
        tone: "bad" as const,
        headline: `注意：近 30 天监测到${isUnstable ? `掉线波动（在线 ${Math.round(st.uptime30d ?? 0)}%）` : `接口偏慢（中位 ${fmtSecZh(st.medianMs)}）`}，强烈建议小额试水，勿一次大额充值。`,
        checks,
        techDetails,
      };
    }
    if (st.hasCaveatGroups) {
      return {
        tone: "warn" as const,
        headline: `性价比较高但含低价特惠分组；建议同时把下方 1 家纯常规站拉进「2分屏」并排对比后再决定充值。`,
        checks,
        techDetails,
      };
    }
    if (st.trafficRank && st.trafficRank <= 500_000) {
      return {
        tone: "ok" as const,
        headline: `稳态热门大站（${fmtRank(st.trafficRank)} · 30天 ${Math.round(st.uptime30d ?? 100)}% 在线），适合作为主力候选；可顺手核对实际起充门槛与支付方式。`,
        checks,
        techDetails,
      };
    }
    return {
      tone: "blue" as const,
      headline: `30 天巡检表现稳定（${Math.round(st.uptime30d ?? 100)}% · 中位 ${fmtSecZh(st.medianMs) || "正常"}），建议先用最低起充金额配合「测全部 Key」验证真实速度。`,
      checks,
      techDetails,
    };
  })();

  const siteLogs = monitorLog.filter((m) => m.domain === activeDomain).slice(0, 8);
  const siteLocalCaps = localCaptures.filter((c) => c.domain === activeDomain);
  const communityIntel = siteIntel?.items ?? [];

  const toggleArr = (arr: string[], val: string, setter: (v: string[]) => void) => {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val].slice(0, 6));
  };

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

  return (
    <>
      {isMinimizedDock ? (
        <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-900 px-3.5 py-2 text-xs text-white shadow-2xl dark:border-slate-700">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <span className="font-bold">观察舱 · {workspaceTabs.length} 站运行中</span>
          <span className="hidden sm:inline max-w-[160px] truncate text-slate-300">
            ({workspaceTabs.map((t) => t.name).join(" / ")})
          </span>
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
      ) : null}

      {!isWorkspaceActive && workspaceNotice ? (
        <div className="fixed top-16 right-4 z-50 flex max-w-md items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-semibold text-blue-800 shadow-lg dark:border-blue-900 dark:bg-slate-900 dark:text-blue-200">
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
          isFullscreen ? "p-0" : "p-1.5 sm:p-2.5"
        }`}
      >
        <div
          ref={modalBoxRef}
          className={`flex flex-col overflow-hidden bg-slate-100 shadow-2xl dark:bg-slate-950 ${
            isFullscreen
              ? "h-screen w-screen max-w-none rounded-none border-0"
              : "h-[95vh] w-full max-w-[1680px] rounded-2xl border border-slate-200 dark:border-slate-800"
          }`}
        >
          {/* Top Multi-Site Workspace Chrome */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            {/* Multi-Site Tabs */}
            <div className="flex min-w-[160px] flex-1 items-center gap-1.5 overflow-x-auto">
              {workspaceTabs.map((t) => {
                const isAct = t.domain === activeTab.domain;
                return (
                  <div
                    key={t.domain}
                    className={`group flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                      isAct
                        ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/70 dark:text-blue-200"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => appStore.focusWorkspaceTab(t.domain)}
                      className="flex items-center gap-1.5 max-w-[124px]"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          t.paused ? "bg-slate-400" : t.revealing ? "bg-blue-500 animate-pulse" : "bg-emerald-500"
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
                  <form onSubmit={handleQuickAddSite} className="flex items-center gap-1 shrink-0">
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
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700"
                  >
                    <Plus className="h-3.5 w-3.5" /> 加站同屏
                  </button>
                ))}
            </div>

            {/* Layout & Global Workspace Controls (Wraps cleanly on narrow windows so nothing clips) */}
            <div className="flex flex-wrap items-center gap-1.5">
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
                    ? "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300"
                }
              >
                {companionExtVersion ? `⚡ 伴侣已连 v${companionExtVersion}` : "⚡ 装4窗伴侣"}
              </button>

              {isLegacyCompanion && (
                <button
                  type="button"
                  onClick={() => appStore.setExtInstallModalOpen(true)}
                  title="v1.0.0 在站点跨域名跳转（如 vsllm.com → vsllm.cc）时可能被 Chrome 拦截，点击升级 v1.1.0 彻底修复并解锁伴侣真窗"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-extrabold text-amber-800 shadow-xs hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/70 dark:text-amber-200 dark:hover:bg-amber-900/70"
                >
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>升级伴侣 v1.2.0（修跳转与防掉登录）</span>
                </button>
              )}

              {hasManagedWindow && workspaceTabs.length >= 1 && (
                <button
                  type="button"
                  onClick={() => handleTilePopups("")}
                  title={
                    workspaceTabs.length >= 2
                      ? `将当前 ${Math.min(4, workspaceTabs.length)} 个站点平铺为 Chrome 伴侣真窗（不重叠 / 原生 Cookie / 过 Turnstile 盾 / 支持一键填表与回填 Key）`
                      : "用 Chrome 伴侣真窗原生打开当前站点登录（彻底避免跨站 iframe 黑屏或提示「登录已过期」，照样支持一键填表与回填 Key）"
                  }
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                >
                  <LayoutPanelLeft className="h-3.5 w-3.5" />
                  <span>{workspaceTabs.length >= 2 ? "多窗真窗平铺" : "真窗登录（防掉线）"}</span>
                </button>
              )}

              <div className="inline-flex shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-800">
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
              <div ref={scaleMenuRef} className="relative inline-flex shrink-0 items-center rounded-lg border border-slate-200 bg-white text-xs dark:border-slate-700 dark:bg-slate-800">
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
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold transition-colors ${
                    isFullscreen
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                  <span className="hidden xl:inline">{isFullscreen ? "还原" : "全屏"}</span>
                </button>
                <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  title={sidebarOpen ? "隐藏右侧参谋/Key 侧栏（给小窗腾出空间）" : "展开右侧参谋/Key 侧栏"}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold transition-colors ${
                    !sidebarOpen
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  {sidebarOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
                  <span className="hidden xl:inline">{sidebarOpen ? "藏侧栏" : "开侧栏"}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleBatchTestOpenTabs}
                disabled={batchTesting}
                title="并发实测当前全部已填 Key 的真实连通性与速度"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900"
              >
                {batchTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
                <span>{batchTesting ? "测速中…" : "测Key"}</span>
              </button>

              <button
                type="button"
                onClick={handleRealWorkbenchCapture}
                title="一键截取当前真实实机画面并加 RelayPrice Logo 水印"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-gradient-to-r from-indigo-600 to-blue-600 px-2.5 py-1 text-xs font-bold text-white shadow-xs hover:from-indigo-700 hover:to-blue-700"
              >
                <Camera className="h-3.5 w-3.5" />
                <span><span className="hidden md:inline">实机</span>截图</span>
              </button>

              <div ref={moreMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  更多 <ChevronDown className="h-3 w-3 opacity-70" />
                </button>
                {moreMenuOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1.5 w-48 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleTilePopups("");
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-indigo-700 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                    >
                      <LayoutPanelLeft className="h-3.5 w-3.5 text-indigo-600" /> 2×2 伴随独窗排布
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleTilePopups("/register");
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
                    >
                      <UserPlus className="h-3.5 w-3.5" /> 2×2 并排注册独窗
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
                  </div>
                )}
              </div>

              <div className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => appStore.minimizeWorkspace()}
                  title="最小化到右下角继续挑选更多站点"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Minimize2 className="h-3.5 w-3.5" /> 收起
                </button>
                <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
                <button
                  type="button"
                  onClick={() => appStore.closeAllWorkspace()}
                  title="关闭全部观察窗口"
                  aria-label="关闭观察舱"
                  className="shrink-0 px-2 py-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-300 dark:hover:bg-rose-950/40"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Main Split: Left Multi-Site Grid + Resizable Handle + Collapsible Smart Sidebar */}
          <div
            className={`grid flex-1 min-h-0 grid-cols-1 ${
              sidebarOpen ? "lg:[grid-template-columns:minmax(0,1fr)_6px_var(--ws-side)]" : ""
            }`}
            style={sidebarOpen ? ({ "--ws-side": `${sidebarWidth}px` } as CSSProperties) : undefined}
          >
            {/* Left Live Observation Deck */}
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2 md:overflow-hidden">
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

            {/* Right Smart Sidebar: Advisor | Crowd Intel & Captures | Vault & Logs */}
            {sidebarOpen && (
            <aside className="flex min-h-0 flex-col border-t border-slate-200 bg-white lg:border-t-0 dark:border-slate-800 dark:bg-slate-900">
              {/* Sidebar Sub-Nav */}
              <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50/80 p-1 text-xs font-bold dark:border-slate-800 dark:bg-slate-950/60">
                <button
                  type="button"
                  onClick={() => setSideTab("advisor")}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 ${
                    sideTab === "advisor"
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  <Lightbulb className="h-3.5 w-3.5" /> 参谋建议
                </button>
                <button
                  type="button"
                  onClick={() => setSideTab("intel")}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 ${
                    sideTab === "intel"
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  <ClipboardList className="h-3.5 w-3.5" /> 资料截图
                  {communityIntel.length + siteLocalCaps.length > 0 && (
                    <span className="rounded-full bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      {communityIntel.length + siteLocalCaps.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSideTab("vault")}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 ${
                    sideTab === "vault"
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" /> Key 管理
                  {workspaceTabs.some((t) => vault.some((v) => v.domain === t.domain && v.apiKey)) && (
                    <span className="rounded-full bg-emerald-100 px-1 text-[10px] text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                      {workspaceTabs.filter((t) => vault.some((v) => v.domain === t.domain && v.apiKey)).length}
                    </span>
                  )}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
                {/* TAB 1: Smart Advisor */}
                {sideTab === "advisor" && (
                  <>
                    <div
                      className={`rounded-xl border p-3 text-xs leading-relaxed ${
                        advice.tone === "ok"
                          ? "border-emerald-200 bg-emerald-50/70 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                          : advice.tone === "bad"
                            ? "border-rose-200 bg-rose-50/70 text-rose-950 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
                            : advice.tone === "warn"
                              ? "border-amber-200 bg-amber-50/70 text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                              : "border-blue-200 bg-blue-50/70 text-blue-950 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 font-extrabold">
                        <span className="inline-flex items-center gap-1">
                          <Sparkles className="h-3.5 w-3.5" /> 边看边选 · 实时建议
                        </span>
                        {st && (
                          <span className="font-mono text-[11px] opacity-80">
                            {st.grade}级 · {st.score.toFixed(1)}分
                          </span>
                        )}
                      </div>
                      <p>{advice.headline}</p>
                    </div>

                    {/* Key Flagship Prices Quick Glance */}
                    {siteDetail && siteDetail.flagshipQuotes.length > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold text-slate-500">
                          <span>本站旗舰实付参考</span>
                          <Link
                            href={`/site/${encodeURIComponent(activeDomain)}`}
                            onClick={() => appStore.minimizeWorkspace()}
                            className="text-blue-600 hover:underline"
                          >
                            全部 {st?.modelCount ?? ""} 模型 →
                          </Link>
                        </div>
                        <div className="space-y-1 text-xs tnum">
                          {siteDetail.flagshipQuotes.slice(0, 4).map((q) => (
                            <div key={q.modelSlug} className="flex items-center justify-between">
                              <span className="truncate text-slate-600 dark:text-slate-300">{q.displayName}</span>
                              <span className="font-extrabold text-rose-700 dark:text-rose-400">
                                {fmtMoney(q.monthlyCny)}
                                <small className="font-normal text-slate-400">/月</small>
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Login & Inspection Checklist */}
                    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                      <div className="mb-2 text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        进站观察 3 条核心核对
                      </div>
                      <ul className="space-y-2 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                        {advice.checks.map((ck, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                            <span>{ck}</span>
                          </li>
                        ))}
                      </ul>
                      {advice.techDetails.length > 0 && (
                        <details className="mt-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 text-[11px] dark:border-slate-800 dark:bg-slate-950/40">
                          <summary className="cursor-pointer select-none font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400">
                            查看线路与技术参数（ASN / CORS / 集群等 {advice.techDetails.length} 项）
                          </summary>
                          <ul className="mt-2 space-y-1.5 text-slate-600 dark:text-slate-300">
                            {advice.techDetails.map((td, idx) => (
                              <li key={idx} className="leading-relaxed">
                                • {td}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      <button
                        type="button"
                        onClick={() => setSideTab("intel")}
                        className="mt-3 w-full rounded-lg border border-amber-200 bg-amber-50 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
                      >
                        顺手记录实充比例 / 截脱敏图 →
                      </button>
                    </div>

                    {/* Peer Stations: 1-Click Add to Split-Screen Observation! */}
                    {dedupedPeers.length > 0 && (
                      <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                            拉同类同行一起同屏观察
                          </span>
                          <span className="text-[10.5px] text-slate-400">支持 2/4 分屏</span>
                        </div>
                        <div className="space-y-1.5">
                          {dedupedPeers.map((p) => {
                            const alreadyOpen = workspaceTabs.some((x) => x.domain === p.domain);
                            return (
                              <div
                                key={p.domain}
                                className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-950/50"
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-bold text-slate-800 dark:text-slate-100">{p.name}</div>
                                  <div className="text-[10.5px] text-slate-400 tnum">
                                    {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%在线` : "监控中"}
                                    {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                                    {p.traffic_rank ? ` · ${fmtRank(p.traffic_rank)}` : ""}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    appStore.addWorkspaceTab(p.domain, p.name, true);
                                    if (workspaceLayout === "single") appStore.setWorkspaceLayout("split2");
                                  }}
                                  className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-bold ${
                                    alreadyOpen
                                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                      : "bg-blue-600 text-white hover:bg-blue-700"
                                  }`}
                                >
                                  {alreadyOpen ? "已在舱内" : "+同屏"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* TAB 2: Crowd Intel Collector & Wallet-Redacted Screenshots */}
                {sideTab === "intel" && (() => {
                  const activeUnresolved = Boolean(
                    !activeTab ||
                      activeTab.revealing ||
                      activeTab.domain.startsWith("rp_") ||
                      isMaskedDomain(activeTab.domain),
                  );
                  const activeFreeModels = activeDomain ? (discoveredFreeModelsByDomain[activeDomain] ?? []) : [];
                  const activeFreeProbe = activeDomain ? freeProbeResultByDomain[activeDomain] : undefined;

                  return (
                  <>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/50">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                          收集本站真实资料（除钱包敏感信息）
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={inspectBusy || activeUnresolved}
                            onClick={() => {
                              if (!activeTab || activeUnresolved) return;
                              if (inspectTimerRef.current) window.clearTimeout(inspectTimerRef.current);
                              const targetOrigin = `https://${activeTab.domain}`;
                              setInspectBusy(true);
                              setIntelErr(null);
                              window.postMessage(
                                {
                                  type: "RELAYPRICE_SESSION_INSPECT_REQUEST",
                                  targetOrigin,
                                  domain: activeTab.domain,
                                },
                                window.location.origin,
                              );
                              inspectTimerRef.current = window.setTimeout(() => {
                                setInspectBusy((busy) => {
                                  if (busy) {
                                    setWorkspaceNotice(
                                      "未收到伴侣 v1.4.0 响应：请确认已安装/升级伴侣扩展至 v1.4.0 并刷新本页",
                                    );
                                  }
                                  return false;
                                });
                                inspectTimerRef.current = null;
                              }, 5500);
                            }}
                            title="0元免费账号登录后一键读取实时汇率、起充、赠送体验金、新号可用分组与实际可用模型数（不上传密码/Key/Cookie）"
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <Zap className="h-3 w-3" /> {inspectBusy ? "读取中…" : "免充值读本号"}
                          </button>
                          <button
                            type="button"
                            disabled={probeFreeBusy || activeUnresolved}
                            onClick={() => {
                              if (!activeTab || activeUnresolved) return;
                              if (freeProbeTimerRef.current) window.clearTimeout(freeProbeTimerRef.current);
                              const targetOrigin = `https://${activeTab.domain}`;
                              setProbeFreeBusy(true);
                              setIntelErr(null);
                              window.postMessage(
                                {
                                  type: "RELAYPRICE_FREE_PROBE_REQUEST",
                                  targetOrigin,
                                  domain: activeTab.domain,
                                },
                                window.location.origin,
                              );
                              const waitMs = isCompanionAtLeast140(companionExtVersion) ? 18000 : 3500;
                              freeProbeTimerRef.current = window.setTimeout(() => {
                                setProbeFreeBusy((busy) => {
                                  if (busy) {
                                    setWorkspaceNotice(
                                      "未收到伴侣 v1.4.0 响应：请确认已安装/升级伴侣扩展至 v1.4.0 并刷新本页",
                                    );
                                  }
                                  return false;
                                });
                                freeProbeTimerRef.current = null;
                              }, waitMs);
                            }}
                            title="仅使用本号内严格 ¥0 免费模型，纯本地内存完成 1 轮极简验活并自动上报脱敏遥测（绝不扣费、绝不上传密钥或 Cookie）"
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                          >
                            {probeFreeBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <span>🧪</span>}{" "}
                            {probeFreeBusy ? "验活中…" : "0元免费验活"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCaptureOpen(true)}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-600"
                          >
                            <Camera className="h-3 w-3" /> 截脱敏图
                          </button>
                        </div>
                      </div>

                      {activeFreeModels.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                          <span className="font-bold">已发现 ¥0 可测模型：</span>
                          {activeFreeModels.map((m) => (
                            <span
                              key={m}
                              className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200 dark:bg-slate-900 dark:text-emerald-300 dark:ring-emerald-800"
                            >
                              {m}
                            </span>
                          ))}
                        </div>
                      )}

                      {activeFreeProbe && (
                        <div
                          className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1.5 ${
                            activeFreeProbe.ok
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                              : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                          }`}
                        >
                          {activeFreeProbe.ok ? (
                            <>
                              <div className="flex flex-wrap items-center justify-between gap-1 font-bold">
                                <span>
                                  ✓ 免费验活通过：{activeFreeProbe.modelUsed || "免费模型"} ·{" "}
                                  {fmtSecZh(activeFreeProbe.ttftMs ?? activeFreeProbe.elapsedMs ?? 0)}首字
                                </span>
                                {activeFreeProbe.telemetrySubmitted ? (
                                  <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] text-white">
                                    已回传脱敏遥测
                                  </span>
                                ) : !authToken ? (
                                  <span className="text-[10px] font-medium opacity-80">登录 RelayPrice 后自动贡献全网遥测</span>
                                ) : null}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] opacity-85 tnum">
                                <span>HTTP {activeFreeProbe.httpStatus || 200}</span>
                                {activeFreeProbe.elapsedMs != null && <span>· 总耗时 {fmtSecZh(activeFreeProbe.elapsedMs)}</span>}
                                {activeFreeProbe.hasResponseId && <span>· 含标准响应ID</span>}
                                <span>· 本地零上传密钥</span>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="font-bold">
                                {!activeFreeProbe.loggedIn || activeFreeProbe.reason === "not_logged_in"
                                  ? "请先在左侧窗口或伴侣真窗登录该站免费账号（无需充值）"
                                  : activeFreeProbe.reason === "no_free_model"
                                    ? "未检测到严格 ¥0 免费模型（可切免费分组或手工贴 Key）"
                                    : activeFreeProbe.reason === "no_active_token"
                                      ? "账号内暂无可用明文令牌（请先去站点「令牌」页新建启用）"
                                      : activeFreeProbe.reason === "no_matching_frame"
                                        ? "请先在左侧站内窗口或伴侣真窗打开目标站点后再试"
                                        : `免费验活异常 (HTTP ${activeFreeProbe.httpStatus || "未连通"})`}
                              </div>
                              {activeFreeProbe.errorPreview && (
                                <div className="break-all font-mono text-[10px] opacity-85">
                                  {activeFreeProbe.errorPreview}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => setSideTab("vault")}
                                  className="rounded border border-amber-400 bg-white px-2 py-0.5 text-[10.5px] font-bold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200"
                                >
                                  去「Key 管理」贴测试 Key
                                </button>
                                {activeTab && !activeUnresolved && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const url = `https://${activeTab.domain}/token`;
                                      if (hasManagedWindow) {
                                        window.postMessage(
                                          {
                                            type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
                                            url,
                                            domain: activeTab.domain,
                                            width: 1080,
                                            height: 760,
                                            forceNavigate: true,
                                          },
                                          window.location.origin,
                                        );
                                      } else {
                                        window.open(url, `rp_pop_${activeTab.domain}_sub`, "popup,width=1080,height=760,noopener");
                                      }
                                    }}
                                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                  >
                                    打开站点令牌页
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {attachedShot && (
                        <div className="relative overflow-hidden rounded-lg border border-emerald-300 bg-slate-950">
                          <img src={attachedShot} alt="已脱敏截图预览" className="max-h-32 w-full object-contain" />
                          <span className="absolute left-1.5 top-1.5 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            已遮挡钱包敏感区
                          </span>
                          <button
                            type="button"
                            onClick={() => setAttachedShot(null)}
                            className="absolute right-1.5 top-1.5 rounded bg-slate-900/80 p-1 text-white hover:bg-rose-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      )}

                      <div>
                        <label className="text-[11px] font-semibold text-slate-500">实际充值比例</label>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {TOPUP_PRESETS.map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setTopupActual(topupActual === v ? "" : v)}
                              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                                topupActual === v
                                  ? "border-blue-600 bg-blue-600 text-white"
                                  : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              }`}
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          value={topupActual}
                          onChange={(e) => setTopupActual(e.target.value)}
                          placeholder="或手填，如：实充 ¥1.5=$1"
                          className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-slate-500">最低起充 & 支付方式</label>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {MIN_TOPUP_PRESETS.map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setMinTopup(minTopup === v ? "" : v)}
                              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                                minTopup === v
                                  ? "border-slate-900 bg-slate-900 text-white dark:border-blue-500 dark:bg-blue-600"
                                  : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              }`}
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {PAY_OPTIONS.map((p) => {
                            const on = payments.includes(p);
                            return (
                              <button
                                key={p}
                                type="button"
                                onClick={() => toggleArr(payments, p, setPayments)}
                                className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                                  on
                                    ? "border-emerald-600 bg-emerald-600 text-white"
                                    : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {p}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-slate-500">注册门槛 & 体验金</label>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {GATE_OPTIONS.map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => setRegisterGate(registerGate === g ? "" : g)}
                              className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                                registerGate === g
                                  ? "border-blue-600 bg-blue-600 text-white"
                                  : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              }`}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          value={trialBonus}
                          onChange={(e) => setTrialBonus(e.target.value)}
                          placeholder="注册送体验金？（如：送 $0.5 / 无）"
                          className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-slate-500">线路体验标签</label>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {LINE_TAGS.map((t) => {
                            const on = lineTags.includes(t);
                            return (
                              <button
                                key={t}
                                type="button"
                                onClick={() => toggleArr(lineTags, t, setLineTags)}
                                className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                                  on
                                    ? "border-indigo-600 bg-indigo-600 text-white"
                                    : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {t}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <textarea
                        rows={2}
                        maxLength={400}
                        value={intelNotes}
                        onChange={(e) => setIntelNotes(e.target.value)}
                        placeholder="补充资料（分组实测、客服群、限流情况等，切勿填个人密钥）"
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                      />

                      {intelErr && <p className="text-xs font-semibold text-rose-600">{intelErr}</p>}
                      {intelMsg && <p className="text-xs font-semibold text-emerald-600">{intelMsg}</p>}

                      <button
                        type="button"
                        disabled={intelMut.isPending}
                        onClick={() => intelMut.mutate()}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {intelMut.isPending ? "正在写入实时库…" : "匿名贡献到本站档案"}
                      </button>
                    </div>

                    {/* Local Redacted Captures */}
                    {siteLocalCaps.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-bold text-slate-500">本机已存脱敏截图 ({siteLocalCaps.length})</div>
                        <div className="grid grid-cols-2 gap-2">
                          {siteLocalCaps.map((cap) => (
                            <div
                              key={cap.id}
                              className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-950 dark:border-slate-700"
                            >
                              <img src={cap.dataUrl} alt={cap.category} className="h-20 w-full object-cover" />
                              <button
                                type="button"
                                onClick={() => appStore.removeLocalCapture(cap.id)}
                                className="absolute right-1 top-1 rounded bg-slate-900/80 p-0.5 text-white hover:bg-rose-600"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Community Collected Intel Feed */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-bold text-slate-500">
                        社区已收集实测资料 ({communityIntel.length})
                      </div>
                      {communityIntel.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-200 p-3 text-center text-[11.5px] text-slate-400 dark:border-slate-800">
                          本站暂无众包补充资料，欢迎随手点选上方标签贡献第一条
                        </div>
                      ) : (
                        communityIntel.map((it) => (
                          <div
                            key={it.id}
                            className="rounded-xl border border-slate-200 bg-white p-2.5 text-[11.5px] space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40"
                          >
                            <div className="flex items-center justify-between text-[10.5px] text-slate-400">
                              <span className="font-semibold text-blue-600">已脱敏众包档案</span>
                              <span>{formatRelativeTime(it.createdAt)}</span>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {it.topupActual && (
                                <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  实充 {it.topupActual}
                                </span>
                              )}
                              {it.minTopup && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                  {it.minTopup}
                                </span>
                              )}
                              {it.registerGate && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                  {it.registerGate}
                                </span>
                              )}
                              {it.trialBonus && (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                  体验金 {it.trialBonus}
                                </span>
                              )}
                              {it.payments.map((p) => (
                                <span key={p} className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                  {p}
                                </span>
                              ))}
                              {it.lineTags.map((t) => (
                                <span key={t} className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                  {t}
                                </span>
                              ))}
                            </div>
                            {it.notes && <p className="text-slate-700 dark:text-slate-300">{it.notes}</p>}
                            {it.screenshotWebp && (
                              <img
                                src={it.screenshotWebp}
                                alt="脱敏截图"
                                className="max-h-36 w-full rounded-lg border border-slate-200 object-contain bg-slate-950 dark:border-slate-800"
                              />
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </>
                  );
                })()}

                {/* TAB 3: Multi-Site Local Key Manager, Batch Parallel Tester & Logs */}
                {sideTab === "vault" && (
                  <>
                    <div className="rounded-xl border border-blue-200/80 bg-gradient-to-br from-blue-50/80 to-indigo-50/70 p-3 dark:border-blue-900 dark:from-blue-950/40 dark:to-indigo-950/30">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                          <KeyRound className="h-3.5 w-3.5 text-blue-600" />
                          同屏 {workspaceTabs.length} 站账号与 Key
                        </div>
                        <button
                          type="button"
                          onClick={() => appStore.setAuthModalOpen(true)}
                          className="text-[10px] font-bold text-blue-600 hover:underline dark:text-blue-400"
                        >
                          云端加密同步
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                        记录注册账号与 API Key，一键并发测速、复制配置，或直接截实机图加 Logo 分享。
                      </p>
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={handleBatchTestOpenTabs}
                          disabled={batchTesting}
                          className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 py-1.5 text-[11.5px] font-bold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-blue-600"
                        >
                          {batchTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
                          {batchTesting ? "测速中…" : "测全部 Key"}
                        </button>
                        <button
                          type="button"
                          onClick={handleRealWorkbenchCapture}
                          className="inline-flex items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-indigo-600 to-blue-600 py-1.5 text-[11.5px] font-bold text-white hover:from-indigo-700 hover:to-blue-700"
                        >
                          <Camera className="h-3.5 w-3.5" /> 实机截图
                        </button>
                      </div>

                      {/* Quick Unified Registration Credential Copy Strip */}
                      {(unifiedProfile.email || unifiedProfile.masterPassword) && (
                        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-blue-200/70 pt-2 dark:border-blue-900">
                          <span className="text-[10px] font-bold text-slate-500">统一开号快填：</span>
                          {unifiedProfile.username && (
                            <button
                              type="button"
                              onClick={() => copySnippet("uni:u", unifiedProfile.username)}
                              className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700 ring-1 ring-slate-200 hover:text-blue-600 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
                            >
                              {copiedKeyId === "uni:u" ? "✓ 已复制" : "复制用户名"}
                            </button>
                          )}
                          {unifiedProfile.email && (
                            <button
                              type="button"
                              onClick={() => copySnippet("uni:e", unifiedProfile.email)}
                              className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700 ring-1 ring-slate-200 hover:text-blue-600 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
                            >
                              {copiedKeyId === "uni:e" ? "✓ 已复制" : "复制邮箱"}
                            </button>
                          )}
                          {unifiedProfile.masterPassword && activeTab && (
                            <button
                              type="button"
                              onClick={() =>
                                copySnippet(
                                  `uni:p:${activeTab.domain}`,
                                  resolveManagedSitePassword(unifiedProfile, activeTab.domain),
                                )
                              }
                              className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-indigo-700"
                            >
                              {copiedKeyId === `uni:p:${activeTab.domain}` ? "✓ 已复制密码" : "复制本站密码"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2.5">
                      {workspaceTabs.map((t) => {
                        const saved = vault.find((v) => v.domain === t.domain);
                        const d = getDraft(t.domain);
                        const isRevealed = Boolean(revealedDomains[t.domain]);
                        const isTesting = Boolean(testingDomains[t.domain]);
                        const isFocused = t.domain === activeTab.domain;
                        const ccSnippet = `export ANTHROPIC_BASE_URL="https://${t.domain}"\nexport ANTHROPIC_AUTH_TOKEN="${d.apiKey.trim() || "sk-你的Key"}"`;
                        const envSnippet = `OPENAI_BASE_URL="https://${t.domain}/v1"\nOPENAI_API_KEY="${d.apiKey.trim() || "sk-你的Key"}"`;

                        return (
                          <div
                            key={t.domain}
                            className={`rounded-xl border p-2.5 text-xs transition-colors ${
                              isFocused
                                ? "border-blue-400 bg-blue-50/25 dark:border-blue-700 dark:bg-blue-950/20"
                                : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <button
                                type="button"
                                onClick={() => appStore.focusWorkspaceTab(t.domain)}
                                className="truncate font-extrabold text-slate-900 hover:text-blue-600 dark:text-white"
                              >
                                {t.name}
                              </button>
                              <div className="flex items-center gap-1 shrink-0">
                                {saved?.lastTest && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold tnum ${
                                      saved.lastTest.ok
                                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    }`}
                                  >
                                    {saved.lastTest.ok
                                      ? `✓ ${fmtSecZh(saved.lastTest.elapsedMs)}`
                                      : `✕ HTTP ${saved.lastTest.httpStatus || "超时"}`}
                                  </span>
                                )}
                                {!(t.revealing || t.domain.startsWith("rp_") || isMaskedDomain(t.domain)) && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const url = `https://${t.domain}/register`;
                                        if (hasManagedWindow) {
                                          window.postMessage(
                                            {
                                              type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
                                              url,
                                              domain: t.domain,
                                              width: 1080,
                                              height: 760,
                                              forceNavigate: true,
                                            },
                                            window.location.origin,
                                          );
                                        } else {
                                          window.open(url, `rp_pop_${t.domain}_sub`, "popup,width=1080,height=760,noopener");
                                        }
                                      }}
                                      className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
                                    >
                                      注册↗
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const url = `https://${t.domain}/token`;
                                        if (hasManagedWindow) {
                                          window.postMessage(
                                            {
                                              type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
                                              url,
                                              domain: t.domain,
                                              width: 1080,
                                              height: 760,
                                              forceNavigate: true,
                                            },
                                            window.location.origin,
                                          );
                                        } else {
                                          window.open(url, `rp_pop_${t.domain}_sub`, "popup,width=1080,height=760,noopener");
                                        }
                                      }}
                                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                    >
                                      令牌↗
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>

                            <input
                              type="text"
                              value={d.accountEmail}
                              onChange={(e) => updateDraft(t.domain, { accountEmail: e.target.value })}
                              placeholder="登录账号/邮箱（如 me@qq.com 或 GitHub）"
                              className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />

                            <div className="mt-1.5 flex items-center gap-1">
                              <input
                                type={isRevealed ? "text" : "password"}
                                value={d.apiKey}
                                onChange={(e) => updateDraft(t.domain, { apiKey: e.target.value })}
                                placeholder="粘贴 sk-... API Key"
                                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                              />
                              <button
                                type="button"
                                onClick={() => setRevealedDomains((p) => ({ ...p, [t.domain]: !p[t.domain] }))}
                                title={isRevealed ? "隐藏 Key" : "显示 Key"}
                                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                              >
                                {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                              </button>
                            </div>

                            <div className="mt-1.5 grid grid-cols-[1fr_92px] gap-1.5">
                              <input
                                type="text"
                                value={d.model}
                                onChange={(e) => updateDraft(t.domain, { model: e.target.value })}
                                placeholder="模型名如 claude-sonnet-5-5"
                                className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                              />
                              <select
                                value={d.protocol}
                                onChange={(e) => updateDraft(t.domain, { protocol: e.target.value as "openai" | "anthropic" })}
                                className="rounded-lg border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                              >
                                <option value="openai">OpenAI</option>
                                <option value="anthropic">Anthropic</option>
                              </select>
                            </div>

                            <input
                              type="text"
                              value={d.note}
                              onChange={(e) => updateDraft(t.domain, { note: e.target.value })}
                              placeholder="备注（如：主力 / 实充 ¥20 / 免费试）"
                              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                            />

                            <div className="mt-2 flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                disabled={isTesting}
                                onClick={() => runSingleKeyTest(t)}
                                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                              >
                                {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
                                {isTesting ? "测速中…" : "保存并测速"}
                              </button>
                              <button
                                type="button"
                                onClick={() => copySnippet(`cc:${t.domain}`, ccSnippet)}
                                className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                              >
                                {copiedKeyId === `cc:${t.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                Claude
                              </button>
                              <button
                                type="button"
                                onClick={() => copySnippet(`env:${t.domain}`, envSnippet)}
                                className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                              >
                                {copiedKeyId === `env:${t.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                .env
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div>
                      <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                        <Activity className="h-3.5 w-3.5 text-emerald-600" />
                        本站观察日志（近 {siteLogs.length} 条）
                      </div>
                      {siteLogs.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-400 dark:border-slate-800">
                          窗口加载耗时、测 Key 与资料采集都会自动记在这里。
                        </div>
                      ) : (
                        <ul className="space-y-1.5">
                          {siteLogs.map((ev) => (
                            <li
                              key={ev.id}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950"
                            >
                              <div className="flex items-center justify-between">
                                <span className={`font-semibold ${ev.ok ? "text-emerald-600" : "text-rose-600"}`}>
                                  {ev.ok ? "● 正常" : "● 异常"}
                                </span>
                                <span className="font-mono text-[10.5px] text-slate-400">
                                  {new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                                </span>
                              </div>
                              <div className="mt-0.5 text-slate-600 dark:text-slate-300">{ev.detail}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>
            </aside>
            )}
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
              setIntelCat(category);
              setAttachedShot(dataUrl);
              setSideTab("intel");
              setIntelMsg("已自动附加脱敏截图，可再勾选几项资料后点「匿名贡献到本站档案」");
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
