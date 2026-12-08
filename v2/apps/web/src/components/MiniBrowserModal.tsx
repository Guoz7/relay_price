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
  postSiteIntel,
  probeSiteEmbed,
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

const TOPUP_PRESETS = ["¥1=$1", "¥2=$1", "¥5=$1", "¥7.3=$1"];
const MIN_TOPUP_PRESETS = ["¥1起充", "¥5起充", "¥10起充", "¥50起充"];
const PAY_OPTIONS = ["支付宝", "微信", "USDT", "卡密", "银行卡/Stripe"];
const GATE_OPTIONS = ["直接注册", "需邮箱验证", "需邀请码", "需实名"];
const LINE_TAGS = ["官转稳定", "Claude Code 可用", "有真缓存", "客服响应快", "偶发限流", "疑似降智/慢"];

const SCALE_PRESETS: Array<{ value: number; label: string; hint: string }> = [
  { value: 1, label: "100%", hint: "原尺寸" },
  { value: 0.85, label: "85%", hint: "轻度缩略" },
  { value: 0.75, label: "75%", hint: "推荐 · 桌面版" },
  { value: 0.65, label: "65%", hint: "宽屏桌面" },
  { value: 0.5, label: "50%", hint: "超大视口" },
];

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
  resolvedPwd?: string;
  onFocus: () => void;
  onCapture: () => void;
}

