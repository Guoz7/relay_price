import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ArrowRight, Camera, Check, Copy, Menu, MessageCircle, Moon, Scale, Search, ShoppingCart, Sun, X } from "lucide-react";
import { isMaskedDomain } from "../lib/api";
import { lazyWithRecovery } from "../lib/chunkRecovery";
import { FOOTER_LINKS, MOBILE_EXTRA_LINKS, PRIMARY_NAV } from "../lib/nav";
import { appStore, useAppStore } from "../lib/store";
import { isDarkTheme, toggleTheme } from "../lib/theme";
import { AccountMenu } from "./AccountMenu";
import { ErrorBoundary } from "./ErrorBoundary";

const NAV_ACTIVE = "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300";
const OWNER_QQ = "547366488";

const AuthModal = lazyWithRecovery(() => import("./AuthModal").then((module) => ({ default: module.AuthModal })));
const CommandSearch = lazyWithRecovery(() => import("./CommandSearch").then((module) => ({ default: module.CommandSearch })));
const KeyTesterDrawer = lazyWithRecovery(() => import("./KeyTesterDrawer").then((module) => ({ default: module.KeyTesterDrawer })));
const MiniBrowserModal = lazyWithRecovery(() => import("./MiniBrowserModal").then((module) => ({ default: module.MiniBrowserModal })));
const RealShowcaseModal = lazyWithRecovery(() => import("./RealShowcaseModal").then((module) => ({ default: module.RealShowcaseModal })));

// This effect only runs once Suspense has committed the overlay and its own listeners are installed.
function OverlayReady({ onReady }: { onReady: (ready: boolean) => void }) {
  useEffect(() => {
    onReady(true);
    return () => onReady(false);
  }, [onReady]);
  return null;
}

