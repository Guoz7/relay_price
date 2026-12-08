import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Eraser,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlink,
  User,
  X,
} from "lucide-react";
import { formatRelativeTime } from "@relay/shared";
import { fetchAuthConfig } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { TurnstileWidget } from "./TurnstileWidget";

const EMAIL_SIMPLE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function AuthModal() {
  const { authModalOpen, authGateReason, authModalDefaultTab, authUser, authUnlocked, syncStatus, syncError, vault } =
    useAppStore();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [unlockPwd, setUnlockPwd] = useState("");
  const [tsToken, setTsToken] = useState<string | null>(null);
  const [tsResetNonce, setTsResetNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const authCfgQ = useQuery({
    queryKey: ["auth-config"],
    queryFn: fetchAuthConfig,
    enabled: authModalOpen && !authUser,
    staleTime: 300_000,
  });
  const turnstileSitekey = authCfgQ.data?.turnstileSitekey ?? null;
  const dailyIpLimit = authCfgQ.data?.registerDailyIpLimit ?? 2;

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
        authParam === "register"
          ? "用与 free.agentied.top 相同的常用邮箱完成注册，回公益站即可领取 ¥5.00 海外模型体验金"
          : "登录账号即可同步云端记录与站点目录",
        authParam,
      );
    }
  }, [authUser]);

  useEffect(() => {
    if (authModalOpen && !authUser) {
      setTab(authModalDefaultTab || "login");
      setErr(null);
      setOkMsg(null);
      setTsToken(null);
    }
  }, [authModalOpen, authModalDefaultTab, authUser]);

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
    setErr(null);
    setOkMsg(null);
    setCloudErr(null);
    setCloudMsg(null);
    setConfirmClearBlob(false);
    setDangerOpen(false);
    setDeletePwd("");
    setDeleteClearLocal(false);
    appStore.setAuthModalOpen(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setOkMsg(null);
    const u = username.trim().toLowerCase();
    if (tab === "register") {
      if (!EMAIL_SIMPLE_RE.test(u)) {
        setErr("请填写有效的常用邮箱地址（不支持一次性临时邮箱或纯字母昵称）");
        return;
      }
    } else if (u.length < 3) {
      setErr("请输入已注册的邮箱或账号");
      return;
    }
    if (password.length < 6) {
      setErr("登录密码至少 6 位（用于本机端到端加密你的账号与 Key）");
      return;
    }
    if (tab === "register" && password !== password2) {
      setErr("两次输入的密码不一致");
      return;
    }
    if (turnstileSitekey && !tsToken) {
      setErr("请先完成下方 Cloudflare 人机安全验证后再提交");
      return;
    }
    setBusy(true);
    try {
      if (tab === "register") {
        await appStore.registerAccount(u, password, displayName.trim() || u.split("@")[0] || u, tsToken || undefined);
        setOkMsg("注册成功！已解锁全库比价、真实直达链接与云端端到端加密同步。");
      } else {
        await appStore.loginAccount(u, password, tsToken || undefined);
        setOkMsg("登录成功！已解锁全部功能并同步云端档案。");
      }
      setPassword("");
      setPassword2("");
      setTsToken(null);
      void qc.invalidateQueries();
      setTimeout(() => {
        setOkMsg(null);
        appStore.setAuthModalOpen(false);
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
      className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4"
      onClick={closeModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="RelayPrice 账号与云端加密同步"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-xs font-black text-white">
              RP
            </span>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                {authUser ? "我的 RelayPrice 云端档案" : "登录 · 云端加密管理我的站点与 Key"}
              </h3>
              <p className="text-[11px] text-slate-500">浏览器本机 AES-256-GCM 端到端加密 · 服务器仅存密文</p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeModal}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {/* Case 1: Logged in & Unlocked */}
          {authUser && authUnlocked && (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900 dark:bg-emerald-950/40">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-extrabold text-slate-900 dark:text-white">
                      {authUser.displayName}
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-500">{authUser.username}</div>
                  </div>
                </div>
                {authUser.siteCount === 0 && vault.length > 0 && syncStatus !== "syncing" ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                    <Eraser className="h-3.5 w-3.5" /> 云端备份已清空
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                    <CheckCircle2 className="h-3.5 w-3.5" /> 已加密同步
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="text-[10.5px] text-slate-500">管理站点</div>
                  <div className="mt-0.5 text-base font-extrabold text-slate-900 dark:text-white tnum">
                    {vault.length}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="text-[10.5px] text-slate-500">云端版本</div>
                  <div className="mt-0.5 text-base font-extrabold text-blue-600 tnum">v{authUser.vaultVersion}</div>
                  <div className="text-[10px] text-slate-400 tnum">云端 {authUser.siteCount} 站</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="text-[10.5px] text-slate-500">最近同步</div>
                  <div className="mt-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                    {formatRelativeTime(authUser.updatedAt)}
                  </div>
                </div>
              </div>

              {syncError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  同步提醒：{syncError}
                </div>
              )}

              <button
                type="button"
                disabled={syncStatus === "syncing" || actionBusy !== null}
                onClick={() => {
                  setCloudMsg(null);
                  setCloudErr(null);
                  void appStore.syncCloudVaultNow();
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {syncStatus === "syncing" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {syncStatus === "syncing" ? "正在加密上传…" : "立即同步云端加密档案"}
              </button>

              {cloudMsg && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                  {cloudMsg}
                </div>
              )}
              {cloudErr && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  {cloudErr}
                </div>
              )}

              {/* Layered Cloud Sync & Unbinding Management */}
              <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex items-center justify-between text-[11.5px] font-bold text-slate-700 dark:text-slate-200">
                  <span>云端同步与解绑管理</span>
                  <span className="text-[10.5px] font-normal text-slate-400">本地与云端彻底解耦可控</span>
                </div>

                {/* 1. Disconnect cloud sync, keep local */}
                <button
                  type="button"
                  disabled={actionBusy !== null}
                  onClick={() => void handleUnbindCloudKeepLocal()}
                  className="flex w-full items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left transition-colors hover:border-blue-300 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
                >
                  <span className="mt-0.5 shrink-0 text-slate-600 dark:text-slate-300">
                    {actionBusy === "unbind" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unlink className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      断开云端同步（保留本机数据）
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      解绑后本机记录不受影响，不再自动上传云端
                    </div>
                  </div>
                </button>

                {/* 2. Clear cloud encrypted blob (amber 2-step confirmation) */}
                {!confirmClearBlob ? (
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => {
                      setCloudErr(null);
                      setCloudMsg(null);
                      setConfirmClearBlob(true);
                    }}
                    className="flex w-full items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-left transition-colors hover:bg-amber-100/70 disabled:opacity-60 dark:border-amber-900/70 dark:bg-amber-950/30 dark:hover:bg-amber-950/50"
                  >
                    <Eraser className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-amber-900 dark:text-amber-200">清空云端加密备份</div>
                      <div className="mt-0.5 text-[11px] text-amber-800/80 dark:text-amber-300/80">
                        清除云端加密密文（解绑云端备份），但保留账号和本机数据
                      </div>
                    </div>
                  </button>
                ) : (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-800 dark:bg-amber-950/50">
                    <div className="font-bold text-amber-950 dark:text-amber-200">
                      确认清空云端加密备份？
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-200/85">
                      服务器仅移除你的密文备份并把云端站点数归零；你的云端账号以及本机浏览器中的所有站点、账号与 Key 均不受影响。
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => void handleClearCloudBlob()}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-60"
                      >
                        {actionBusy === "clear_blob" && <Loader2 className="h-3 w-3 animate-spin" />}
                        确认清空云端备份
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => setConfirmClearBlob(false)}
                        className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100/60 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {/* 3. Logout & clear local records (shared PC) */}
                <button
                  type="button"
                  disabled={actionBusy !== null}
                  onClick={() => void handleLogoutClearLocal()}
                  className="flex w-full items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/60 px-3 py-2.5 text-left transition-colors hover:bg-rose-100/70 disabled:opacity-60 dark:border-rose-900/70 dark:bg-rose-950/30 dark:hover:bg-rose-950/50"
                >
                  <span className="mt-0.5 shrink-0 text-rose-700 dark:text-rose-300">
                    {actionBusy === "logout_clear" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CloudOff className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-rose-700 dark:text-rose-300">退出并清空本机记录</div>
                    <div className="mt-0.5 text-[11px] text-rose-600/80 dark:text-rose-300/80">
                      公用电脑适用：断开云端登录并清除本机浏览器中的全部记录
                    </div>
                  </div>
                </button>

                {/* 4. Permanent cloud account deletion (expandable red danger box) */}
                <div className="rounded-xl border border-rose-300 bg-rose-50/50 dark:border-rose-900/80 dark:bg-rose-950/25">
                  <button
                    type="button"
                    aria-expanded={dangerOpen}
                    onClick={() => {
                      setDangerOpen((o) => !o);
                      setCloudErr(null);
                    }}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-bold text-rose-700 hover:bg-rose-100/50 dark:text-rose-300 dark:hover:bg-rose-950/40"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      永久注销云端账号
                    </span>
                    {dangerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>

                  {dangerOpen && (
                    <form
                      onSubmit={handleDeleteAccount}
                      className="space-y-2.5 border-t border-rose-200/90 px-3 pb-3 pt-2.5 text-xs dark:border-rose-900/70"
                    >
                      <p className="text-[11px] leading-relaxed text-rose-800 dark:text-rose-200">
                        不可恢复：将永久删除云端账号、全部加密密文与所有设备会话。请重新输入当前登录密码完成身份核验。
                      </p>
                      <div>
                        <label className="block text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                          当前登录密码
                        </label>
                        <input
                          type="password"
                          required
                          value={deletePwd}
                          onChange={(e) => setDeletePwd(e.target.value)}
                          placeholder="输入当前登录密码以确认注销"
                          className="mt-1 w-full rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs focus:border-rose-500 focus:outline-none dark:border-rose-800 dark:bg-slate-900"
                        />
                      </div>
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] font-semibold text-rose-900 dark:text-rose-200">
                        <input
                          type="checkbox"
                          checked={deleteClearLocal}
                          onChange={(e) => setDeleteClearLocal(e.target.checked)}
                          className="accent-rose-600"
                        />
                        同时清空本机记录（不勾选则保留本地站点与 Key）
                      </label>
                      <button
                        type="submit"
                        disabled={actionBusy !== null || !deletePwd}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-rose-600 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                      >
                        {actionBusy === "delete_acct" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        {actionBusy === "delete_acct" ? "正在验证并注销…" : "确认永久注销云端账号"}
                      </button>
                    </form>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Case 2: Valid session token in new tab, needs password once to derive local AES key */}
          {authUser && !authUnlocked && (
            <form onSubmit={handleUnlock} className="space-y-3.5">
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-bold">
                  <Lock className="h-3.5 w-3.5" /> 已识别账号 {authUser.username}（新标签页需解锁密文）
                </div>
                <p className="mt-1 text-[11px] leading-relaxed">
                  出于零知识安全保护，解密密钥不会跨窗口持久化。输入一次登录密码即可立即解锁并同步云端站点、账号与 Key。
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">登录密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  autoFocus
                  value={unlockPwd}
                  onChange={(e) => setUnlockPwd(e.target.value)}
                  placeholder="输入密码解锁本机 AES-256 密钥"
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {err && <p className="text-xs font-semibold text-rose-600">{err}</p>}
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                  解锁并同步云端
                </button>
                <button
                  type="button"
                  onClick={() => void handleUnbindCloudKeepLocal()}
                  title="断开云端同步（保留本机数据）"
                  className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                >
                  断开同步
                </button>
              </div>
            </form>
          )}

          {/* Case 3: Logged out -> Login / Register */}
          {!authUser && (
            <>
              {authGateReason && (
                <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-blue-200/80 bg-blue-50/80 px-3 py-2.5 text-[11.5px] font-medium text-blue-900 dark:border-blue-900/70 dark:bg-blue-950/50 dark:text-blue-200">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span>{authGateReason}</span>
                </div>
              )}

              <div className="mb-4 grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-bold dark:border-slate-800 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => {
                    setTab("login");
                    setErr(null);
                    setTsToken(null);
                  }}
                  className={`rounded-lg py-1.5 transition-colors ${
                    tab === "login"
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500"
                  }`}
                >
                  登录已有账号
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
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500"
                  }`}
                >
                  免费邮箱注册
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {tab === "register" ? "常用真实邮箱（拦截一次性临时邮箱）" : "邮箱或已注册账号"}
                  </label>
                  <input
                    type={tab === "register" ? "email" : "text"}
                    required
                    autoFocus
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={
                      tab === "register"
                        ? "例如：name@gmail.com / qq.com / 163.com"
                        : "输入注册邮箱或历史账号名"
                    }
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                  {tab === "register" && (
                    <p className="mt-1 text-[10.5px] text-slate-400">
                      防同行刷号规则：拦截临时邮箱与别名套娃，同 IP 每日限注册 {dailyIpLimit} 个账号。
                    </p>
                  )}
                </div>

                {tab === "register" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      显示昵称（选填）
                    </label>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="例如：老张的 API 舱"
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    登录密码（同时作为本机加密主密码）
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 位，请务必牢记"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                {tab === "register" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">确认密码</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password2}
                      onChange={(e) => setPassword2(e.target.value)}
                      placeholder="再次输入登录密码"
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                )}

                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-2.5 text-[11px] leading-relaxed text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <div className="flex items-center gap-1.5 font-bold">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    零知识端到端加密保护
                  </div>
                  <p className="mt-0.5">
                    你保存的中转站点、登录账号与 API Key 均在浏览器本机使用 AES-256-GCM 加密后才同步云端，服务器仅存密文、绝不可见明文。
                    {vault.length > 0 && ` 当前本机已有 ${vault.length} 家站点记录，登录后会自动合并加密上传。`}
                  </p>
                </div>

                {tab === "register" && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] leading-relaxed text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-200">
                    <div className="flex items-start gap-1.5 font-bold">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        重要提醒：本站采用零知识端到端加密，服务器不存你的明文密码。请务必牢记登录密码（建议在控制台顺手点「导出」备份 JSON），忘记后云端密文无法通过邮箱找回。
                      </span>
                    </div>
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

                {err && <p className="text-xs font-semibold text-rose-600">{err}</p>}
                {okMsg && <p className="text-xs font-semibold text-emerald-600">{okMsg}</p>}

                <button
                  type="submit"
                  disabled={busy || (Boolean(turnstileSitekey) && !tsToken)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Cloud className="h-4 w-4" />}
                  {busy
                    ? "正在派生密钥并同步…"
                    : tab === "register"
                      ? "注册并开启云端加密同步"
                      : "登录并拉取我的站点与 Key"}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
