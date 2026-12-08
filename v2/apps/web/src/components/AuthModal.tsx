import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import { formatRelativeTime } from "@relay/shared";
import { appStore, useAppStore } from "../lib/store";

export function AuthModal() {
  const { authModalOpen, authUser, authUnlocked, syncStatus, syncError, vault } = useAppStore();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [unlockPwd, setUnlockPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  if (!authModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setOkMsg(null);
    const u = username.trim().toLowerCase();
    if (u.length < 3) {
      setErr("账号或邮箱至少 3 个字符");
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
    setBusy(true);
    try {
      if (tab === "register") {
        await appStore.registerAccount(u, password, displayName.trim() || u);
        setOkMsg("注册成功！本机站点、账号与 Key 已端到端加密同步至云端。");
      } else {
        await appStore.loginAccount(u, password);
        setOkMsg("登录成功！云端加密档案已解密并与本机记录自动合并。");
      }
      setPassword("");
      setPassword2("");
      setTimeout(() => {
        setOkMsg(null);
        appStore.setAuthModalOpen(false);
      }, 900);
    } catch (e2: unknown) {
      setErr(e2 instanceof Error ? e2.message : "操作失败，请检查账号密码");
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
      appStore.setAuthModalOpen(false);
    } catch {
      setErr("密码不正确，无法解密云端密文（可重新输入或退出重登）");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4"
      onClick={() => appStore.setAuthModalOpen(false)}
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
            onClick={() => appStore.setAuthModalOpen(false)}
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
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5" /> 已加密同步
                </span>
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
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="text-[10.5px] text-slate-500">最近同步</div>
                  <div className="mt-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                    {formatRelativeTime(authUser.updatedAt)}
                  </div>
                </div>
              </div>

              {syncError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  同步提醒：{syncError}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={syncStatus === "syncing"}
                  onClick={() => appStore.syncCloudVaultNow()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {syncStatus === "syncing" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {syncStatus === "syncing" ? "正在加密上传…" : "立即同步云端加密档案"}
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => appStore.logoutAccount(false)}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <LogOut className="h-3.5 w-3.5" /> 退出（保留本地）
                  </button>
                  <button
                    type="button"
                    onClick={() => appStore.logoutAccount(true)}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
                  >
                    <CloudOff className="h-3.5 w-3.5" /> 退出并清空本机
                  </button>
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
                  onClick={() => appStore.logoutAccount(false)}
                  className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                >
                  退出
                </button>
              </div>
            </form>
          )}

          {/* Case 3: Logged out -> Login / Register */}
          {!authUser && (
            <>
              <div className="mb-4 grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-bold dark:border-slate-800 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => {
                    setTab("login");
                    setErr(null);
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
                  }}
                  className={`rounded-lg py-1.5 transition-colors ${
                    tab === "register"
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-500"
                  }`}
                >
                  注册云端同步
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    账号名或邮箱
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="例如：me@example.com 或你的常用 ID"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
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

                {err && <p className="text-xs font-semibold text-rose-600">{err}</p>}
                {okMsg && <p className="text-xs font-semibold text-emerald-600">{okMsg}</p>}

                <button
                  type="submit"
                  disabled={busy}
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
