import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  ChevronDown,
  Cloud,
  Database,
  FlaskConical,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Plus,
  Receipt,
  ShoppingCart,
  Terminal,
  User,
  Wallet,
} from "lucide-react";
import { fetchGatewayAccount, fetchGatewayFreeQuota, tokenScopeTag } from "../lib/gatewayClient";
import { appStore, useAppStore } from "../lib/store";

function formatBalanceCny(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `¥${value.toFixed(4)}`;
  return `¥${value.toFixed(2)}`;
}

function accountInitial(displayName?: string | null, username?: string | null): string {
  const raw = (displayName || username || "U").trim();
  return raw ? raw.slice(0, 1).toUpperCase() : "U";
}

/**
 * 标准 SaaS 右上角用户账户中心：
 * 统一收口个人账户信息、自营 API 实时余额与充值、密码本与 Key 管理、
 * 自营 API Key / 账单消费明细、客户端配端、云端加密同步与退出登录。
 */
export function AccountMenu() {
  const [location, setLocation] = useLocation();
  const qc = useQueryClient();
  const { vault, authUser, authToken, authUnlocked, syncStatus } = useAppStore();
  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const signedIn = Boolean(authUser && authToken);
  const sessionScope = tokenScopeTag(authToken);

  // Share the exact React Query key with GatewayConsolePanel so balance stays live with zero duplicate fetches
  const accountQ = useQuery({
    queryKey: ["gateway-console", "account", sessionScope],
    queryFn: () => fetchGatewayAccount(authToken),
    enabled: signedIn,
    staleTime: 15_000,
    retry: false,
  });

  // Share the exact React Query key with GatewayConsolePanel; lazy-fetch only when user opens the menu
  const freeQuotaQ = useQuery({
    queryKey: ["gateway-console", "free-quota", sessionScope],
    queryFn: () => fetchGatewayFreeQuota(authToken),
    enabled: signedIn && open,
    staleTime: 20_000,
    retry: false,
  });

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

  const state: "unlocked" | "locked" | "guest" = signedIn ? (authUnlocked ? "unlocked" : "locked") : "guest";
  const wallet = accountQ.data?.wallet ?? null;
  const hasBalance = wallet != null && Number.isFinite(wallet.balanceCny);
  const balanceText = hasBalance ? formatBalanceCny(wallet.balanceCny) : accountQ.isLoading ? "…" : "—";
  const isWalletFrozen = wallet?.status === "frozen";
  const freeCampaign = freeQuotaQ.data?.campaign ?? null;
  const freeRemaining = freeQuotaQ.data?.dailyCallsRemaining;

  const displayName = authUser?.displayName || authUser?.username || "我的账号";
  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setOpen(false);
    const scopeToClear = sessionScope;
    qc.removeQueries({
      queryKey: ["gateway-console"],
      predicate: (query) => {
        const key = query.queryKey;
        return key.length < 3 || key[2] === scopeToClear;
      },
    });
    try {
      await appStore.logoutAccount(false);
    } catch {
      // Logout completed locally; ignore non-fatal local backup notice here
    } finally {
      setLoggingOut(false);
    }
  };

  const goTo = (href: string) => {
    setOpen(false);
    setLocation(href);
  };

  const itemCls =
    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-slate-700 transition-colors hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:outline-none dark:text-slate-200 dark:hover:bg-slate-800/90 dark:focus-visible:bg-slate-800/90";

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={
          signedIn
            ? `用户中心：${displayName}${hasBalance ? `，余额 ${balanceText}` : ""}`
            : "登录 / 注册与个人密码本"
        }
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border px-2 sm:px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
          signedIn
            ? "border-slate-200/90 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-slate-600 dark:hover:bg-slate-800/90"
            : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800/90"
        }`}
        title={
          signedIn
            ? `${displayName} · ${state === "unlocked" ? (syncStatus === "syncing" ? "云同步中" : "云同步已解锁") : "云同步待解锁"}${hasBalance ? ` · 余额 ${balanceText}` : ""}`
            : "登录 / 注册，管理余额、密码本与 API Key"
        }
      >
        {signedIn ? (
          <>
            <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[10.5px] font-semibold text-white">
              {accountInitial(authUser?.displayName, authUser?.username)}
              <span
                aria-hidden="true"
                className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1.5 ring-white dark:ring-slate-900 ${
                  state === "unlocked" ? "bg-emerald-500" : "bg-amber-400"
                }`}
              />
            </span>
            <span className="hidden sm:inline max-w-[78px] truncate font-medium">{displayName}</span>
            {hasBalance && (
              <span className="hidden md:inline-flex items-center rounded bg-slate-100 px-1.5 py-px font-mono text-[11px] font-semibold text-slate-700 tnum dark:bg-slate-800 dark:text-emerald-300">
                {balanceText}
              </span>
            )}
          </>
        ) : (
          <>
            <User className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
            <span className="hidden sm:inline whitespace-nowrap">登录 / 注册</span>
            {vault.length > 0 && (
              <span className="hidden sm:inline-flex rounded-full bg-blue-100 px-1.5 py-px text-[10.5px] font-semibold leading-4 text-blue-700 tnum dark:bg-blue-950 dark:text-blue-300">
                {vault.length}
              </span>
            )}
          </>
        )}
        <ChevronDown className={`h-3 w-3 shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="用户账户中心"
          className="absolute right-0 top-full z-50 mt-1.5 w-[296px] overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl dark:border-slate-700/90 dark:bg-slate-900"
        >
          {/* Section 1: User Identity & Wallet Balance / Guest Auth */}
          {signedIn ? (
            <div className="border-b border-slate-100 bg-slate-50/75 px-3.5 py-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                    {displayName}
                  </div>
                  {authUser?.username && authUser.username !== displayName && (
                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {authUser.username}
                    </div>
                  )}
                </div>
                {state === "locked" ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      appStore.setAuthModalOpen(true);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-300/80 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 transition-colors hover:bg-amber-100 dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60"
                  >
                    <Lock className="h-2.5 w-2.5" />
                    <span>解锁同步</span>
                  </button>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    <Cloud className="h-2.5 w-2.5" />
                    <span>{syncStatus === "syncing" ? "同步中" : "已同步"}</span>
                  </span>
                )}
              </div>

              {/* Wallet Balance + Instant Recharge */}
              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                    <Wallet className="h-3 w-3 shrink-0 text-slate-400" />
                    <span>自营 API 余额</span>
                    {isWalletFrozen && (
                      <span className="rounded bg-rose-100 px-1 py-px text-[9.5px] font-semibold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                        已冻结
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[17px] font-bold leading-tight text-slate-900 tnum dark:text-white">
                    {balanceText}
                  </div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => goTo("/api?action=recharge")}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>充值</span>
                </button>
              </div>

              {freeCampaign && freeRemaining != null && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => goTo("/api")}
                  className="mt-2 flex w-full items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-left text-[11.5px] transition-colors hover:text-blue-600 dark:border-slate-800 dark:hover:text-blue-400"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        freeRemaining === 0 ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                    />
                    <span className="truncate">今日免费 {freeCampaign.modelDisplayName}</span>
                  </span>
                  <span
                    className={`shrink-0 font-mono font-semibold tnum ${
                      freeRemaining === 0
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {freeRemaining}/{freeCampaign.dailyCalls} 次
                  </span>
                </button>
              )}
            </div>
          ) : (
            <div className="border-b border-slate-100 bg-slate-50/75 px-3.5 py-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">
                账号与个人资产中心
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                登录后可充值调用自营 API、跨设备加密同步密码本
              </p>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    appStore.setAuthModalTab("register");
                    appStore.setAuthModalOpen(true);
                  }}
                  className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-2.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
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
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录</span>
                </button>
              </div>
            </div>
          )}

          {/* Section 2: Personal Assets, Keys & Billing */}
          <div className="p-1.5">
            <div className="px-2.5 pt-1 pb-1 text-[10.5px] font-semibold tracking-wide text-slate-500 dark:text-slate-400">
              密钥与个人资产
            </div>
            <Link href="/verify" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
              <KeyRound className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <span className="min-w-0 flex-1 font-medium">密码本与 Key 管理</span>
              {vault.length > 0 && (
                <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                  {vault.length}
                </span>
              )}
            </Link>

            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => goTo("/api?tab=keys")}
            >
              <Wallet className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="min-w-0 flex-1 font-medium">自营 API 密钥管理</span>
            </button>

            <button
              type="button"
              role="menuitem"
              className={itemCls}
              onClick={() => goTo("/api?tab=usage")}
            >
              <Receipt className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span className="min-w-0 flex-1 font-medium">消费明细与充值记录</span>
            </button>

            <Link href="/setup" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
              <Terminal className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span className="min-w-0 flex-1 font-medium">客户端 10 秒配端</span>
            </Link>

            <Link href="/verify?mode=disposable" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
              <FlaskConical className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span className="min-w-0 flex-1 font-medium">一次性验真沙盒</span>
            </Link>
          </div>

          {/* Section 3: Admin Workspaces (Admins Only) */}
          {signedIn && authUser?.isAdmin && (
            <div className="border-t border-slate-100 p-1.5 dark:border-slate-800">
              <div className="px-2.5 pt-1 pb-1 text-[10.5px] font-semibold tracking-wide text-indigo-600 dark:text-indigo-400">
                管理员工作台
              </div>
              <Link href="/admin?tab=procurement" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
                <ShoppingCart className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                <span className="min-w-0 flex-1 font-medium">企业进货采购台</span>
              </Link>
              <Link href="/admin" role="menuitem" className={itemCls} onClick={() => setOpen(false)}>
                <Database className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                <span className="min-w-0 flex-1 font-medium">数据治理后台</span>
              </Link>
            </div>
          )}

          {/* Section 4: Account Sync & Logout */}
          {signedIn && (
            <div className="border-t border-slate-100 p-1.5 dark:border-slate-800">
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
                  <Lock className="h-4 w-4 shrink-0 text-amber-500" />
                ) : (
                  <Cloud className="h-4 w-4 shrink-0 text-emerald-500" />
                )}
                <span className="min-w-0 flex-1 font-medium">
                  {state === "locked" ? "解锁云端加密同步" : "云端同步与账号设置"}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={loggingOut}
                onClick={() => void handleLogout()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium text-rose-600 transition-colors hover:bg-rose-50 focus-visible:bg-rose-50 focus-visible:outline-none disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/50 dark:focus-visible:bg-rose-950/50"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>{loggingOut ? "退出中…" : "退出登录"}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