/**
 * Single lag-free site viewport:
 * - Preflights X-Frame-Options / CSP via Worker (<150ms cached) BEFORE spawning a hanging iframe
 * - Supports virtual desktop scaling (zoom) so 4-up tiles still render full desktop layouts
 * - Supports pause/resume and non-destructive solo maximize without reloading sibling frames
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
  resolvedPwd = "",
  onFocus,
  onCapture,
}: SiteViewportProps) {
  const [frameKey, setFrameKey] = useState(0);
  const [forceIframe, setForceIframe] = useState(false);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [slowHint, setSlowHint] = useState(false);
  const [copiedField, setCopiedField] = useState<"email" | "pwd" | null>(null);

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

  const targetUrl = `https://${tab.domain}`;
  const { data: probe, isLoading: probing } = useQuery({
    queryKey: ["probe-embed", tab.domain],
    queryFn: () => probeSiteEmbed(tab.domain),
    staleTime: 30 * 60_000,
    retry: false,
  });

  const blocked = probe && !probe.embeddable && !forceIframe;

  useEffect(() => {
    if (tab.paused || blocked) return;
    setStartedAt(Date.now());
    setLoadMs(null);
    setSlowHint(false);
    const t = setTimeout(() => setSlowHint(true), 3200);
    return () => clearTimeout(t);
  }, [tab.domain, tab.paused, blocked, frameKey]);

  const handleLoad = () => {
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

  const openStandalone = (path = "") => {
    const url = path ? `${targetUrl}${path}` : targetUrl;
    window.open(url, `rc_win_${tab.domain}${path ? "_sub" : ""}`, "width=1120,height=780,noopener");
    appStore.logMonitor({
      domain: tab.domain,
      name: tab.name,
      kind: "browse",
      ok: true,
      ms: probe?.probeMs || loadMs || 0,
      detail: path === "/register" ? "已打开独立注册页" : path === "/token" ? "已打开令牌管理页" : "已用独立流畅窗口打开官网",
    });
  };

  return (
    <div
      onMouseDown={onFocus}
      className={`${hidden ? "hidden" : "flex"} min-h-0 flex-col overflow-hidden rounded-xl border bg-white dark:bg-slate-950 ${
        active
          ? "border-blue-500 ring-1 ring-blue-500/30"
          : "border-slate-200 dark:border-slate-800"
      }`}
      style={{ contain: "layout paint" }}
    >
      {/* Compact Pane Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              tab.paused ? "bg-slate-400" : blocked ? "bg-amber-500" : "bg-emerald-500"
            }`}
          />
          <strong className="truncate font-bold text-slate-900 dark:text-white">{tab.name}</strong>
          {!compact && (
            <span className="hidden xl:inline truncate font-mono text-[11px] text-slate-400">{tab.domain}</span>
          )}
          {loadMs != null && !blocked && !tab.paused && (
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
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openStandalone("/register");
            }}
            title={`打开 ${tab.name} 注册页`}
            className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10.5px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
          >
            <UserPlus className="h-3 w-3" />
            {!compact && <span>注册</span>}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openStandalone("/token");
            }}
            title={`打开 ${tab.name} 令牌/Key 管理页`}
            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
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
          {!blocked && !tab.paused && (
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
            onClick={(e) => {
              e.stopPropagation();
              openStandalone();
            }}
            title="独立窗口零卡顿打开"
            className="inline-flex items-center gap-0.5 rounded-md bg-blue-600 px-1.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
          >
            <ExternalLink className="h-3 w-3" />
            {!compact && <span>独窗</span>}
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
      <div className="relative flex-1 min-h-0 overflow-hidden bg-white dark:bg-slate-950">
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
        ) : blocked ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-950/60">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="max-w-md space-y-1.5">
              <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                {tab.name} 需在新窗口打开
              </h4>
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                该中转站禁止站内嵌框，点击下方打开官网注册，再回来粘贴 API Key 测速即可
              </p>
            </div>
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
                    ? `${tab.name} 响应偏慢或禁用了内嵌，建议直接用「独立窗口」流畅打开`
                    : `正在直连 ${tab.domain}…${probing ? "（同步检测防嵌套）" : ""}`}
                </span>
                <button
                  type="button"
                  onClick={() => openStandalone()}
                  className="pointer-events-auto shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
                >
                  极速独窗打开
                </button>
              </div>
            )}
            <iframe
              key={frameKey}
              src={targetUrl}
              title={tab.name}
              referrerPolicy="no-referrer"
              onLoad={handleLoad}
              className="border-0 bg-white"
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
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals"
            />
          </>
        )}
      </div>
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
  const [sidebarOpen, setSidebarOpen] = useState(true);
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

  const activeTab = useMemo(
    () => workspaceTabs.find((t) => t.domain === workspaceActive) ?? workspaceTabs[0] ?? null,
    [workspaceTabs, workspaceActive],
  );
  const activeDomain = activeTab?.domain ?? "";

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
    enabled: Boolean(activeDomain && workspaceOpen),
    staleTime: 120_000,
  });

  const { data: siteHistory } = useQuery({
    queryKey: ["site-history", activeDomain],
    queryFn: () => fetchSiteHistory(activeDomain),
    enabled: Boolean(activeDomain && workspaceOpen),
    staleTime: 180_000,
  });

  const { data: siteIntel } = useQuery({
    queryKey: ["site-intel", activeDomain],
    queryFn: () => fetchSiteIntel(activeDomain),
    enabled: Boolean(activeDomain && workspaceOpen),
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
    onSuccess: () => {
      setIntelMsg("已匿名提交并同步到实时库，感谢共建真实档案！");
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
          detail: "已提交站点实测资料与脱敏存证",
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

  // Floating Minimized Dock Pill when user minimizes workspace to keep browsing leaderboard!
  if (workspaceTabs.length > 0 && !workspaceOpen) {
    return (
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
    );
  }

  if (!workspaceOpen || !activeTab) return null;

  // Determine visible panes according to chosen layout (single | split2 | grid4)
  const visibleTabs: OpenSiteTab[] = (() => {
    if (workspaceLayout === "single" || workspaceTabs.length === 1) return [activeTab];
    const maxN = workspaceLayout === "split2" ? 2 : 4;
    const others = workspaceTabs.filter((t) => t.domain !== activeTab.domain);
    return [activeTab, ...others].slice(0, maxN);
  })();

  // Tile up to 4 native popups side-by-side (zero iframe lag, bypasses X-Frame-Options!)
  const handleTilePopups = (path = "") => {
    const targets = workspaceTabs.slice(0, 4);
    const sw = window.screen.availWidth || 1440;
    const sh = window.screen.availHeight || 900;
    const cols = targets.length <= 1 ? 1 : 2;
    const rows = targets.length <= 2 ? 1 : 2;
    const w = Math.floor(sw / cols) - 12;
    const h = Math.floor(sh / rows) - 40;
    let opened = 0;
    targets.forEach((t, idx) => {
      const left = (idx % cols) * w;
      const top = Math.floor(idx / cols) * h;
      const win = window.open(
        `https://${t.domain}${path}`,
        `rc_tile_${path ? "reg_" : ""}${t.domain}`,
        `width=${w},height=${h},left=${left},top=${top},noopener`,
      );
      if (win) opened += 1;
    });
    if (opened < targets.length) {
      setWorkspaceNotice(
        `已发起 ${targets.length} 个${path === "/register" ? "注册" : "官网"}窗口（浏览器拦截了部分弹窗时，请点地址栏右上角「允许弹窗」或逐窗点卡片上的「注册」按钮）`,
      );
      setTimeout(() => setWorkspaceNotice(null), 6500);
    } else {
      setWorkspaceNotice(
        `已并排弹出 ${opened} 个${path === "/register" ? "注册页窗口，拿回 Key 后贴到右侧「Key 管理」即可一键并发测速" : "独立流畅窗口"}`,
      );
      setTimeout(() => setWorkspaceNotice(null), 4500);
    }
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
  const effectiveScale = viewportScale ?? (soloDomain || visibleTabs.length === 1 ? 1 : 0.75);
  const splitStyle: CSSProperties = {
    ...(isTwoCol ? ({ "--ws-col": `calc(${colSplitPct}% - 4px)` } as CSSProperties) : {}),
    ...(isTwoRow ? ({ "--ws-row": `calc(${rowSplitPct}% - 4px)` } as CSSProperties) : {}),
  };

  return (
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
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            {/* Multi-Site Tabs */}
            <div className="flex flex-1 items-center gap-1.5 overflow-x-auto min-w-0">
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
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.paused ? "bg-slate-400" : "bg-emerald-500"}`} />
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

            {/* Layout & Global Workspace Controls (Slim 4 Core Controls + More Dropdown) */}
            <div className="flex items-center gap-1.5 shrink-0">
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
                {batchTesting ? "测速中…" : "测全部 Key"}
              </button>

              <button
                type="button"
                onClick={handleRealWorkbenchCapture}
                title="一键截取当前真实实机画面并加 RelayPrice Logo 水印"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-gradient-to-r from-indigo-600 to-blue-600 px-2.5 py-1 text-xs font-bold text-white shadow-xs hover:from-indigo-700 hover:to-blue-700"
              >
                <Camera className="h-3.5 w-3.5" /> 实机截图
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
                  <div className="absolute right-0 top-full z-30 mt-1.5 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 text-xs shadow-xl dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleTilePopups("/register");
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
                    >
                      <UserPlus className="h-3.5 w-3.5" /> 并排注册
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleTilePopups("");
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <LayoutPanelLeft className="h-3.5 w-3.5 text-indigo-600" /> 并排独窗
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
            <div className="flex min-h-0 flex-col p-2 gap-2">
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
                  const resolvedEmail = (
                    savedEntry?.accountEmail ||
                    unifiedProfile.email ||
                    unifiedProfile.username ||
                    ""
                  ).trim();
                  const resolvedPwd = (
                    savedEntry?.accountSecret ||
                    resolveManagedSitePassword(unifiedProfile, t.domain) ||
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
                      resolvedPwd={resolvedPwd}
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
                    {siteHistory && siteHistory.peers.length > 0 && (
                      <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                            拉同类同行一起同屏观察
                          </span>
                          <span className="text-[10.5px] text-slate-400">支持 2/4 分屏</span>
                        </div>
                        <div className="space-y-1.5">
                          {siteHistory.peers.slice(0, 4).map((p) => {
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
                {sideTab === "intel" && (
                  <>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/50">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                          收集本站真实资料（除钱包敏感信息）
                        </span>
                        <button
                          type="button"
                          onClick={() => setCaptureOpen(true)}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-600"
                        >
                          <Camera className="h-3 w-3" /> 截脱敏图
                        </button>
                      </div>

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
                )}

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
                                <button
                                  type="button"
                                  onClick={() => window.open(`https://${t.domain}/register`, `rc_reg_${t.domain}`, "width=1080,height=760,noopener")}
                                  className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
                                >
                                  注册↗
                                </button>
                                <button
                                  type="button"
                                  onClick={() => window.open(`https://${t.domain}/token`, `rc_tok_${t.domain}`, "width=1080,height=760,noopener")}
                                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                >
                                  令牌↗
                                </button>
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
  );
}
