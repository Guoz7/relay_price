import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Gift,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { standardizeGatewayGroup } from "@relay/shared";
import {
  createSelfApiToken,
  deleteSelfApiToken,
  fetchSelfApiAccount,
  fetchSelfApiTokens,
  loginSelfApi,
  logoutSelfApi,
  normalizeSelfApiKey,
  redeemSelfApiCode,
  SelfApiError,
  updateSelfApiTokenStatus,
  type SelfApiAccountResponse,
  type SelfApiLiveStatusResponse,
  type SelfApiToken,
  type SelfApiTokensResponse,
} from "../lib/selfApiClient";

const DEFAULT_SHOP_URL = "https://wzyp.cn/shop/2OOR7TDQ";
const DEFAULT_REGISTER_URL = "https://agentied.top/register";
const DEFAULT_WALLET_URL = "https://agentied.top/wallet";
const DEFAULT_QQ_GROUP = "1094119774";

export interface SelfApiConsoleHandle {
  focusPanel: () => void;
}

interface SelfApiConsolePanelProps {
  liveStatus?: SelfApiLiveStatusResponse;
  onConfigureKey: (apiKey: string, group?: string) => void;
}

type NoticeState = {
  tone: "ok" | "error";
  text: string;
} | null;

async function copyTextHonestly(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return Boolean(copied);
    } catch {
      return false;
    }
  }
  return false;
}

function formatCny(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.01) return value.toFixed(4).replace(/0+$/, "");
  return value.toFixed(2);
}

