import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
  User,
  X,
} from "lucide-react";
import { formatRelativeTime } from "@relay/shared";
import { fetchAuthConfig, fetchGatewayPartnerInfo } from "../lib/api";
import {
  clearPendingPartnerAttribution,
  isSelfApiPath,
  normalizePartnerCode,
  PARTNER_UPDATED_EVENT,
  readPendingPartnerAttribution,
  savePendingPartnerAttribution,
  type PendingPartnerAttribution,
} from "../lib/partnerAttribution";
import { appStore, useAppStore } from "../lib/store";
import { TurnstileWidget } from "./TurnstileWidget";

const EMAIL_SIMPLE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function AuthModal() {
  const { authModalOpen, authGateReason, authModalDefaultTab, authUser, authUnlocked, syncStatus, syncError, vault } =
    useAppStore();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [unlockPwd, setUnlockPwd] = useState("");
  const [tsToken, setTsToken] = useState<string | null>(null);
  const [tsResetNonce, setTsResetNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [pendingPartner, setPendingPartner] = useState<PendingPartnerAttribution | null>(null);
  const [partnerConfirmed, setPartnerConfirmed] = useState(false);
  const [showInviteInput, setShowInviteInput] = useState(false);
  const [inviteDraft, setInviteDraft] = useState("");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteErr, setInviteErr] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  const authCfgQ = useQuery({
    queryKey: ["auth-config"],
    queryFn: fetchAuthConfig,
    enabled: authModalOpen && !authUser,
    staleTime: 300_000,
  });
  const turnstileSitekey = authCfgQ.data?.turnstileSitekey ?? null;

  useEffect(() => {
    if (typeof window === "undefined" || authUser) return;
    const sp = new URLSearchParams(window.location.search);
    const authParam = (sp.get("auth") || "").trim().toLowerCase();
    const emailParam = (sp.get("email") || "").trim().toLowerCase();
    if (emailParam && emailParam.includes("@")) {
      setUsername((prev) => prev || emailParam);
    }
    if (authParam === "register" || authParam === "login") {
      appStore.openAuthGate(
        authParam === "register" && emailParam
          ? "用相同邮箱完成注册，回 free.agentied.top 即可领取体验金"
          : "",
        authParam,
      );
    }
  }, [authUser]);

  useEffect(() => {
    const syncPartner = () => {
      const pending = readPendingPartnerAttribution();
      setPendingPartner(pending);
      // Explicit opt-in: only pre-checked when user clicked the banner CTA or manually verified a code
      setPartnerConfirmed(Boolean(pending?.userInitiated));
    };
    if (authModalOpen && !authUser) {
      setTab(authModalDefaultTab || "login");
      setErr(null);
      setOkMsg(null);
      setTsToken(null);
      setInviteErr(null);
      setInviteDraft("");
      setShowInviteInput(false);
      syncPartner();
    }
    if (typeof window === "undefined") return;
    window.addEventListener(PARTNER_UPDATED_EVENT, syncPartner);
    return () => window.removeEventListener(PARTNER_UPDATED_EVENT, syncPartner);
  }, [authModalOpen, authModalDefaultTab, authUser]);

  const handleVerifyInviteCode = async () => {
    setInviteErr(null);
    const code = normalizePartnerCode(inviteDraft);
    if (!code) {
      setInviteErr("请输入有效的邀请码或 /api 邀请链接");
      return;
    }
    setInviteBusy(true);
    try {
      const res = await fetchGatewayPartnerInfo(code);
      if (res.valid && res.partner) {
        const next: PendingPartnerAttribution = {
          code: res.partner.code,
          displayName: res.partner.displayName,
          attributionWindowDays: res.partner.attributionWindowDays,
          landingToken: res.partner.landingToken,
          entryMode: "manual_code",
          sourcePath: "/api",
          capturedAt: new Date().toISOString(),
          expiresAtMs: Date.now() + 30 * 60_000,
          userInitiated: true,
        };
        savePendingPartnerAttribution(next);
        setPendingPartner(next);
        setPartnerConfirmed(true);
        setShowInviteInput(false);
        setInviteDraft("");
      } else {
        setInviteErr("未找到有效的推广邀请码，或该活动已过期");
      }
    } catch {
      setInviteErr("核验暂时失败，请稍后重试");
    } finally {
      setInviteBusy(false);
    }
  };

  // Cloud unbinding & lifecycle controls (logged-in state)
  const [actionBusy, setActionBusy] = useState<"unbind" | "clear_blob" | "logout_clear" | "delete_acct" | null>(null);
  const [confirmClearBlob, setConfirmClearBlob] = useState(false);
  const [dangerOpen, setDangerOpen] = useState(false);
  const [deletePwd, setDeletePwd] = useState("");
  const [deleteClearLocal, setDeleteClearLocal] = useState(false);
  const [cloudMsg, setCloudMsg] = useState<string | null>(null);
  const [cloudErr, setCloudErr] = useState<string | null>(null);

  if (!authModalOpen) return null;

  const closeModal = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setErr(null);
    setOkMsg(null);
    setCloudErr(null);
    setCloudMsg(null);
    setConfirmClearBlob(false);
    setDangerOpen(false);
    setDeletePwd("");
    setDeleteClearLocal(false);
    appStore.clearPendingAuthAction();
    appStore.setAuthModalOpen(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setOkMsg(null);
    const u = username.trim().toLowerCase();
    if (tab === "register") {
      if (!EMAIL_SIMPLE_RE.test(u)) {
        setErr("请输入有效的邮箱地址");
        return;
      }
    } else if (u.length < 3) {
      setErr("请输入邮箱或账号");
      return;
    }
    if (password.length < 6) {
      setErr("密码至少 6 位");
      return;
    }
    if (tab === "register" && password !== password2) {
      setErr("两次输入的密码不一致");
      return;
    }
    if (turnstileSitekey && !tsToken) {
      setErr("请先完成人机验证");
      return;
    }
    const hadPendingAction = Boolean(appStore.getSnapshot().pendingAuthAction);
    const isRegister = tab === "register";
    setBusy(true);
    try {
      const partnerPayload =
        isRegister && pendingPartner && partnerConfirmed
          ? {
              code: pendingPartner.code,
              confirmed: true,
              sourcePath: pendingPartner.sourcePath,
              landingToken: pendingPartner.landingToken,
              entryMode: pendingPartner.entryMode,
            }
          : null;
      const signedInUser = isRegister
        ? await appStore.registerAccount(u, password, u.split("@")[0] || u, tsToken || undefined, partnerPayload)
        : await appStore.loginAccount(u, password, tsToken || undefined);
      // Clear pending partner attribution on BOTH register and login so logging out later
      // cannot resurrect a stale partner code for a different account.
      clearPendingPartnerAttribution();
      setPendingPartner(null);
      setOkMsg(isRegister ? "注册成功" : "登录成功");
      setPassword("");
      setPassword2("");
      setTsToken(null);
      void qc.invalidateQueries();
      const completedUsername = (signedInUser?.username || u).trim().toLowerCase();
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setOkMsg(null);
        appStore.setAuthModalOpen(false);
        if (!hadPendingAction && appStore.getSnapshot().authToken && typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("rp:login-completed", {
              detail: { username: completedUsername, isRegister },
            }),
          );
        }
      }, 650);
    } catch (e2: unknown) {
      setTsToken(null);
      setTsResetNonce((n) => n + 1);
      const raw = e2 instanceof Error ? e2.message : "";
      if (!raw || raw === "internal_error" || /D1_ERROR|HTTP 500/i.test(raw)) {
        setErr("云端同步服务暂时繁忙，请稍后重试（本机保存不受影响）");
      } else {
        setErr(raw);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await appStore.unlockVaultSession(unlockPwd);
      setUnlockPwd("");
      closeModal();
    } catch {
      setErr("密码不正确，无法解密云端密文（可重新输入或退出重登）");
    } finally {
      setBusy(false);
    }
  };

  const handleUnbindCloudKeepLocal = async () => {
    setCloudErr(null);
    setCloudMsg(null);
    setActionBusy("unbind");
    try {
      await appStore.unbindCloudKeepLocal();
      closeModal();
    } catch (e2: unknown) {
      setCloudErr(e2 instanceof Error ? e2.message : "断开云端同步失败");
    } finally {
      setActionBusy(null);
    }
  };

  const handleClearCloudBlob = async () => {
    setCloudErr(null);
    setCloudMsg(null);
    setActionBusy("clear_blob");
    try {
      await appStore.clearCloudVaultBlob();
      setConfirmClearBlob(false);
      setCloudMsg("已清空云端加密备份，登录账号与本机所有站点和 Key 均完整保留。");
    } catch (e2: unknown) {
      setCloudErr(e2 instanceof Error ? e2.message : "清空云端备份失败");
    } finally {
      setActionBusy(null);
    }
  };

  const handleLogoutClearLocal = async () => {
    setCloudErr(null);
    setCloudMsg(null);
    setActionBusy("logout_clear");
    try {
      await appStore.logoutAccount(true);
      closeModal();
    } catch (e2: unknown) {
      setCloudErr(e2 instanceof Error ? e2.message : "退出操作失败");
    } finally {
      setActionBusy(null);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setCloudErr(null);
    setCloudMsg(null);
    if (!deletePwd) {
      setCloudErr("请重新输入当前登录密码以验证身份");
      return;
    }
    setActionBusy("delete_acct");
    try {
      await appStore.deleteCloudAccount(deletePwd, deleteClearLocal);
      closeModal();
    } catch (e2: unknown) {
      setCloudErr(e2 instanceof Error ? e2.message : "注销失败，请检查当前密码是否正确");
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/60 p-4"
      onClick={closeModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="中转雷达账号"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Minimal Standard Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-[11px] font-bold text-white">
              RP
            </span>
            <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              {authUser ? "账号设置" : tab === "register" ? "注册" : "登录"}
            </h3>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={closeModal}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {/* Case 1: Logged in & Unlocked */}
          {authUser && authUnlocked && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-200/85 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600/10 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400">
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                      {authUser.username}
                    </div>
                    <div className="text-[11px] text-slate-500 tnum">
                      {vault.length} 站 · {syncStatus === "syncing" ? "同步中…" : `更新于 ${formatRelativeTime(authUser.updatedAt)}`}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={syncStatus === "syncing" || actionBusy !== null}
                  onClick={() => {
                    setCloudMsg(null);
                    setCloudErr(null);
                    void appStore.syncCloudVaultNow();
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <RefreshCw className={`h-3 w-3 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />
                  同步
                </button>
              </div>

              {syncError && <p className="text-xs text-rose-600">{syncError}</p>}
              {cloudMsg && <p className="text-xs text-emerald-700 dark:text-emerald-400">{cloudMsg}</p>}
              {cloudErr && <p className="text-xs text-rose-600">{cloudErr}</p>}

              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleUnbindCloudKeepLocal()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {actionBusy === "unbind" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
                退出登录
              </button>

              {/* Secondary destructive controls collapsed by default */}
              <details className="rounded-xl border border-slate-200/80 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-950/40">
                <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-[11.5px] font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400">
                  <span>更多账号选项</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </summary>
                <div className="space-y-2 border-t border-slate-200/70 p-2.5 text-xs dark:border-slate-800">
                  {!confirmClearBlob ? (
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => {
                        setCloudErr(null);
                        setCloudMsg(null);
                        setConfirmClearBlob(true);
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11.5px] text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      清空云端备份（保留本机数据）
                    </button>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 dark:border-amber-800 dark:bg-amber-950/40">
                      <span className="text-[11px] font-medium text-amber-900 dark:text-amber-200">确认清空云端密文？</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleClearCloudBlob()}
                          className="rounded-md bg-amber-600 px-2 py-1 text-[11px] font-semibold text-white"
                        >
                          确认
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearBlob(false)}
                          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void handleLogoutClearLocal()}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11.5px] text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:bg-slate-900 dark:text-rose-400"
                  >
                    退出并清空本机记录（公用电脑）
                  </button>

                  <div>
                    <button
                      type="button"
                      aria-expanded={dangerOpen}
                      onClick={() => {
                        setDangerOpen((o) => !o);
                        setCloudErr(null);
                      }}
                      className="flex w-full items-center justify-between rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-left text-[11.5px] font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:bg-slate-900 dark:text-rose-400"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Trash2 className="h-3 w-3" />
                        注销账号
                      </span>
                      {dangerOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    </button>

                    {dangerOpen && (
                      <form onSubmit={handleDeleteAccount} className="mt-2 space-y-2 rounded-lg border border-rose-200 bg-rose-50/40 p-2.5 dark:border-rose-900/60 dark:bg-rose-950/25">
                        <input
                          type="password"
                          required
                          value={deletePwd}
                          onChange={(e) => setDeletePwd(e.target.value)}
                          placeholder="输入当前密码确认注销"
                          className="w-full rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[16px] sm:text-xs focus:border-rose-500 focus:outline-none dark:border-rose-800 dark:bg-slate-900"
                        />
                        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={deleteClearLocal}
                            onChange={(e) => setDeleteClearLocal(e.target.checked)}
                            className="accent-rose-600"
                          />
                          同时清空本机记录
                        </label>
                        <button
                          type="submit"
                          disabled={actionBusy !== null || !deletePwd}
                          className="w-full rounded-lg bg-rose-600 py-1.5 text-[11.5px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {actionBusy === "delete_acct" ? "处理中…" : "确认永久注销"}
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              </details>
            </div>
          )}

          {/* Case 2: Valid session token in new tab, needs password once to derive local AES key */}
          {authUser && !authUnlocked && (
            <form onSubmit={handleUnlock} className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                输入密码解锁 <span className="font-mono font-medium text-slate-900 dark:text-white">{authUser.username}</span>
              </p>
              <input
                type="password"
                required
                minLength={6}
                autoFocus
                value={unlockPwd}
                onChange={(e) => setUnlockPwd(e.target.value)}
                placeholder="登录密码"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[16px] sm:text-sm focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
              {err && <p className="text-xs text-rose-600">{err}</p>}
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2 text-[13px] font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  解锁
                </button>
                <button
                  type="button"
                  onClick={() => void handleUnbindCloudKeepLocal()}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                >
                  退出
                </button>
              </div>
            </form>
          )}

          {/* Case 3: Standard Clean Login / Register */}
          {!authUser && (
            <>
              {authGateReason && (
                <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
                  {authGateReason}
                </p>
              )}

              <div className="mb-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-semibold dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() => {
                    setTab("login");
                    setErr(null);
                    setTsToken(null);
                  }}
                  className={`rounded-lg py-1.5 transition-colors ${
                    tab === "login"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                      : "text-slate-500 hover:text-slate-700 dark:text-slate-400"
                  }`}
                >
                  登录
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab("register");
                    setErr(null);
                    setTsToken(null);
                  }}
                  className={`rounded-lg py-1.5 transition-colors ${
                    tab === "register"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                      : "text-slate-500 hover:text-slate-700 dark:text-slate-400"
                  }`}
                >
                  注册
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {tab === "register" ? "邮箱" : "邮箱或账号"}
                  </label>
                  <input
                    type={tab === "register" ? "email" : "text"}
                    required
                    autoFocus
                    autoComplete={tab === "register" ? "email" : "username"}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={tab === "register" ? "name@example.com" : "输入邮箱或账号"}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[16px] sm:text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">密码</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete={tab === "register" ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 位"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[16px] sm:text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                {tab === "register" && (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">确认密码</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={password2}
                      onChange={(e) => setPassword2(e.target.value)}
                      placeholder="再次输入密码"
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[16px] sm:text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                )}

                {tab === "register" && pendingPartner && (
                  <div className="space-y-1.5 rounded-xl border border-blue-200/80 bg-blue-50/70 p-2.5 text-xs text-slate-700 dark:border-blue-800/70 dark:bg-blue-950/35 dark:text-slate-200">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={partnerConfirmed}
                        onChange={(e) => setPartnerConfirmed(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-blue-600"
                      />
                      <span className="leading-relaxed">
                        明确确认关联自营推广方 <strong>{pendingPartner.displayName}</strong>（码：
                        <code className="font-mono">{pendingPartner.code}</code>
                        ，仅对后续 {pendingPartner.attributionWindowDays} 天内自营付费净消耗生效，不影响单价）
                      </span>
                    </label>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          clearPendingPartnerAttribution();
                          setPendingPartner(null);
                          setPartnerConfirmed(false);
                        }}
                        className="text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        清除邀请码（无推荐注册）
                      </button>
                    </div>
                  </div>
                )}

                {tab === "register" && !pendingPartner && typeof window !== "undefined" && isSelfApiPath(window.location.pathname) && (
                  <div className="text-xs">
                    {!showInviteInput ? (
                      <button
                        type="button"
                        onClick={() => setShowInviteInput(true)}
                        className="text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        有推荐邀请码或邀请链接？（可选）
                      </button>
                    ) : (
                      <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-700 dark:bg-slate-900/60">
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={inviteDraft}
                            onChange={(e) => setInviteDraft(e.target.value)}
                            placeholder="输入邀请码（如 x20k）或粘贴邀请链接"
                            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                          />
                          <button
                            type="button"
                            disabled={inviteBusy || !inviteDraft.trim()}
                            onClick={() => void handleVerifyInviteCode()}
                            className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
                          >
                            {inviteBusy ? "核验中…" : "核验"}
                          </button>
                        </div>
                        {inviteErr && <p className="text-[11px] text-rose-600">{inviteErr}</p>}
                      </div>
                    )}
                  </div>
                )}

                {turnstileSitekey && (
                  <TurnstileWidget
                    sitekey={turnstileSitekey}
                    action={tab === "register" ? "signup" : "login"}
                    resetNonce={tsResetNonce}
                    onToken={setTsToken}
                  />
                )}

                {err && <p className="text-xs text-rose-600">{err}</p>}
                {okMsg && <p className="text-xs text-emerald-600">{okMsg}</p>}

                <button
                  type="submit"
                  disabled={busy || (Boolean(turnstileSitekey) && !tsToken)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {busy ? "处理中…" : tab === "register" ? "注册" : "登录"}
                </button>

                <p className="text-center text-[11px] text-slate-400">
                  端到端加密同步，密码请妥善保管
                </p>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
