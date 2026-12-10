import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import {
  ArrowRight,
  Camera,
  Cloud,
  Database,
  Lock,
  Menu,
  Moon,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  TrendingDown,
  User,
  X,
  Zap,
} from "lucide-react";
import { appStore, useAppStore } from "../lib/store";
import { isDarkTheme, toggleTheme } from "../lib/theme";
import { AuthModal } from "./AuthModal";
import { CommandSearch } from "./CommandSearch";
import { KeyTesterDrawer } from "./KeyTesterDrawer";
import { MiniBrowserModal } from "./MiniBrowserModal";
import { RealShowcaseModal } from "./RealShowcaseModal";

const NAV_ITEMS = [
  {
    href: "/",
    label: "选好站",
    isActive: (loc: string) => loc === "/" || loc.startsWith("/stations"),
  },
  {
    href: "/playground",
    label: "实测沙盒",
    isActive: (loc: string) => loc.startsWith("/playground"),
  },
  {
    href: "/setup",
    label: "10秒配置",
    isActive: (loc: string) => loc.startsWith("/setup"),
  },
  {
    href: "/one-key",
    label: "One-Key",
    isActive: (loc: string) => loc.startsWith("/one-key"),
  },
  {
    href: "/models",
    label: "全模型库",
    isActive: (loc: string) => loc.startsWith("/models") || loc.startsWith("/model/"),
  },
  {
    href: "/sla",
    label: "团队开票",
    isActive: (loc: string) => loc.startsWith("/sla"),
  },
  {
    href: "/verify",
    label: "我的 Key",
    isActive: (loc: string) => loc.startsWith("/verify"),
  },
];

const MOBILE_MORE_LINKS = [
  { href: "/trust", label: "避坑红黑榜" },
  { href: "/changes", label: "调价监控" },
  { href: "/stations", label: "三旗舰横评" },
  { href: "/membership", label: "¥199/年 省心会员" },
  { href: "/governance", label: "治理与透明度" },
  { href: "/merchant", label: "商家认领" },
  { href: "/advertise", label: "认证与合作" },
  { href: "/submit", label: "提交收录 / 纠错" },
  { href: "/about", label: "评分方法" },
];