export function LazyOverlay({ active, children, onReady }: {
  active: boolean;
  children: ReactNode;
  onReady?: (ready: boolean) => void;
}) {
  const [openedOnce, setOpenedOnce] = useState(active);
  useEffect(() => {
    if (active) setOpenedOnce(true);
  }, [active]);
  if (!active && !openedOnce) return null;
  return (
    <Suspense fallback={null}>
      {children}
      {onReady && <OverlayReady onReady={onReady} />}
    </Suspense>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const [dark, setDark] = useState(isDarkTheme);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copiedOwnerQq, setCopiedOwnerQq] = useState(false);
  const [searchReady, setSearchReady] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [capturePending, setCapturePending] = useState(false);
  const queuedCompanionMessages = useRef<MessageEvent[]>([]);
  const {
    compare,
    authUser,
    siteTokenMap,
    cmdOpen,
    workspaceTabs,
    workspaceOpen,
    extInstallModalOpen,
    keyTester,
    realShowcase,
    authModalOpen,
  } = useAppStore();

  const resolveCompareLabel = (raw: string, idx: number): string => {
    const mapped = siteTokenMap[raw];
    if (mapped) return mapped;
    if (raw.startsWith("rp_") || isMaskedDomain(raw)) return `候选站 #${idx + 1}`;
    return raw;
  };

  useEffect(() => {
    void appStore.restoreAuthSession();
  }, []);

  // Only READY and unsolicited captures can arrive before the workspace sends its first request.
  useEffect(() => {
    if (workspaceReady) {
      for (const event of queuedCompanionMessages.current.splice(0)) window.dispatchEvent(event);
      setCapturePending(false);
      return;
    }
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const message = event.data as { type?: unknown; version?: unknown } | null;
      if (!message || typeof message !== "object") return;
      if (message.type === "RELAYPRICE_COMPANION_READY") {
        const version = typeof message.version === "string" ? message.version.trim() || "1.0.0" : "1.0.0";
        appStore.setCompanionExtVersion(version);
      } else if (message.type === "RELAYPRICE_KEY_CAPTURED") {
        queuedCompanionMessages.current.push(event);
        setCapturePending(true);
      }
    };
    window.addEventListener("message", onMessage);
    window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, [workspaceReady]);

  // Let AuthModal apply the original login/register reason and email prefill exactly once.
  const hasAuthIntent = useMemo(() => {
    if (authUser || typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    const auth = params.get("auth")?.trim().toLowerCase();
    return auth === "login" || auth === "register" || Boolean(params.get("email")?.includes("@"));
  }, [authUser]);

  // Hand off to CommandSearch after its first commit, including Escape during the download.
  useEffect(() => {
    if (searchReady) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        appStore.setCmdOpen(!appStore.getSnapshot().cmdOpen);
      } else if (event.key === "Escape" && appStore.getSnapshot().cmdOpen) {
        appStore.setCmdOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchReady]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location]);

  const onToggleTheme = () => setDark(toggleTheme() === "dark");

  const handleBasketShowcase = () => {
    appStore.openRealShowcase({
      sites: compare.map((d) => ({ domain: d, name: d })),
      style: "frame",
      caption: `实机对比 ${compare.length} 家 AI 中转站`,
    });
  };

  const showCompareBasket =
    compare.length > 0 &&
    !location.startsWith("/compare") &&
    !location.startsWith("/verify") &&
    !location.startsWith("/playground") &&
    !location.startsWith("/setup") &&
    !location.startsWith("/advertise") &&
    !location.startsWith("/admin");

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] text-slate-800 dark:bg-slate-950 dark:text-slate-100">
      <header className="sticky top-0 z-40 border-b border-slate-200/75 bg-white/92 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/92">
        <div className="mx-auto flex h-12 sm:h-14 max-w-[1380px] flex-nowrap items-center justify-between gap-1.5 sm:gap-2 px-3 sm:px-6">
          <div className="flex items-center gap-2 sm:gap-2.5 lg:gap-3 xl:gap-4 min-w-0">
            <Link href="/" className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs">
                <svg viewBox="0 0 24 24" fill="none" className="h-4.5 w-4.5" aria-hidden="true">
                  <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.8" />
                  <circle cx="12" cy="12" r="4.6" stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.8" />
                  <line x1="12" y1="12" x2="17.8" y2="6.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
                  <circle cx="17.8" cy="6.2" r="1.7" fill="#34D399" />
                  <circle cx="12" cy="12" r="1.8" fill="currentColor" />
                </svg>
              </span>
              <span className="text-[15px] sm:text-[15.5px] font-semibold tracking-tight whitespace-nowrap text-slate-900 dark:text-white">
                中转雷达
              </span>
            </Link>

            <nav aria-label="主导航" className="hidden lg:flex flex-nowrap items-center gap-0.5 xl:gap-1 shrink-0">
              {PRIMARY_NAV.map((item) => {
                const active = item.isActive(location);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center whitespace-nowrap shrink-0 rounded-lg px-2.5 xl:px-3 py-1.5 text-[13px] xl:text-[13.5px] font-medium transition-colors ${
                      active
                        ? NAV_ACTIVE
                        : "text-slate-600 hover:bg-slate-100/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/60"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => appStore.setCmdOpen(true)}
              aria-label="搜模型或站点"
              className="flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-200/90 bg-slate-50/80 px-2.5 py-1.5 text-[12.5px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
            >
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="hidden sm:inline lg:hidden xl:inline whitespace-nowrap">搜模型或站点...</span>
              <kbd className="hidden sm:inline shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-400 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
                ⌘K
              </kbd>
            </button>

            {authUser?.isAdmin && (
              <Link
                href="/admin?tab=procurement"
                className={`hidden md:inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border px-2.5 py-1.5 text-[12.5px] font-semibold transition-colors ${
                  location.startsWith("/admin")
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
                    : "border-indigo-200/90 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100/80 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-300"
                }`}
                title="进入管理员企业进货采购工作台"
              >
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
                <span>采购工作台</span>
              </Link>
            )}

            <AccountMenu />

            <button
              type="button"
              onClick={onToggleTheme}
              className="shrink-0 rounded-lg border border-slate-200/90 bg-white p-1.5 text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="切换明暗主题"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden inline-flex shrink-0 items-center justify-center rounded-lg border border-slate-200/90 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label={mobileMenuOpen ? "收起导航菜单" : "展开全部导航菜单"}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Compact single-row horizontal scroll nav for <1024px */}
        <div className="rp-no-scrollbar flex lg:hidden flex-nowrap items-center gap-1 overflow-x-auto border-t border-slate-100 px-2.5 sm:px-6 py-1 md:py-1.5 dark:border-slate-900">
          {PRIMARY_NAV.map((item) => {
            const active = item.isActive(location);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 md:px-3 md:py-1.5 text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                  active ? NAV_ACTIVE : "text-slate-600 dark:text-slate-300"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </div>

        {/* Full Mobile Drawer for <1024px (includes primary + governance/trust/merchant/about links) */}
        {mobileMenuOpen && (
          <div className="lg:hidden max-h-[calc(100dvh-5.5rem)] overflow-y-auto border-t border-slate-200/80 bg-white px-3.5 py-3 shadow-lg transition-all dark:border-slate-800 dark:bg-slate-950">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              核心入口
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PRIMARY_NAV.map((item) => {
                const active = item.isActive(location);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex min-h-[40px] items-center justify-between whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                      active
                        ? `border-transparent ${NAV_ACTIVE}`
                        : "border-slate-200/80 bg-slate-50/70 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    <span>{item.label}</span>
                  </Link>
                );
              })}
              {authUser?.isAdmin && (
                <Link
                  href="/admin?tab=procurement"
                  aria-current={location.startsWith("/admin") ? "page" : undefined}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    location.startsWith("/admin")
                      ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
                      : "border-indigo-200/80 bg-indigo-50/60 text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-300"
                  }`}
                >
                  <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
                  <span>采购工作台</span>
                </Link>
              )}
            </div>

            <div className="mt-3.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              选站视图 · 工具 · 证据与合作
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {MOBILE_EXTRA_LINKS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex min-h-[40px] items-center whitespace-nowrap rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                >
                  {item.label}
                </Link>
              ))}
            </div>
            <div className="pb-safe" />
          </div>
        )}
      </header>

      <main
        className={`mx-auto w-full min-w-0 max-w-[1380px] flex-1 px-2.5 sm:px-5 lg:px-6 ${
          showCompareBasket ? "pt-2.5 pb-24 sm:pt-4 lg:pt-5" : "pt-2.5 pb-4 sm:py-4 lg:py-5"
        }`}
      >
        {children}
      </main>

      <footer className="border-t border-slate-200/75 bg-white py-4 sm:py-5 pb-safe text-[12.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        <div className="mx-auto flex max-w-[1380px] flex-wrap items-center justify-between gap-3 sm:gap-4 px-2.5 sm:px-5 lg:px-6">
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <span className="font-semibold text-slate-700 dark:text-slate-200">中转雷达</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              公开报价库
            </span>
            <button
              type="button"
              onClick={async () => {
                if (!navigator.clipboard?.writeText) return;
                try {
                  await navigator.clipboard.writeText(OWNER_QQ);
                  setCopiedOwnerQq(true);
                  window.setTimeout(() => setCopiedOwnerQq(false), 1800);
                } catch {
                  // Clipboard permission denied; never claim success
                }
              }}
              title="点击复制站长 QQ"
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50/80 px-2.5 py-0.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
            >
              <MessageCircle className="h-3 w-3 text-blue-500" />
              <span>联系 QQ：</span>
              <span className="font-mono font-semibold">{OWNER_QQ}</span>
              {copiedOwnerQq ? (
                <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" />
                  已复制
                </span>
              ) : (
                <Copy className="h-3 w-3 opacity-55" />
              )}
            </button>
            <span>价格按公开接口定时自动更新 · 充值前建议先 0 元或小额试跑</span>
          </div>
          <nav aria-label="页脚导航" className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {FOOTER_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="whitespace-nowrap hover:text-blue-600 dark:hover:text-blue-400"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>

      {/* Floating Compare Basket */}
      {showCompareBasket && (
        <div className="fixed inset-x-2.5 bottom-2.5 z-40 pb-safe sm:inset-x-auto sm:bottom-4 sm:left-1/2 sm:-translate-x-1/2 sm:pb-0">
          <div className="rp-no-scrollbar flex w-full max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white/95 px-2.5 py-2 shadow-xl backdrop-blur-md sm:w-auto sm:max-w-[95vw] sm:gap-2 sm:px-3.5 sm:py-2.5 dark:border-slate-700 dark:bg-slate-900/95">
            <Scale className="h-4 w-4 text-blue-600 shrink-0" />
            <span className="text-xs font-semibold whitespace-nowrap shrink-0 tnum">已选 {compare.length}/4 站</span>
            <div className="hidden lg:flex items-center gap-1 shrink-0">
              {compare.map((d, idx) => {
                const label = resolveCompareLabel(d, idx);
                return (
                <span
                  key={d}
                  title={label}
                  className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] dark:bg-slate-800"
                >
                  <span className="max-w-[120px] truncate">{label}</span>
                  <button
                    type="button"
                    onClick={() => appStore.toggleCompare(d)}
                    className="shrink-0 text-slate-400 hover:text-rose-500"
                    aria-label={`移除 ${label}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() =>
                appStore.openMultiWorkspace(
                  compare.map((d, idx) => ({ domain: siteTokenMap[d] || d, name: resolveCompareLabel(d, idx), siteToken: d.startsWith("rp_") ? d : undefined })),
                  compare.length >= 3 ? "grid4" : compare.length === 2 ? "split2" : "single",
                )
              }
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
            >
              同屏观察
            </button>
            <button
              type="button"
              onClick={handleBasketShowcase}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Camera className="h-3.5 w-3.5 shrink-0" /> 实机截图
            </button>
            <Link
              href={`/compare?s=${encodeURIComponent(compare.join(","))}`}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              立即 PK <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
            <button
              type="button"
              onClick={() => appStore.clearCompare()}
              className="min-h-[36px] sm:min-h-0 whitespace-nowrap shrink-0 px-1.5 sm:px-1 text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              清空
            </button>
          </div>
        </div>
      )}

      <ErrorBoundary scopeLabel="全站搜索" compact onReset={() => appStore.setCmdOpen(false)}>
        <LazyOverlay active={cmdOpen} onReady={setSearchReady}>
          <CommandSearch />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="站内开窗" compact onReset={() => appStore.closeAllWorkspace()}>
        <LazyOverlay
          active={workspaceOpen || workspaceTabs.length > 0 || extInstallModalOpen || capturePending}
          onReady={setWorkspaceReady}
        >
          <MiniBrowserModal />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="Key 验真抽屉" compact onReset={() => appStore.closeKeyTester()}>
        <LazyOverlay active={keyTester !== null}>
          <KeyTesterDrawer />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="实机截图" compact onReset={() => appStore.closeRealShowcase()}>
        <LazyOverlay active={realShowcase !== null}>
          <RealShowcaseModal />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="账号登录" compact onReset={() => appStore.setAuthModalOpen(false)}>
        <LazyOverlay active={authModalOpen || hasAuthIntent}>
          <AuthModal />
        </LazyOverlay>
      </ErrorBoundary>
    </div>
  );
}
