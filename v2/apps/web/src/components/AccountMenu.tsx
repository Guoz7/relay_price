import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ChevronDown, Cloud, Database, KeyRound, Lock, LogIn, ShoppingCart, Sparkles, User } from "lucide-react";
import { appStore, useAppStore } from "../lib/store";

/**
 * 账号菜单：保留 3 种登录状态的触发按钮，弹层提供
 * 「Key 验真工作台」（未登录也可进入）/「实测证据流」/「云端加密同步 · 登录」。
 * 零第三方下拉库：点击外部、Escape、路由变更均自动关闭。
 */
export function AccountMenu() {
  const [location] = useLocation();
  const { vault, authUser, authUnlocked, syncStatus } = useAppStore();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [location]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const state: "unlocked" | "locked" | "guest" = authUser ? (authUnlocked ? "unlocked" : "locked") : "guest";
  const triggerTone =
    state === "unlocked"
      ? "border-emerald-200 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100/80 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
      : state === "locked"
        ? "border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100/80 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
        : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200";

  const triggerTitle = authUser
    ? authUnlocked
      ? `已云端加密同步 (${syncStatus === "syncing" ? "同步中" : `v${authUser.vaultVersion}`})`
      : "云端加密档案待解锁"
    : "Key 验真工作台、实测证据流与云端加密同步";

  const itemCls =
    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-slate-700 transition-colors hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:outline-none dark:text-slate-200 dark:hover:bg-slate-800 dark:focus-visible:bg-slate-800";

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={state === "unlocked" ? `账号菜单：${authUser?.displayName ?? "已同步"}` : state === "locked" ? "解锁云端同步与账号菜单" : "登录 / 免费注册与 Key 工作台"}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border px-2 sm:px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${triggerTone}`}
        title={triggerTitle}
      >
        {state === "unlocked" ? (
          <>
            <Cloud className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="hidden sm:inline max-w-[96px] truncate">{authUser?.displayName}</span>
          </>
        ) : state === "locked" ? (
          <>
            <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span className="hidden sm:inline whitespace-nowrap">解锁同步</span>
          </>
        ) : (
          <>
            <User className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span className="hidden sm:inline whitespace-nowrap">登录 / 注册</span>
          </>
        )}
        {vault.length > 0 && (
          <span className="hidden sm:inline-flex rounded-full bg-blue-100 px-1.5 py-px text-[10.5px] font-semibold leading-4 text-blue-700 tnum dark:bg-blue-950 dark:text-blue-300">
            {vault.length}
          </span>
        )}
        <ChevronDown className={`h-3 w-3 shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="账号菜单"
          className="absolute right-0 top-full z-50 mt-1.5 w-64 rounded-xl border border-slate-200/90 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <Link href="/verify" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
            <KeyRound className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">密码本 & Key 资产舱</span>
              <span className="block text-[11px] text-slate-400">账号密码 · 多 Key · 每日签到 · 云端加密</span>
            </span>
            <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
              {vault.length}
            </span>
          </Link>

          <Link href="/community" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
            <Sparkles className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <span className="min-w-0 flex-1 font-medium">实测证据流</span>
          </Link>

          {authUser?.isAdmin && (
            <>
              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
              <div className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-semibold tracking-wide text-indigo-600 dark:text-indigo-400">
                管理员专属工作台
              </div>
              <Link href="/admin?tab=procurement" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
                <ShoppingCart className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">企业进货采购台</span>
                  <span className="block text-[11px] text-slate-400">单模型寻源与主备控制台</span>
                </span>
              </Link>
              <Link href="/admin" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
                <Database className="h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">数据治理后台</span>
                  <span className="block text-[11px] text-slate-400">全库站点、汇率队列与广告位</span>
                </span>
              </Link>
            </>
          )}

          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

          {state === "guest" ? (
            <div className="grid grid-cols-2 gap-1.5 p-1">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  appStore.setAuthModalTab("register");
                  appStore.setAuthModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
              >
                免费注册
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  appStore.setAuthModalTab("login");
                  appStore.setAuthModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <LogIn className="h-3.5 w-3.5" /> 登录
              </button>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => {
                setOpen(false);
                appStore.setAuthModalOpen(true);
              }}
            >
              {state === "locked" ? (
                <Lock className="h-4 w-4 shrink-0 text-amber-600" />
              ) : (
                <Cloud className="h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <span className="min-w-0 flex-1 font-medium">
                {state === "locked" ? "输入密码解锁云端同步" : "云端加密同步与账号设置"}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