export function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { compare, vault, authUser, authUnlocked, syncStatus } = useAppStore();
  const [dark, setDark] = useState(isDarkTheme);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    void appStore.restoreAuthSession();
  }, []);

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
    !location.startsWith("/advertise") &&
    !location.startsWith("/admin");

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] text-slate-800 dark:bg-slate-950 dark:text-slate-100">
      <header className="sticky top-0 z-40 border-b border-slate-200/75 bg-white/92 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/92">
        <div className="mx-auto flex h-14 max-w-[1380px] flex-nowrap items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex items-center gap-2.5 lg:gap-3 xl:gap-4 min-w-0 shrink-0">
            <Link href="/" className="flex items-center gap-2 whitespace-nowrap shrink-0">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-[12px] font-bold text-white shadow-xs">
                RP
              </span>
              <span className="text-[15.5px] font-semibold whitespace-nowrap text-slate-900 dark:text-white">
                RelayPrice
              </span>
            </Link>

            <nav className="hidden lg:flex flex-nowrap items-center gap-0.5 xl:gap-1 shrink-0">
              {NAV_ITEMS.map((item) => {
                const active = item.isActive(location);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`inline-flex items-center whitespace-nowrap shrink-0 rounded-lg px-2 xl:px-2.5 py-1.5 text-[12.5px] xl:text-[13.5px] font-medium transition-colors ${
                      active
                        ? "bg-slate-100/90 text-blue-600 dark:bg-slate-800/90 dark:text-blue-400"
                        : "text-slate-600 hover:bg-slate-100/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/60"
                    }`}
                  >
                    {item.label}
                    {item.href === "/verify" && vault.length > 0 && (
                      <span className="ml-1.5 rounded-full bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 tnum dark:bg-blue-950 dark:text-blue-300">
                        {vault.length}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => appStore.setCmdOpen(true)}
              className="flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-200/90 bg-slate-50/80 px-2.5 py-1.5 text-[12.5px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
            >
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="hidden sm:inline lg:hidden xl:inline whitespace-nowrap">搜模型或站点...</span>
              <kbd className="hidden sm:inline shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-400 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                authUser && authUnlocked
                  ? "border-emerald-200 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100/80 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : authUser && !authUnlocked
                    ? "border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100/80 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
                    : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
              title={
                authUser
                  ? authUnlocked
                    ? `已云端加密同步 (${syncStatus === "syncing" ? "同步中" : `v${authUser.vaultVersion}`})`
                    : "点击输入密码解锁云端加密档案"
                  : "登录或注册，云端端到端加密管理自己用过的站点、账号与 Key"
              }
            >
              {authUser ? (
                authUnlocked ? (
                  <>
                    <Cloud className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span className="max-w-[96px] truncate">{authUser.displayName}</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span className="hidden sm:inline whitespace-nowrap">解锁同步</span>
                  </>
                )
              ) : (
                <>
                  <User className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <span className="whitespace-nowrap">登录管理</span>
                </>
              )}
            </button>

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
        <div className="flex lg:hidden items-center gap-1.5 overflow-x-auto border-t border-slate-100 px-4 py-2 dark:border-slate-900">
          {NAV_ITEMS.map((item) => {
            const active = item.isActive(location);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`inline-flex items-center whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-medium ${
                  active ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300" : "text-slate-600 dark:text-slate-300"
                }`}
              >
                {item.label}
                {item.href === "/verify" && vault.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-blue-100 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 tnum dark:bg-blue-950 dark:text-blue-300">
                    {vault.length}
                  </span>
                )}
              </Link>
            );
          })}
        </div>

        {/* Full Mobile Drawer for <1024px (includes primary + governance/trust/merchant/about links) */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-slate-200/80 bg-white px-4 py-3.5 shadow-lg dark:border-slate-800 dark:bg-slate-950">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              核心入口
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {NAV_ITEMS.map((item) => {
                const active = item.isActive(location);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center justify-between whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold ${
                      active
                        ? "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300"
                        : "border-slate-200/80 bg-slate-50/70 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.href === "/verify" && vault.length > 0 && (
                      <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 tnum dark:bg-blue-950 dark:text-blue-300">
                        {vault.length}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>

            <div className="mt-3.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              治理 · 信任 · 合作与工具
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {MOBILE_MORE_LINKS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="whitespace-nowrap rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                >
                  {item.label}
                </Link>
              ))}
            </div>
          </div>
        )}
      </header>

      <main
        className={`mx-auto w-full max-w-[1380px] flex-1 px-4 sm:px-6 ${
          showCompareBasket ? "pt-4 pb-24 sm:pt-5" : "py-4 sm:py-5"
        }`}
      >
        {children}
      </main>

      <footer className="border-t border-slate-200/75 bg-white py-5 text-[12.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        <div className="mx-auto flex max-w-[1380px] flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold text-slate-700 dark:text-slate-200">RelayPrice v2</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              实时库
            </span>
            <span>价格按公开接口定时自动更新 · 充值前建议先 0 元或小额试跑</span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/playground" className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-blue-600 hover:underline dark:text-blue-400">
              <Zap className="h-3.5 w-3.5" /> 实测沙盒
            </Link>
            <Link href="/setup" className="inline-flex items-center gap-1 whitespace-nowrap hover:text-blue-600">
              <Terminal className="h-3.5 w-3.5" /> 10秒配置
            </Link>
            <Link href="/one-key" className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              <Sparkles className="h-3.5 w-3.5" /> One-Key
            </Link>
            <Link href="/stations" className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-blue-600">
              <Scale className="h-4 w-4" /> 三旗舰横评
            </Link>
            <Link href="/trust" className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-blue-600">
              <ShieldCheck className="h-4 w-4" /> 避坑红黑榜
            </Link>
            <Link href="/changes" className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-blue-600">
              <TrendingDown className="h-4 w-4" /> 调价监控
            </Link>
            <Link href="/membership" className="whitespace-nowrap font-medium text-blue-600 hover:underline dark:text-blue-400">
              ¥199/年 会员
            </Link>
            <Link href="/sla" className="whitespace-nowrap font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              团队开票与自营
            </Link>
            <Link href="/governance" className="whitespace-nowrap hover:text-blue-600">
              治理与透明度
            </Link>
            <Link href="/submit" className="whitespace-nowrap hover:text-blue-600">
              提交收录 / 纠错
            </Link>
            <Link href="/merchant" className="whitespace-nowrap hover:text-blue-600">
              商家认领
            </Link>
            <Link href="/advertise" className="whitespace-nowrap hover:text-blue-600">
              认证与合作
            </Link>
            <Link href="/about" className="whitespace-nowrap hover:text-blue-600">
              评分方法
            </Link>
            <Link
              href="/admin"
              className="inline-flex items-center gap-1.5 whitespace-nowrap text-slate-400 transition-colors hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
              title="站长与运维数据治理后台"
            >
              <Database className="h-3.5 w-3.5" /> 数据治理台
            </Link>
          </div>
        </div>
      </footer>

      {/* Floating Compare Basket */}
      {showCompareBasket && (
        <div className="fixed bottom-4 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 items-center gap-2 overflow-x-auto rounded-2xl border border-slate-200 bg-white/95 px-3.5 py-2.5 shadow-xl backdrop-blur-md dark:border-slate-700 dark:bg-slate-900/95">
          <Scale className="h-4 w-4 text-blue-600 shrink-0" />
          <span className="text-xs font-semibold whitespace-nowrap shrink-0 tnum">已选 {compare.length}/4 站</span>
          <div className="hidden lg:flex items-center gap-1 shrink-0">
            {compare.map((d) => (
              <span
                key={d}
                className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] dark:bg-slate-800"
              >
                <span className="max-w-[120px] truncate">{d}</span>
                <button
                  type="button"
                  onClick={() => appStore.toggleCompare(d)}
                  className="shrink-0 text-slate-400 hover:text-rose-500"
                  aria-label={`移除 ${d}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              appStore.openMultiWorkspace(
                compare.map((d) => ({ domain: d, name: d })),
                compare.length >= 3 ? "grid4" : compare.length === 2 ? "split2" : "single",
              )
            }
            className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            同屏观察
          </button>
          <button
            type="button"
            onClick={handleBasketShowcase}
            className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-gradient-to-r from-indigo-600 to-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:from-indigo-700 hover:to-blue-700"
          >
            <Camera className="h-3.5 w-3.5 shrink-0" /> 实机截图
          </button>
          <Link
            href={`/compare?s=${encodeURIComponent(compare.join(","))}`}
            className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            立即 PK <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
          <button
            type="button"
            onClick={() => appStore.clearCompare()}
            className="whitespace-nowrap shrink-0 px-1 text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            清空
          </button>
        </div>
      )}

      <CommandSearch />
      <MiniBrowserModal />
      <KeyTesterDrawer />
      <RealShowcaseModal />
      <AuthModal />
    </div>
  );
}
