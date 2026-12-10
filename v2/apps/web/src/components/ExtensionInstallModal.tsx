import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Layers,
  LayoutPanelLeft,
  Loader2,
  Lock,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";

const CHROME_EXT_URL = "chrome://extensions/";
const EDGE_EXT_URL = "edge://extensions/";
const EXT_DOWNLOAD_URL = "/downloads/relayprice-companion-ext.zip";
const LATEST_COMPANION_VERSION = "1.2.0";

function isVersionOlderThan(current: string, target: string): boolean {
  const a = current.trim().split(".").map((n) => Number.parseInt(n, 10) || 0);
  const b = target.trim().split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av < bv;
  }
  return false;
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to execCommand below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function ExtensionInstallModal({
  open,
  onClose,
  connectedVersion,
}: {
  open: boolean;
  onClose: () => void;
  connectedVersion: string | null;
}) {
  const [localVersion, setLocalVersion] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"chrome" | "edge" | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeNotFound, setProbeNotFound] = useState(false);
  const [showGuideWhenConnected, setShowGuideWhenConnected] = useState(false);
  const probeTimersRef = useRef<number[]>([]);

  const activeVersion = connectedVersion || localVersion;
  const isConnected = Boolean(activeVersion);
  const needsUpgrade = Boolean(activeVersion && isVersionOlderThan(activeVersion, LATEST_COMPANION_VERSION));

  const clearProbeTimers = () => {
    for (const id of probeTimersRef.current) {
      window.clearTimeout(id);
    }
    probeTimersRef.current = [];
  };

  // Sync Escape close + listen for live READY handshake while open
  useEffect(() => {
    if (!open) {
      clearProbeTimers();
      setProbing(false);
      setProbeNotFound(false);
      setShowGuideWhenConnected(false);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (
        msg &&
        typeof msg === "object" &&
        msg.type === "RELAYPRICE_COMPANION_READY" &&
        typeof msg.version === "string"
      ) {
        setLocalVersion(msg.version);
        setProbing(false);
        setProbeNotFound(false);
        clearProbeTimers();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("message", onMessage);

    // Send a silent ping on modal open to refresh live status
    try {
      window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
    } catch {
      // Ignore
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("message", onMessage);
      clearProbeTimers();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (isConnected && !needsUpgrade) {
      setProbing(false);
      setProbeNotFound(false);
      clearProbeTimers();
    }
  }, [isConnected, needsUpgrade]);

  if (!open) return null;

  const handleCopy = async (kind: "chrome" | "edge", text: string) => {
    const ok = await copyTextSafe(text);
    if (!ok) return;
    setCopiedKey(kind);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === kind ? null : prev));
    }, 1800);
  };

  const handleRecheck = () => {
    clearProbeTimers();
    setProbing(true);
    setProbeNotFound(false);

    const sendPing = () => {
      try {
        window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
      } catch {
        // Ignore
      }
    };

    sendPing();
    const retryId = window.setTimeout(sendPing, 280);
    const doneId = window.setTimeout(() => {
      setProbing(false);
      setProbeNotFound(true);
    }, 950);
    probeTimersRef.current = [retryId, doneId];
  };

  const showInstallSteps = !isConnected || needsUpgrade || showGuideWhenConnected;

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="RelayPrice 4窗站内伴侣插件 v1.2.0 安装向导"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-xs font-black text-white shadow-sm shadow-blue-600/30">
              RP
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="truncate text-sm font-extrabold text-slate-900 dark:text-white">
                  RelayPrice 4窗站内伴侣
                </h3>
                <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10.5px] font-bold text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300">
                  v{LATEST_COMPANION_VERSION} · MV3
                </span>
              </div>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                按标签页动态防拒连（修跨域名跳转）· 伴侣独立真窗平铺 + 本地一键填表与回填 Key
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Live Connection Status Banner */}
          {isConnected && !needsUpgrade ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 p-3.5 dark:border-emerald-800/80 dark:bg-emerald-950/40">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                    <CheckCircle2 className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
                      <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                      <span>
                        已连接 RelayPrice 4窗伴侣 v{activeVersion} · 跳转防拒连 + 伴侣真窗已就绪！
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-emerald-800/90 dark:text-emerald-300/90">
                      已自动开启按标签页动态防嵌放行（跨域名跳转不拒连）、伴侣独立真窗平铺、本地一键填表与被动发现 Key 回填。
                    </p>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-white/85 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 dark:border-emerald-900/70 dark:bg-slate-900/70 dark:text-emerald-200">
                    <Layers className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>跳转防拒连</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-white/85 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 dark:border-emerald-900/70 dark:bg-slate-900/70 dark:text-emerald-200">
                    <LayoutPanelLeft className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>伴侣真窗平铺</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-white/85 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 dark:border-emerald-900/70 dark:bg-slate-900/70 dark:text-emerald-200">
                    <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>本地一键填表</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-white/85 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 dark:border-emerald-900/70 dark:bg-slate-900/70 dark:text-emerald-200">
                    <KeyRound className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>确认回填 Key</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowGuideWhenConnected((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  {showGuideWhenConnected ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                  {showGuideWhenConnected ? "收起重装/更新步骤" : "查看重装/更新包与步骤"}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700"
                >
                  返回 4 窗工作台
                </button>
              </div>
            </div>
          ) : isConnected && needsUpgrade ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50/90 p-3.5 dark:border-amber-700/80 dark:bg-amber-950/45">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white">
                  <AlertTriangle className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-amber-950 dark:text-amber-100">
                    <span>检测到旧版伴侣 v{activeVersion}，建议立即升级至 v{LATEST_COMPANION_VERSION}</span>
                    <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-900/80 dark:text-amber-200">
                      修复跳转拒连
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                    v1.0.0 在中转站发生跨域名跳转（如 <code className="font-mono">vsllm.com → vsllm.cc</code>
                    ）后会被 Chrome 再次拦截。下载下方 v{LATEST_COMPANION_VERSION} 新包覆盖原解压文件夹，在扩展页点刷新（↻）再刷新本页即可完成升级。
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200/90 bg-amber-50/80 px-3.5 py-2.5 dark:border-amber-900/70 dark:bg-amber-950/35">
              <div className="flex items-center gap-2 min-w-0">
                <Puzzle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="text-xs font-bold text-amber-950 dark:text-amber-200">
                  尚未检测到伴侣插件 · 3 步安装 v{LATEST_COMPANION_VERSION}（约 30 秒），站内直开 + 真窗平铺
                </div>
              </div>
              <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                未连接
              </span>
            </div>
          )}

          {/* v1.1.0 Key Upgrades Highlight */}
          <div className="rounded-xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/80 via-blue-50/60 to-white p-3.5 dark:border-indigo-900/70 dark:from-indigo-950/40 dark:via-blue-950/30 dark:to-slate-900">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-indigo-950 dark:text-indigo-200">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span>v{LATEST_COMPANION_VERSION} 两大核心升级</span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-indigo-100 bg-white/90 p-2.5 dark:border-indigo-900/60 dark:bg-slate-950/70">
                <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-slate-900 dark:text-white">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-black text-white">
                    1
                  </span>
                  <span>按标签页动态去头 · 彻底修跳转拒连</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                  彻底解决 <code className="font-mono text-indigo-700 dark:text-indigo-300">vsllm.com → vsllm.cc</code>{" "}
                  等跨域名 301/302 跳转与站内点击后的「拒绝连接」，且严格只对 RelayPrice 标签页生效。
                </p>
              </div>
              <div className="rounded-lg border border-indigo-100 bg-white/90 p-2.5 dark:border-indigo-900/60 dark:bg-slate-950/70">
                <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-slate-900 dark:text-white">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[10px] font-black text-white">
                    2
                  </span>
                  <span>伴侣独立真窗 + 4 窗平铺</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                  <span className="inline-flex items-center gap-0.5 font-semibold text-blue-700 dark:text-blue-300">
                    <ExternalLink className="h-3 w-3" />
                    原生 Cookie / 过 Turnstile 人机盾
                  </span>
                  ，在真窗里照样一键本地填表、自动发现并确认回填 API Key 到工作台。
                </p>
              </div>
            </div>
          </div>

          {/* 3-Step Visual Installation Wizard */}
          {showInstallSteps && (
            <div className="space-y-3">
              {/* Step 1 */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-extrabold text-white">
                    1
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                        一键下载 v{LATEST_COMPANION_VERSION} 插件包（~24KB）
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        完全开源、无编译混淆（纯 JSON/JS 可逐行审查）、零后台上传、无需登录应用商店。
                      </p>
                    </div>
                    <a
                      href={EXT_DOWNLOAD_URL}
                      download="relayprice-companion-ext.zip"
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm shadow-blue-600/25 transition-colors hover:bg-blue-700"
                    >
                      <Download className="h-4 w-4 shrink-0" />
                      <span>下载 RelayPrice 4窗伴侣 v{LATEST_COMPANION_VERSION} 插件包（.zip）</span>
                    </a>
                  </div>
                </div>
              </div>

              {/* Step 2 */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-extrabold text-white">
                    2
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                        解压并打开浏览器扩展管理页
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        将下载的 v{LATEST_COMPANION_VERSION} ZIP 解压到常驻文件夹（升级老版本可直接覆盖原文件夹），复制下方地址粘贴到新标签页地址栏，并打开右上角
                        <span className="mx-1 rounded bg-slate-200/80 px-1.5 py-0.5 font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                          开发者模式
                        </span>
                        开关。
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy("chrome", CHROME_EXT_URL)}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/40 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-500"
                      >
                        <div className="min-w-0">
                          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                            Chrome / Brave / Arc
                          </div>
                          <div className="truncate font-mono text-xs font-bold text-slate-800 dark:text-slate-100">
                            {CHROME_EXT_URL}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {copiedKey === "chrome" ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              复制
                            </>
                          )}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopy("edge", EDGE_EXT_URL)}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/40 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-500"
                      >
                        <div className="min-w-0">
                          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                            Microsoft Edge
                          </div>
                          <div className="truncate font-mono text-xs font-bold text-slate-800 dark:text-slate-100">
                            {EDGE_EXT_URL}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {copiedKey === "edge" ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              复制
                            </>
                          )}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Step 3 */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-extrabold text-white">
                    3
                  </span>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                        {needsUpgrade
                          ? "在扩展页刷新卡片（↻）或重新加载目录"
                          : "拖入或点击「加载已解压的扩展程序」"}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        {needsUpgrade ? (
                          <>
                            覆盖原目录后在扩展管理页点击本扩展卡片右下角的{" "}
                            <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                              重新加载 ↻
                            </span>
                            （确认版本号变为 <code className="font-mono font-bold">{LATEST_COMPANION_VERSION}</code>），随后点击下方「刷新页面激活」即可生效！
                          </>
                        ) : (
                          <>
                            在扩展管理页点击左上角
                            <span className="mx-1 inline-flex items-center gap-0.5 rounded bg-slate-200/80 px-1.5 py-0.5 font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                              <FolderOpen className="h-3 w-3" />
                              加载已解压的扩展程序
                            </span>
                            （或直接拖入解压后的文件夹），选中包含 <code className="font-mono">manifest.json</code>{" "}
                            的目录，随后刷新页面或点击下方「重新检测连接」立刻亮绿灯！
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={probing}
                        onClick={handleRecheck}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3.5 py-2 text-xs font-bold text-blue-700 transition-colors hover:bg-blue-50 disabled:opacity-60 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-950/50"
                      >
                        {probing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {probing ? "正在检测伴侣连接…" : "重新检测连接"}
                      </button>

                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        刷新页面激活
                      </button>
                    </div>

                    {probeNotFound && (!isConnected || needsUpgrade) && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
                        {needsUpgrade ? (
                          <>
                            当前标签页仍连着旧版 v{activeVersion}：Chrome 升级扩展后需刷新当前标签页才能注入新版脚本，请点击右侧
                            <strong className="mx-0.5">「刷新页面激活」</strong>。
                          </>
                        ) : (
                          <>
                            暂未收到伴侣回执：Chrome 首次加载扩展后不会自动注入已打开的旧标签页，请点击右侧
                            <strong className="mx-0.5">「刷新页面激活」</strong>
                            ，刷新后顶栏会自动亮起绿灯。
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Privacy & Security Commitment Card (3 points) */}
          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/55 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>隐私与安全承诺（纯本地 MV3 · 零云端上报）</span>
            </div>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-emerald-950/85 dark:text-emerald-200/85">
              <li className="flex items-start gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  <strong>严格限定 RelayPrice 标签页与伴侣真窗：</strong>
                  通过按标签页动态作用域的 <code className="font-mono">declarativeNetRequest</code>（仅对 RelayPrice
                  所在标签页的 <code className="font-mono">tabIds</code> + <code className="font-mono">sub_frame</code>
                  生效）解决跨域名跳转拒连，绝不影响你访问其他任何普通标签页的安全头。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  <strong>本地填表绝不上传密码：</strong>
                  仅在你主动点击「⚡ 本地填表」后于浏览器本机内存完成填写，扩展内部零外网请求、零云端上传、不持久化任何密码或密钥。
                </span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  <strong>绝不触碰验证码与支付：</strong>
                  无论站内小窗还是伴侣真窗，绝不自动点击提交按钮，绝不触碰 Turnstile / reCAPTCHA 等人机校验或支付页面；发现 API Key 也仅在你主动点击「回填到 RelayPrice」后才传回工作台。
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