function formatEpochShort(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${m}-${day}`;
}

function displayGroupLabel(name: string, desc?: string | null): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "跟随账号";
  const std = standardizeGatewayGroup(trimmed, desc);
  return std.label || trimmed;
}

function isAuthExpiredError(err: unknown): boolean {
  return (
    err instanceof SelfApiError &&
    (err.status === 401 ||
      err.code === "session_expired" ||
      err.code === "unauthorized" ||
      err.code === "unauthenticated")
  );
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

function TokenStatusBadge({ status }: { status: number }) {
  if (status === 1) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
        启用
      </span>
    );
  }
  if (status === 2) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
        停用
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-medium text-rose-600 dark:text-rose-400">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      已失效
    </span>
  );
}

export const SelfApiConsolePanel = forwardRef<SelfApiConsoleHandle, SelfApiConsolePanelProps>(
  function SelfApiConsolePanel({ liveStatus, onConfigureKey }, ref) {
    const queryClient = useQueryClient();
    const rootRef = useRef<HTMLElement>(null);
    const usernameInputRef = useRef<HTMLInputElement>(null);
    const keyNameInputRef = useRef<HTMLInputElement>(null);

    const [expanded, setExpanded] = useState(true);

    // Login form state
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [loginBusy, setLoginBusy] = useState(false);
    const [loginError, setLoginError] = useState("");
    const [logoutBusy, setLogoutBusy] = useState(false);

    // Redeem form state
    const [redeemKey, setRedeemKey] = useState("");
    const [redeemBusy, setRedeemBusy] = useState(false);
    const [redeemNotice, setRedeemNotice] = useState<NoticeState>(null);

    // Create token form state
    const [tokenName, setTokenName] = useState("default");
    const [tokenGroup, setTokenGroup] = useState("default");
    const [unlimitedQuota, setUnlimitedQuota] = useState(true);
    const [limitCnyInput, setLimitCnyInput] = useState("10");
    const [createBusy, setCreateBusy] = useState(false);
    const [createError, setCreateError] = useState("");
    const [newlyCreated, setNewlyCreated] = useState<SelfApiToken | null>(null);

    // Token list interaction state
    const [revealedIds, setRevealedIds] = useState<Record<number, boolean>>({});
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
    const [busyTokenIds, setBusyTokenIds] = useState<Record<number, "toggle" | "delete">>({});
    const [listNotice, setListNotice] = useState<NoticeState>(null);

    // Copy feedback state (id -> ok | fail)
    const [copyFeedback, setCopyFeedback] = useState<{ id: string; ok: boolean } | null>(null);

    useEffect(() => {
      if (!copyFeedback) return;
      const timer = window.setTimeout(() => setCopyFeedback(null), 1800);
      return () => window.clearTimeout(timer);
    }, [copyFeedback]);

    const accountQuery = useQuery({
      queryKey: ["self-api-account"],
      queryFn: fetchSelfApiAccount,
      staleTime: 30_000,
      retry: false,
    });

    const authenticated = Boolean(accountQuery.data?.authenticated && accountQuery.data?.user);
    const user = authenticated ? accountQuery.data?.user ?? null : null;

    const tokensQuery = useQuery({
      queryKey: ["self-api-tokens"],
      queryFn: fetchSelfApiTokens,
      enabled: authenticated,
      staleTime: 20_000,
      retry: (count, err) => !isAuthExpiredError(err) && count < 1,
    });

    const safeHttpUrl = (raw: string | undefined, fallback: string) =>
      raw && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : fallback;
    const shopUrl = safeHttpUrl(liveStatus?.shopUrl, DEFAULT_SHOP_URL);
    const registerUrl = safeHttpUrl(liveStatus?.registerUrl, DEFAULT_REGISTER_URL);
    const walletUrl = safeHttpUrl(liveStatus?.walletUrl, DEFAULT_WALLET_URL);
    const qqGroup = liveStatus?.qqGroup || DEFAULT_QQ_GROUP;

    const groupOptions = useMemo(() => {
      const merged = new Map<string, { name: string; ratio: number; desc: string }>();
      for (const g of accountQuery.data?.groups ?? []) {
        const name = (g.name || "").trim();
        if (!name) continue;
        merged.set(name, { name, ratio: g.ratio, desc: g.desc || "" });
      }
      for (const g of liveStatus?.publicGroups ?? []) {
        const name = (g.name || "").trim();
        if (!name || merged.has(name)) continue;
        merged.set(name, { name, ratio: g.ratio, desc: g.description || "" });
      }
      return Array.from(merged.values());
    }, [accountQuery.data?.groups, liveStatus?.publicGroups]);

    useEffect(() => {
      if (!authenticated) return;
      if (tokenGroup && tokenGroup !== "" && groupOptions.length > 0 && !groupOptions.some((g) => g.name === tokenGroup)) {
        const defaultOpt = groupOptions.find((g) => g.name === "default");
        setTokenGroup(defaultOpt ? "default" : "");
      }
    }, [authenticated, groupOptions, tokenGroup]);

    useImperativeHandle(
      ref,
      () => ({
        focusPanel() {
          setExpanded(true);
          requestAnimationFrame(() => {
            rootRef.current?.scrollIntoView({
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
              block: "start",
            });
            window.setTimeout(() => {
              if (authenticated) {
                keyNameInputRef.current?.focus({ preventScroll: true });
              } else {
                usernameInputRef.current?.focus({ preventScroll: true });
              }
            }, 180);
          });
        },
      }),
      [authenticated],
    );

    async function handleCopy(id: string, value: string) {
      const ok = await copyTextHonestly(value);
      setCopyFeedback({ id, ok });
    }

    function handleExpiredSession() {
      setNewlyCreated(null);
      setRevealedIds({});
      setRedeemKey("");
      setConfirmDeleteId(null);
      setLoginError("登录状态已失效，请重新登录");
      queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account"], {
        ok: true,
        authenticated: false,
        user: null,
        groups: [],
        sessionExpired: true,
      });
      queryClient.removeQueries({ queryKey: ["self-api-tokens"] });
    }

    useEffect(() => {
      if (authenticated && isAuthExpiredError(tokensQuery.error)) {
        handleExpiredSession();
      }
    }, [authenticated, tokensQuery.error]);

    async function handleLogin(e: FormEvent) {
      e.preventDefault();
      const trimmedUser = username.trim();
      if (!trimmedUser || !password) {
        setLoginError("请输入用户名和密码");
        return;
      }
      setLoginBusy(true);
      setLoginError("");
      setRedeemNotice(null);
      setListNotice(null);
      try {
        const res = await loginSelfApi(trimmedUser, password);
        setPassword("");
        queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account"], (prev) => ({
          ok: true,
          authenticated: true,
          user: res.user,
          groups: prev?.groups ?? [],
        }));
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["self-api-account"] }),
          queryClient.invalidateQueries({ queryKey: ["self-api-tokens"] }),
        ]);
      } catch (err) {
        setLoginError(errorMessage(err, "登录失败，请检查账号密码"));
      } finally {
        setLoginBusy(false);
      }
    }

    async function handleLogout() {
      setLogoutBusy(true);
      setListNotice(null);
      try {
        await logoutSelfApi();
        setNewlyCreated(null);
        setRevealedIds({});
        setRedeemKey("");
        setConfirmDeleteId(null);
        setRedeemNotice(null);
        setCreateError("");
        setLoginError("");
        queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account"], {
          ok: true,
          authenticated: false,
          user: null,
          groups: [],
        });
        queryClient.removeQueries({ queryKey: ["self-api-tokens"] });
      } catch (err) {
        setListNotice({ tone: "error", text: errorMessage(err, "退出失败，请稍后重试") });
      } finally {
        setLogoutBusy(false);
      }
    }

    async function handleRefresh() {
      setListNotice(null);
      const [accRes, tokRes] = await Promise.all([
        accountQuery.refetch(),
        authenticated ? tokensQuery.refetch() : Promise.resolve(null),
      ]);
      if (accRes.isError || tokRes?.isError) {
        setListNotice({ tone: "error", text: "刷新失败，请稍后重试" });
      } else {
        setListNotice({ tone: "ok", text: "余额与 Key 列表已同步" });
      }
    }

    async function handleRedeem(e: FormEvent) {
      e.preventDefault();
      const trimmed = redeemKey.trim();
      if (!trimmed) {
        setRedeemNotice({ tone: "error", text: "请先粘贴兑换码" });
        return;
      }
      setRedeemBusy(true);
      setRedeemNotice(null);
      try {
        const res = await redeemSelfApiCode(trimmed);
        setRedeemKey("");
        if (res.user) {
          queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account"], (prev) => ({
            ok: true,
            authenticated: true,
            user: res.user,
            groups: prev?.groups ?? [],
          }));
          setRedeemNotice({
            tone: "ok",
            text: `兑换成功，已到账 ¥${formatCny(res.creditedCny)}，当前可用余额 ¥${formatCny(res.user.quotaCny)}`,
          });
        } else {
          setRedeemNotice({
            tone: "ok",
            text: `兑换成功，已到账 ¥${formatCny(res.creditedCny)}，余额正在同步…`,
          });
        }
        void queryClient.invalidateQueries({ queryKey: ["self-api-account"] });
      } catch (err) {
        if (isAuthExpiredError(err)) {
          handleExpiredSession();
          return;
        }
        setRedeemNotice({ tone: "error", text: errorMessage(err, "兑换失败，请核对兑换码") });
      } finally {
        setRedeemBusy(false);
      }
    }

    async function handleCreateToken(e: FormEvent) {
      e.preventDefault();
      const cleanName = tokenName.trim() || "default";
      let remainCny: number | undefined;
      if (!unlimitedQuota) {
        const parsed = Number(limitCnyInput);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          setCreateError("限额请输入大于 0 的人民币金额");
          return;
        }
        remainCny = parsed;
      }
      setCreateBusy(true);
      setCreateError("");
      setListNotice(null);
      try {
        const res = await createSelfApiToken({
          name: cleanName,
          group: tokenGroup || undefined,
          unlimitedQuota,
          remainCny,
        });
        if (Array.isArray(res.tokens)) {
          queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens"], (prev) => {
            const prevKeys = new Map<number, string>();
            for (const item of prev?.tokens ?? []) {
              const full = normalizeSelfApiKey(item.key);
              if (full) prevKeys.set(item.id, full);
            }
            if (res.createdToken) {
              const createdFull = normalizeSelfApiKey(res.createdToken.key);
              if (createdFull) prevKeys.set(res.createdToken.id, createdFull);
            }
            return {
              ok: true,
              tokens: res.tokens.map((item) => {
                if (normalizeSelfApiKey(item.key)) return item;
                const preserved = prevKeys.get(item.id);
                return preserved ? { ...item, key: preserved } : item;
              }),
            };
          });
        }
        const created =
          res.createdToken ??
          res.tokens.find((t) => t.name === cleanName) ??
          res.tokens[0] ??
          null;
        setNewlyCreated(created);
        setTokenName("default");
        void queryClient.invalidateQueries({ queryKey: ["self-api-tokens"] });
      } catch (err) {
        if (isAuthExpiredError(err)) {
          handleExpiredSession();
          return;
        }
        setCreateError(errorMessage(err, "创建 Key 失败，请稍后重试"));
      } finally {
        setCreateBusy(false);
      }
    }

    async function handleToggleStatus(token: SelfApiToken) {
      const nextStatus: 1 | 2 = token.status === 1 ? 2 : 1;
      setBusyTokenIds((prev) => ({ ...prev, [token.id]: "toggle" }));
      setListNotice(null);
      try {
        const res = await updateSelfApiTokenStatus(token.id, nextStatus);
        queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens"], (prev) => {
          if (!prev) return prev;
          return {
            ok: true,
            tokens: prev.tokens.map((item) =>
              item.id === res.id ? { ...item, status: res.status } : item,
            ),
          };
        });
        setListNotice({
          tone: "ok",
          text: `已${res.status === 1 ? "启用" : "停用"} Key「${token.name || "未命名"}」`,
        });
      } catch (err) {
        if (isAuthExpiredError(err)) {
          handleExpiredSession();
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "更新状态失败，请重试") });
      } finally {
        setBusyTokenIds((prev) => {
          const next = { ...prev };
          delete next[token.id];
          return next;
        });
      }
    }

    async function handleDeleteToken(token: SelfApiToken) {
      setBusyTokenIds((prev) => ({ ...prev, [token.id]: "delete" }));
      setListNotice(null);
      try {
        const res = await deleteSelfApiToken(token.id);
        setConfirmDeleteId((cur) => (cur === token.id ? null : cur));
        setNewlyCreated((cur) => (cur?.id === res.id ? null : cur));
        queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens"], (prev) => {
          if (!prev) return prev;
          return {
            ok: true,
            tokens: prev.tokens.filter((item) => item.id !== res.id),
          };
        });
        setListNotice({
          tone: "ok",
          text: `已删除 Key「${token.name || "未命名"}」`,
        });
      } catch (err) {
        if (isAuthExpiredError(err)) {
          handleExpiredSession();
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "删除失败，请重试") });
      } finally {
        setBusyTokenIds((prev) => {
          const next = { ...prev };
          delete next[token.id];
          return next;
        });
      }
    }

    const tokens = tokensQuery.data?.tokens ?? [];
    const refreshing = accountQuery.isFetching || (authenticated && tokensQuery.isFetching);
    const newlyCreatedFullKey = newlyCreated ? normalizeSelfApiKey(newlyCreated.key) : "";

    return (
      <section
        id="self-api-console"
        ref={rootRef}
        aria-label="我的自营控制台"
        className="scroll-mt-16 border-b border-slate-200 bg-white text-xs tnum dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Top Flat Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/65 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-slate-100">
              <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              我的自营控制台
            </span>

            {authenticated && user ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                  <span>{user.displayName || user.username}</span>
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    {displayGroupLabel(user.group)}
                  </span>
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  可用余额{" "}
                  <strong className="text-[13px] font-bold text-emerald-700 dark:text-emerald-400">
                    ¥{formatCny(user.quotaCny)}
                  </strong>
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  累计已用 <strong className="font-semibold text-slate-800 dark:text-slate-200">¥{formatCny(user.usedCny)}</strong>
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  请求 <strong className="font-semibold text-slate-800 dark:text-slate-200">{user.requestCount.toLocaleString()}</strong> 次
                </span>
              </div>
            ) : (
              <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                {accountQuery.isPending ? "正在检查登录状态…" : "登录 · 兑换充值 · 建 Key"}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {authenticated && (
              <>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                  <span>刷新</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={logoutBusy}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-rose-300 hover:text-rose-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  <LogOut className="h-3 w-3" />
                  <span>{logoutBusy ? "退出中…" : "退出登录"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                expanded
                  ? "border border-slate-200 bg-white text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  : "bg-blue-600 text-white hover:bg-blue-700"
              }`}
            >
              <span>{expanded ? "收起" : "打开自营控制台 / 充值建 Key"}</span>
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Collapsible Body */}
        {expanded && (
          <>
            {!authenticated ? (
              /* Logged-out Compact Two-Column Operational Strip (flat hairline vertical divider) */
              <div className="grid grid-cols-1 divide-y divide-slate-200/80 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
                {/* Left: Inline agentied.top Login */}
                <form onSubmit={(e) => void handleLogin(e)} className="space-y-2.5 px-3.5 py-3 sm:px-4 lg:col-span-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      登录 agentied.top 账号
                    </span>
                    <a
                      href={registerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      没有账号？去注册
                      <ArrowUpRight className="h-3 w-3" />
                    </a>
                  </div>

                  {accountQuery.data?.sessionExpired && !loginError && (
                    <p role="status" className="text-[11.5px] text-amber-700 dark:text-amber-400">
                      上次登录已失效，请重新登录
                    </p>
                  )}

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      ref={usernameInputRef}
                      type="text"
                      name="username"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        if (loginError) setLoginError("");
                      }}
                      placeholder="用户名"
                      aria-label="agentied.top 用户名"
                      className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <div className="relative min-w-0 flex-1">
                      <input
                        type={showPassword ? "text" : "password"}
                        name="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (loginError) setLoginError("");
                        }}
                        placeholder="密码"
                        aria-label="agentied.top 密码"
                        className="h-8 w-full rounded-md border border-slate-200 bg-white pr-8 pl-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                        className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      >
                        {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <button
                      type="submit"
                      disabled={loginBusy}
                      className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      <span>{loginBusy ? "登录中…" : "登录"}</span>
                    </button>
                  </div>

                  {loginError && (
                    <p role="alert" className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                      {loginError}
                    </p>
                  )}
                </form>

                {/* Right: Transparent Onboarding & Topup Direct Strip */}
                <div className="divide-y divide-slate-100 lg:col-span-7 dark:divide-slate-800">
                  {/* Row 1: Free Trial QQ Group */}
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 sm:px-4">
                    <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">新人免费试跑</span>
                      <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-slate-600 dark:text-slate-300">
                        加官方 QQ 群 <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">{qqGroup}</code> 领 ¥0.50 测试码，登录后本页直接兑换
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy("qq-logged-out", qqGroup)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copyFeedback?.id === "qq-logged-out" ? (
                        <span
                          role="status"
                          className={
                            copyFeedback.ok
                              ? "inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                          }
                        >
                          {copyFeedback.ok && <Check className="h-3 w-3" />}
                          {copyFeedback.ok ? "已复制群号" : "复制失败"}
                        </span>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>复制群号</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Row 2: Recharge Card Shop */}
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 sm:px-4">
                    <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">卡密充值</span>
                      <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-slate-600 dark:text-slate-300">
                        1:1 人民币，购卡后回本页粘贴兑换码即刻到账
                      </span>
                    </div>
                    <a
                      href={shopUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      <span>官方充值小铺</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </a>
                  </div>

                  {/* Row 3: DeepSeek Day/Week Card */}
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2 sm:px-4">
                    <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">DeepSeek 日卡 / 周卡</span>
                      <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-slate-600 dark:text-slate-300">
                        ¥2 日卡（含 ¥4 额度）/ ¥13 周卡（每日 ¥4 额度）
                      </span>
                    </div>
                    <a
                      href={walletUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Wallet className="h-3 w-3" />
                      <span>去钱包订阅</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>
            ) : (
              /* Logged-in Full Inline Relay Station Workbench */
              <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
                {/* Band 1: Inline Redemption Code Topup */}
                <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
                  <form
                    onSubmit={(e) => void handleRedeem(e)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-slate-800 dark:text-slate-100">
                      <Gift className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      卡密兑换
                    </span>
                    <input
                      type="text"
                      value={redeemKey}
                      onChange={(e) => {
                        setRedeemKey(e.target.value);
                        if (redeemNotice) setRedeemNotice(null);
                      }}
                      placeholder="粘贴充值卡密或 ¥0.50 测试码"
                      aria-label="输入充值兑换码"
                      className="h-8 min-w-[180px] flex-1 rounded-md border border-slate-200 bg-white px-2.5 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:max-w-sm sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={redeemBusy || !redeemKey.trim()}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-55"
                    >
                      <span>{redeemBusy ? "兑换中…" : "立即兑换"}</span>
                    </button>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] sm:ml-auto">
                      <a
                        href={shopUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        官方小铺购卡
                        <ArrowUpRight className="h-3 w-3" />
                      </a>
                      <a
                        href={walletUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                      >
                        日卡 ¥2 / 周卡 ¥13
                        <ArrowUpRight className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleCopy("qq-logged-in", qqGroup)}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                      >
                        {copyFeedback?.id === "qq-logged-in" ? (
                          <span
                            role="status"
                            className={
                              copyFeedback.ok
                                ? "text-emerald-700 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }
                          >
                            {copyFeedback.ok ? "已复制 QQ 群号" : "复制失败"}
                          </span>
                        ) : (
                          <span>测试码群 {qqGroup}</span>
                        )}
                      </button>
                    </div>
                  </form>

                  {redeemNotice && (
                    <p
                      role={redeemNotice.tone === "error" ? "alert" : "status"}
                      className={`text-[11.5px] font-medium ${
                        redeemNotice.tone === "ok"
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {redeemNotice.text}
                    </p>
                  )}
                </div>

                {/* Band 2: One-Click Create API Key */}
                <div className="space-y-2.5 px-3.5 py-2.5 sm:px-4">
                  <form
                    onSubmit={(e) => void handleCreateToken(e)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-slate-800 dark:text-slate-100">
                      <Plus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      新建 Key
                    </span>

                    <input
                      ref={keyNameInputRef}
                      type="text"
                      value={tokenName}
                      onChange={(e) => {
                        setTokenName(e.target.value);
                        if (createError) setCreateError("");
                      }}
                      placeholder="Key 名称"
                      aria-label="Key 名称"
                      className="h-8 w-32 rounded-md border border-slate-200 bg-white px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />

                    <select
                      aria-label="所属分组"
                      value={tokenGroup}
                      onChange={(e) => setTokenGroup(e.target.value)}
                      className="h-8 max-w-[220px] rounded-md border border-slate-200 bg-white px-2 text-[16px] text-slate-800 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      <option value="">
                        跟随账号分组（{displayGroupLabel(user?.group || "")}）
                      </option>
                      {groupOptions.map((g) => {
                        const label = displayGroupLabel(g.name, g.desc);
                        const suffix =
                          Number.isFinite(g.ratio) && g.ratio > 0 ? ` · ${g.ratio}x` : "";
                        const rawHint = label !== g.name ? ` [${g.name}]` : "";
                        return (
                          <option key={g.name} value={g.name} title={g.desc || g.name}>
                            {label}
                            {rawHint}
                            {suffix}
                          </option>
                        );
                      })}
                    </select>

                    <div
                      role="group"
                      aria-label="额度设置"
                      className="inline-flex h-8 items-center rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800"
                    >
                      <button
                        type="button"
                        aria-pressed={unlimitedQuota}
                        onClick={() => setUnlimitedQuota(true)}
                        className={`h-7 rounded px-2 font-medium transition-colors ${
                          unlimitedQuota
                            ? "bg-white text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                            : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                        }`}
                      >
                        不限额
                      </button>
                      <button
                        type="button"
                        aria-pressed={!unlimitedQuota}
                        onClick={() => setUnlimitedQuota(false)}
                        className={`h-7 rounded px-2 font-medium transition-colors ${
                          !unlimitedQuota
                            ? "bg-white text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                            : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                        }`}
                      >
                        限额
                      </button>
                    </div>

                    {!unlimitedQuota && (
                      <label className="inline-flex h-8 items-center rounded-md border border-slate-200 bg-white px-2 text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400">
                        <span className="mr-1 text-xs">¥</span>
                        <input
                          type="number"
                          min="0.01"
                          step="1"
                          value={limitCnyInput}
                          onChange={(e) => {
                            setLimitCnyInput(e.target.value);
                            if (createError) setCreateError("");
                          }}
                          aria-label="额度上限（人民币）"
                          className="w-16 bg-transparent text-[16px] text-slate-900 focus:outline-none sm:text-xs dark:text-slate-100"
                        />
                      </label>
                    )}

                    <button
                      type="submit"
                      disabled={createBusy}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{createBusy ? "生成中…" : "生成新 Key"}</span>
                    </button>
                  </form>

                  {createError && (
                    <p role="alert" className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                      {createError}
                    </p>
                  )}

                  {/* Newly Created Key Highlight Strip */}
                  {newlyCreated && (
                    <div
                      role="status"
                      className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-emerald-500 bg-emerald-50/70 px-3 py-2 dark:bg-emerald-950/35"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                          <strong className="font-semibold text-emerald-800 dark:text-emerald-300">
                            新 Key 已生成
                          </strong>
                          <span className="text-slate-700 dark:text-slate-200">{newlyCreated.name || "default"}</span>
                          <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-900/70 dark:text-slate-300">
                            {displayGroupLabel(newlyCreated.group)}
                          </span>
                        </div>
                        <code className="block break-all font-mono text-[11.5px] text-slate-900 dark:text-slate-100">
                          {newlyCreatedFullKey || newlyCreated.maskedKey}
                        </code>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {newlyCreatedFullKey && (
                          <button
                            type="button"
                            onClick={() => void handleCopy("new-key", newlyCreatedFullKey)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                          >
                            {copyFeedback?.id === "new-key" ? (
                              <span
                                className={
                                  copyFeedback.ok
                                    ? "inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"
                                    : "text-rose-600 dark:text-rose-400"
                                }
                              >
                                {copyFeedback.ok && <Check className="h-3 w-3" />}
                                {copyFeedback.ok ? "已复制" : "复制失败"}
                              </span>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>复制 Key</span>
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onConfigureKey(newlyCreatedFullKey, newlyCreated.group)}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700"
                        >
                          <Terminal className="h-3 w-3" />
                          <span>一键配客户端</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewlyCreated(null)}
                          aria-label="关闭新 Key 提示"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Band 3: My API Keys Hairline Table */}
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-1.5 sm:px-4 dark:border-slate-800 dark:bg-slate-950/30">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                        我的 API Key
                      </span>
                      {tokens.length > 0 && (
                        <span className="rounded bg-slate-200/75 px-1.5 py-[1px] font-mono text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {tokens.length}
                        </span>
                      )}
                    </div>
                    {listNotice && (
                      <span
                        role={listNotice.tone === "error" ? "alert" : "status"}
                        className={`text-[11px] font-medium ${
                          listNotice.tone === "ok"
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {listNotice.text}
                      </span>
                    )}
                  </div>

                  {tokensQuery.isPending ? (
                    <div role="status" className="px-4 py-5 text-center text-[11.5px] text-slate-500 dark:text-slate-400">
                      正在加载 API Key 列表…
                    </div>
                  ) : tokensQuery.isError ? (
                    <div role="alert" className="flex flex-wrap items-center justify-center gap-2 px-4 py-4 text-[11.5px] text-amber-700 dark:text-amber-400">
                      <span>{errorMessage(tokensQuery.error, "Key 列表加载失败")}</span>
                      <button
                        type="button"
                        onClick={() => void tokensQuery.refetch()}
                        className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        重试
                      </button>
                    </div>
                  ) : tokens.length === 0 ? (
                    <div className="px-4 py-5 text-center text-[11.5px] text-slate-500 dark:text-slate-400">
                      还没有 API Key，在上方输入名称即可立刻生成。
                    </div>
                  ) : (
                    <>
                      {/* Desktop Hairline Table */}
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full min-w-[760px] text-left text-[11.5px]">
                          <thead className="border-b border-slate-100 bg-slate-50/40 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                            <tr>
                              <th scope="col" className="py-1.5 pr-2 pl-4">名称</th>
                              <th scope="col" className="px-2 py-1.5">分组</th>
                              <th scope="col" className="px-2 py-1.5">密钥</th>
                              <th scope="col" className="px-2 py-1.5">状态</th>
                              <th scope="col" className="px-2 py-1.5">额度 / 已用</th>
                              <th scope="col" className="py-1.5 pr-4 pl-2 text-right">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {tokens.map((token) => {
                              const fullKey = normalizeSelfApiKey(token.key);
                              const revealed = Boolean(revealedIds[token.id] && fullKey);
                              const busyKind = busyTokenIds[token.id];
                              const confirmingDelete = confirmDeleteId === token.id;
                              const copyId = `tok-${token.id}`;
                              const createdLabel = formatEpochShort(token.createdTime);

                              return (
                                <tr
                                  key={token.id}
                                  className="transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
                                >
                                  <td className="py-2 pr-2 pl-4">
                                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                                      {token.name || "未命名"}
                                    </div>
                                    {createdLabel && (
                                      <div className="text-[10.5px] text-slate-400">建于 {createdLabel}</div>
                                    )}
                                  </td>
                                  <td className="px-2 py-2">
                                    <span
                                      title={token.group || "跟随账号分组"}
                                      className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                    >
                                      {displayGroupLabel(token.group)}
                                    </span>
                                  </td>
                                  <td className="px-2 py-2">
                                    <div className="flex items-center gap-1.5">
                                      <code className="max-w-[220px] truncate font-mono text-[11px] text-slate-700 dark:text-slate-200">
                                        {revealed ? fullKey : token.maskedKey || "sk-••••••••"}
                                      </code>
                                      {fullKey && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setRevealedIds((prev) => ({
                                                ...prev,
                                                [token.id]: !prev[token.id],
                                              }))
                                            }
                                            aria-label={revealed ? "隐藏密钥" : "显示完整密钥"}
                                            title={revealed ? "隐藏密钥" : "显示完整密钥"}
                                            className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                          >
                                            {revealed ? (
                                              <EyeOff className="h-3.5 w-3.5" />
                                            ) : (
                                              <Eye className="h-3.5 w-3.5" />
                                            )}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => void handleCopy(copyId, fullKey)}
                                            aria-label="复制密钥"
                                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800"
                                          >
                                            {copyFeedback?.id === copyId ? (
                                              <span
                                                role="status"
                                                className={
                                                  copyFeedback.ok
                                                    ? "text-emerald-700 dark:text-emerald-400"
                                                    : "text-rose-600 dark:text-rose-400"
                                                }
                                              >
                                                {copyFeedback.ok ? "已复制" : "失败"}
                                              </span>
                                            ) : (
                                              <>
                                                <Copy className="h-3 w-3" />
                                                <span>复制</span>
                                              </>
                                            )}
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-2 py-2">
                                    <TokenStatusBadge status={token.status} />
                                  </td>
                                  <td className="px-2 py-2">
                                    <div className="font-medium text-slate-800 dark:text-slate-200">
                                      {token.unlimitedQuota ? "不限额" : `剩 ¥${formatCny(token.remainCny)}`}
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                      已用 ¥{formatCny(token.usedCny)}
                                    </div>
                                  </td>
                                  <td className="py-2 pr-4 pl-2 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <button
                                        type="button"
                                        onClick={() => onConfigureKey(fullKey, token.group)}
                                        className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700"
                                      >
                                        <Terminal className="h-3 w-3" />
                                        <span>配客户端</span>
                                      </button>
                                      {(token.status === 1 || token.status === 2) && (
                                        <button
                                          type="button"
                                          disabled={Boolean(busyKind)}
                                          onClick={() => void handleToggleStatus(token)}
                                          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-55 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                        >
                                          {busyKind === "toggle"
                                            ? "处理中…"
                                            : token.status === 1
                                              ? "停用"
                                              : "启用"}
                                        </button>
                                      )}
                                      {confirmingDelete ? (
                                        <span className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={busyKind === "delete"}
                                            onClick={() => void handleDeleteToken(token)}
                                            className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-55"
                                          >
                                            {busyKind === "delete" ? "删除中…" : "确认删除"}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={busyKind === "delete"}
                                            onClick={() => setConfirmDeleteId(null)}
                                            className="rounded-md border border-slate-200 px-1.5 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400"
                                          >
                                            取消
                                          </button>
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={Boolean(busyKind)}
                                          onClick={() => setConfirmDeleteId(token.id)}
                                          aria-label={`删除 ${token.name || "未命名"}`}
                                          className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-rose-300 hover:text-rose-600 disabled:opacity-55 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                          <span>删除</span>
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile Flat Hairline Rows */}
                      <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                        {tokens.map((token) => {
                          const fullKey = normalizeSelfApiKey(token.key);
                          const revealed = Boolean(revealedIds[token.id] && fullKey);
                          const busyKind = busyTokenIds[token.id];
                          const confirmingDelete = confirmDeleteId === token.id;
                          const copyId = `tok-m-${token.id}`;

                          return (
                            <div key={token.id} className="space-y-2 px-3.5 py-2.5 text-[11.5px]">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <strong className="truncate font-semibold text-slate-900 dark:text-slate-100">
                                    {token.name || "未命名"}
                                  </strong>
                                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                    {displayGroupLabel(token.group)}
                                  </span>
                                </div>
                                <TokenStatusBadge status={token.status} />
                              </div>

                              <div className="flex items-center justify-between gap-2">
                                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700 dark:text-slate-200">
                                  {revealed ? fullKey : token.maskedKey || "sk-••••••••"}
                                </code>
                                {fullKey && (
                                  <div className="flex shrink-0 items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRevealedIds((prev) => ({
                                          ...prev,
                                          [token.id]: !prev[token.id],
                                        }))
                                      }
                                      aria-label={revealed ? "隐藏密钥" : "显示完整密钥"}
                                      className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                    >
                                      {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopy(copyId, fullKey)}
                                      className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                    >
                                      {copyFeedback?.id === copyId ? (
                                        <span
                                          role="status"
                                          className={
                                            copyFeedback.ok
                                              ? "text-emerald-700 dark:text-emerald-400"
                                              : "text-rose-600 dark:text-rose-400"
                                          }
                                        >
                                          {copyFeedback.ok ? "已复制" : "失败"}
                                        </span>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" />
                                          <span>复制</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {token.unlimitedQuota ? "不限额" : `剩 ¥${formatCny(token.remainCny)}`} · 已用 ¥{formatCny(token.usedCny)}
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onConfigureKey(fullKey, token.group)}
                                    className="inline-flex min-h-[30px] items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white"
                                  >
                                    <Terminal className="h-3 w-3" />
                                    <span>配客户端</span>
                                  </button>
                                  {(token.status === 1 || token.status === 2) && (
                                    <button
                                      type="button"
                                      disabled={Boolean(busyKind)}
                                      onClick={() => void handleToggleStatus(token)}
                                      className="inline-flex min-h-[30px] items-center rounded-md border border-slate-200 px-2 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                    >
                                      {busyKind === "toggle"
                                        ? "处理中…"
                                        : token.status === 1
                                          ? "停用"
                                          : "启用"}
                                    </button>
                                  )}
                                  {confirmingDelete ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busyKind === "delete"}
                                        onClick={() => void handleDeleteToken(token)}
                                        className="inline-flex min-h-[30px] items-center rounded-md bg-rose-600 px-2 text-[11px] font-semibold text-white"
                                      >
                                        {busyKind === "delete" ? "删除中…" : "确认删除"}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busyKind === "delete"}
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="inline-flex min-h-[30px] items-center rounded-md border border-slate-200 px-2 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400"
                                      >
                                        取消
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={Boolean(busyKind)}
                                      onClick={() => setConfirmDeleteId(token.id)}
                                      className="inline-flex min-h-[30px] items-center rounded-md border border-slate-200 px-2 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                                    >
                                      删除
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>
    );
  },
);
