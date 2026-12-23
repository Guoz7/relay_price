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
  Building2,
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
  loginSelfApiWithToken,
  logoutSelfApi,
  normalizeSelfApiKey,
  redeemSelfApiCode,
  revealSelfApiToken,
  SelfApiError,
  updateSelfApiTokenStatus,
  type DirectProviderSummary,
  type DirectRechargeChannel,
  type SelfApiAccountResponse,
  type SelfApiLiveStatusResponse,
  type SelfApiToken,
  type SelfApiTokensResponse,
} from "../lib/selfApiClient";
import { TurnstileWidget } from "./TurnstileWidget";

const DEFAULT_SHOP_URL = "https://wzyp.cn/shop/2OOR7TDQ";
const DEFAULT_REGISTER_URL = "https://agentied.top/register";
const DEFAULT_WALLET_URL = "https://agentied.top/wallet";
const DEFAULT_QQ_GROUP = "1094119774";
const DEFAULT_QUOTA_PER_CNY = 500_000;
const MAX_TOKEN_NAME_UTF8_BYTES = 50;
const MAX_LIMIT_CNY = 1_000_000;

export interface SelfApiConsoleHandle {
  focusPanel: () => void;
}

interface SelfApiConsolePanelProps {
  provider?: DirectProviderSummary;
  liveStatus?: SelfApiLiveStatusResponse;
  onConfigureKey: (apiKey: string, group?: string) => void;
  onOpenEnterpriseInquiry?: () => void;
}

type NoticeState = {
  tone: "ok" | "error";
  text: string;
} | null;

type LoginMode = "password" | "token";
type ConsoleTab = "keys" | "topup";

function safeHttpUrl(raw: string | undefined): string | null {
  const trimmed = (raw || "").trim();
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function extractOriginHost(origin: string | undefined): string {
  const trimmed = (origin || "").trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).length;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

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
  if (typeof document !== "undefined" && document.body) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    try {
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand("copy");
      return Boolean(copied);
    } catch {
      return false;
    } finally {
      textarea.value = "";
      textarea.remove();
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

function channelActionLabel(channel: DirectRechargeChannel): string {
  if (channel.copyValue) {
    return channel.kind === "trial_group" ? "复制群号" : "复制";
  }
  if (channel.action === "enterprise_inquiry" || channel.kind === "corporate_invoice") {
    return "申请开票";
  }
  if (channel.kind === "card_shop") return "去购卡";
  if (channel.kind === "online_epay") return "在线充值";
  if (channel.kind === "subscription_wallet") return "去钱包";
  return "前往";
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

function RechargeChannelRow({
  channel,
  copyFeedback,
  onCopy,
  onOpenEnterpriseInquiry,
}: {
  channel: DirectRechargeChannel;
  copyFeedback: { id: string; ok: boolean } | null;
  onCopy: (id: string, value: string) => void;
  onOpenEnterpriseInquiry?: () => void;
}) {
  const safeUrl = safeHttpUrl(channel.url);
  const copyId = `ch-${channel.id}`;
  const isPrimary = channel.kind === "card_shop" || channel.kind === "online_epay";
  const label = channelActionLabel(channel);

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 sm:px-4">
      <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
        <span className="font-semibold text-slate-900 dark:text-slate-100">{channel.label}</span>
        {channel.badge && (
          <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
            {channel.badge}
          </span>
        )}
        {channel.summary && (
          <>
            <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
            <span className="text-slate-600 dark:text-slate-300">{channel.summary}</span>
          </>
        )}
      </div>

      {channel.copyValue ? (
        <button
          type="button"
          onClick={() => onCopy(copyId, channel.copyValue!)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {copyFeedback?.id === copyId ? (
            <span
              role="status"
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
              <span>{label}</span>
            </>
          )}
        </button>
      ) : channel.action === "enterprise_inquiry" || channel.kind === "corporate_invoice" ? (
        <button
          type="button"
          onClick={() => onOpenEnterpriseInquiry?.()}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <Building2 className="h-3 w-3" />
          <span>{label}</span>
        </button>
      ) : safeUrl ? (
        <a
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={
            isPrimary
              ? "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
              : "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          }
        >
          {channel.kind === "subscription_wallet" && <Wallet className="h-3 w-3" />}
          <span>{label}</span>
          <ArrowUpRight className="h-3 w-3" />
        </a>
      ) : null}
    </div>
  );
}

export const SelfApiConsolePanel = forwardRef<SelfApiConsoleHandle, SelfApiConsolePanelProps>(
  function SelfApiConsolePanel({ provider, liveStatus, onConfigureKey, onOpenEnterpriseInquiry }, ref) {
    const queryClient = useQueryClient();
    const rootRef = useRef<HTMLElement>(null);
    const usernameInputRef = useRef<HTMLInputElement>(null);
    const accessTokenInputRef = useRef<HTMLInputElement>(null);
    const keyNameInputRef = useRef<HTMLInputElement>(null);

    const providerSlug = provider?.slug || liveStatus?.providerId || "agentied";
    const activeProviderRef = useRef(providerSlug);
    activeProviderRef.current = providerSlug;
    const prevProviderRef = useRef(providerSlug);
    const sessionEpochRef = useRef(0);
    const copySeqRef = useRef(0);

    const providerName = provider?.name || liveStatus?.providerName || liveStatus?.systemName || "Agentied API";
    const authOrigin = (liveStatus?.origin || provider?.origin || "").trim();
    const authHost = extractOriginHost(authOrigin);
    const passwordEncryptionRequired = liveStatus?.passwordLoginEncryptionEnabled === true;
    const passwordLoginAllowed =
      liveStatus?.passwordLoginEnabled !== false && !passwordEncryptionRequired;
    const effectiveQuotaPerCny =
      liveStatus?.quotaPerCny && Number.isFinite(liveStatus.quotaPerCny) && liveStatus.quotaPerCny > 0
        ? liveStatus.quotaPerCny
        : provider?.quotaPerCny && Number.isFinite(provider.quotaPerCny) && provider.quotaPerCny > 0
          ? provider.quotaPerCny
          : DEFAULT_QUOTA_PER_CNY;

    const [expanded, setExpanded] = useState(true);
    const [loginMode, setLoginMode] = useState<LoginMode>(passwordLoginAllowed ? "password" : "token");
    const [activeTab, setActiveTab] = useState<ConsoleTab>("keys");

    // Password login state
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [turnstileReset, setTurnstileReset] = useState(0);

    // PAT login state
    const [accessToken, setAccessToken] = useState("");
    const [showAccessToken, setShowAccessToken] = useState(false);
    const [patUserIdInput, setPatUserIdInput] = useState("");
    const [needPatUserId, setNeedPatUserId] = useState(false);

    // Shared auth state
    const [loginBusy, setLoginBusy] = useState(false);
    const [loginError, setLoginError] = useState("");
    const [loginErrorCode, setLoginErrorCode] = useState("");
    const [logoutBusy, setLogoutBusy] = useState(false);

    // Redeem form state
    const [redeemKey, setRedeemKey] = useState("");
    const [redeemBusy, setRedeemBusy] = useState(false);
    const [redeemNotice, setRedeemNotice] = useState<NoticeState>(null);

    // Create token form state
    const [tokenName, setTokenName] = useState("default");
    const [tokenGroup, setTokenGroup] = useState("");
    const [unlimitedQuota, setUnlimitedQuota] = useState(true);
    const [limitCnyInput, setLimitCnyInput] = useState("10");
    const [createBusy, setCreateBusy] = useState(false);
    const [createError, setCreateError] = useState("");
    const [newlyCreated, setNewlyCreated] = useState<SelfApiToken | null>(null);
    const [createdPendingConfirm, setCreatedPendingConfirm] = useState(false);
    const [createdReadScopeDenied, setCreatedReadScopeDenied] = useState(false);

    // Ephemeral on-demand revealed plaintext keys (NEVER written into React Query cache)
    const [revealedKeys, setRevealedKeys] = useState<Record<number, string>>({});
    const [revealingIds, setRevealingIds] = useState<Record<number, boolean>>({});
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
    const [busyTokenIds, setBusyTokenIds] = useState<Record<number, "toggle" | "delete">>({});
    const [listNotice, setListNotice] = useState<NoticeState>(null);

    // Honest copy feedback
    const [copyFeedback, setCopyFeedback] = useState<{ id: string; ok: boolean } | null>(null);

    function clearAuthenticatedState() {
      setRevealedKeys({});
      setRevealingIds({});
      setNewlyCreated(null);
      setCreatedPendingConfirm(false);
      setCreatedReadScopeDenied(false);
      setConfirmDeleteId(null);
      setBusyTokenIds({});
      setRedeemKey("");
      setRedeemBusy(false);
      setRedeemNotice(null);
      setCreateBusy(false);
      setCreateError("");
      setListNotice(null);
      setCopyFeedback(null);
    }

    // Clear ephemeral plaintext keys and invalidate in-flight callbacks on unmount
    useEffect(() => {
      return () => {
        sessionEpochRef.current += 1;
        setRevealedKeys({});
      };
    }, []);

    // Reset credentials & transient state cleanly when switching providers
    useEffect(() => {
      sessionEpochRef.current += 1;
      const prevProvider = prevProviderRef.current;
      if (prevProvider !== providerSlug) {
        prevProviderRef.current = providerSlug;
        void queryClient.cancelQueries({ queryKey: ["self-api-account", prevProvider] });
        void queryClient.cancelQueries({ queryKey: ["self-api-tokens", prevProvider] });
      }
      setUsername("");
      setPassword("");
      setShowPassword(false);
      setAccessToken("");
      setShowAccessToken(false);
      setLoginBusy(false);
      setLogoutBusy(false);
      setLoginError("");
      setLoginErrorCode("");
      setTurnstileToken(null);
      setTurnstileReset((n) => n + 1);
      setNeedPatUserId(false);
      setPatUserIdInput("");
      setTokenName("default");
      setTokenGroup("");
      setUnlimitedQuota(true);
      setLimitCnyInput("10");
      clearAuthenticatedState();
      setActiveTab("keys");
      setLoginMode(passwordLoginAllowed ? "password" : "token");
    }, [providerSlug, queryClient]);

    useEffect(() => {
      if (!passwordLoginAllowed && loginMode === "password") {
        setLoginMode("token");
      }
    }, [passwordLoginAllowed, loginMode]);

    useEffect(() => {
      if (!copyFeedback) return;
      const timer = window.setTimeout(() => setCopyFeedback(null), 1800);
      return () => window.clearTimeout(timer);
    }, [copyFeedback]);

    const accountQuery = useQuery({
      queryKey: ["self-api-account", providerSlug],
      queryFn: () => fetchSelfApiAccount(providerSlug),
      staleTime: 30_000,
      retry: false,
    });

    const authenticated = Boolean(accountQuery.data?.authenticated && accountQuery.data?.user);
    const user = authenticated ? accountQuery.data?.user ?? null : null;
    const currentUserId = user?.id ?? null;

    // Watch account unauthenticated transition or cross-tab account switch -> purge sensitive state
    const prevAuthRef = useRef<{ provider: string; userId: number | null }>({
      provider: providerSlug,
      userId: currentUserId,
    });

    useEffect(() => {
      const prev = prevAuthRef.current;
      const sameProvider = prev.provider === providerSlug;
      const becameLoggedOut = sameProvider && prev.userId !== null && currentUserId === null;
      const switchedUser =
        sameProvider && prev.userId !== null && currentUserId !== null && prev.userId !== currentUserId;

      prevAuthRef.current = { provider: providerSlug, userId: currentUserId };

      if (becameLoggedOut || switchedUser) {
        sessionEpochRef.current += 1;
        clearAuthenticatedState();
        setTokenGroup("");
        void queryClient.cancelQueries({ queryKey: ["self-api-tokens", providerSlug] });
        queryClient.removeQueries({ queryKey: ["self-api-tokens", providerSlug] });
        if (switchedUser) {
          void queryClient.invalidateQueries({ queryKey: ["self-api-tokens", providerSlug] });
        }
        return;
      }

      if (accountQuery.data?.authenticated === false) {
        setRevealedKeys((cur) => (Object.keys(cur).length > 0 ? {} : cur));
        setRevealingIds((cur) => (Object.keys(cur).length > 0 ? {} : cur));
        setNewlyCreated((cur) => (cur ? null : cur));
        setCreatedPendingConfirm((cur) => (cur ? false : cur));
        setCreatedReadScopeDenied((cur) => (cur ? false : cur));
        setConfirmDeleteId((cur) => (cur !== null ? null : cur));
        setRedeemKey((cur) => (cur ? "" : cur));
      }
    }, [providerSlug, currentUserId, accountQuery.data?.authenticated, queryClient]);

    const tokensQuery = useQuery({
      queryKey: ["self-api-tokens", providerSlug],
      queryFn: async () => {
        const res = await fetchSelfApiTokens(providerSlug);
        return {
          ...res,
          tokens: res.tokens.map((item) => (item.key ? { ...item, key: "" } : item)),
        };
      },
      enabled: authenticated && expanded,
      staleTime: 20_000,
      retry: (count, err) => !isAuthExpiredError(err) && count < 1,
    });

    const registerUrl =
      safeHttpUrl(liveStatus?.registerUrl) ||
      safeHttpUrl(provider?.registerUrl) ||
      (providerSlug === "agentied" ? DEFAULT_REGISTER_URL : null);

    const turnstileSiteKey = (liveStatus?.turnstileSiteKey || "").trim();
    const turnstileCheckEnabled = liveStatus?.turnstileCheck === true;
    const turnstileRequired = Boolean(turnstileCheckEnabled && turnstileSiteKey);
    const turnstileUnconfigured = Boolean(turnstileCheckEnabled && !turnstileSiteKey);

    const rechargeChannels = useMemo<DirectRechargeChannel[]>(() => {
      const configured =
        liveStatus?.rechargeChannels !== undefined
          ? liveStatus.rechargeChannels
          : provider?.rechargeChannels !== undefined
            ? provider.rechargeChannels
            : undefined;

      if (Array.isArray(configured)) {
        return configured
          .filter((ch) => ch.enabled !== false)
          .filter((ch) => Boolean(ch.copyValue || ch.action || safeHttpUrl(ch.url)))
          .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
      }

      // Only fall back to built-in Agentied defaults when both liveStatus and provider omit rechargeChannels
      if (providerSlug !== "agentied") {
        return [];
      }

      const fallback: DirectRechargeChannel[] = [];
      const qq = (liveStatus?.qqGroup || provider?.qqGroup || DEFAULT_QQ_GROUP).trim();
      const shop = safeHttpUrl(liveStatus?.shopUrl) || DEFAULT_SHOP_URL;
      const wallet =
        safeHttpUrl(liveStatus?.walletUrl) ||
        safeHttpUrl(provider?.walletUrl) ||
        DEFAULT_WALLET_URL;

      if (qq) {
        fallback.push({
          id: "fallback-trial-qq",
          kind: "trial_group",
          label: "新人试跑",
          summary: `加群 ${qq} 领测试码，登录后本页直接兑换`,
          copyValue: qq,
          priority: 10,
        });
      }
      if (shop) {
        fallback.push({
          id: "fallback-card-shop",
          kind: "card_shop",
          label: "卡密充值",
          summary: "1:1 人民币，购卡后回本页粘贴兑换码秒到账",
          url: shop,
          priority: 20,
        });
      }
      if (wallet) {
        fallback.push({
          id: "fallback-wallet",
          kind: "subscription_wallet",
          label: "钱包 / 日周卡",
          summary: "前往站内钱包查看在线充值或套餐订阅",
          url: wallet,
          priority: 30,
        });
      }
      return fallback;
    }, [liveStatus, provider, providerSlug]);

    // P1-8: Use ONLY accountQuery.data.groups when authenticated; never merge liveStatus.publicGroups
    const groupOptions = useMemo(() => {
      if (!authenticated) return [];
      const seen = new Map<string, { name: string; ratio: number | null; desc: string }>();
      for (const g of accountQuery.data?.groups ?? []) {
        const name = (g.name || "").trim();
        if (!name || seen.has(name)) continue;
        const ratio =
          typeof g.ratio === "number" && Number.isFinite(g.ratio) && g.ratio > 0 ? g.ratio : null;
        seen.set(name, { name, ratio, desc: g.desc || "" });
      }
      return Array.from(seen.values());
    }, [authenticated, accountQuery.data?.groups]);

    useEffect(() => {
      if (!authenticated) return;
      if (groupOptions.length === 0) {
        if (tokenGroup !== "") setTokenGroup("");
        return;
      }
      if (tokenGroup !== "" && !groupOptions.some((g) => g.name === tokenGroup)) {
        const defaultOpt = groupOptions.find((g) => g.name === "default");
        setTokenGroup(defaultOpt ? "default" : "");
      }
    }, [authenticated, groupOptions, tokenGroup]);

    useImperativeHandle(
      ref,
      () => ({
        focusPanel() {
          setExpanded(true);
          if (authenticated) setActiveTab("keys");
          requestAnimationFrame(() => {
            rootRef.current?.scrollIntoView({
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
              block: "start",
            });
            window.setTimeout(() => {
              if (authenticated) {
                keyNameInputRef.current?.focus({ preventScroll: true });
              } else if (loginMode === "token") {
                accessTokenInputRef.current?.focus({ preventScroll: true });
              } else {
                usernameInputRef.current?.focus({ preventScroll: true });
              }
            }, 180);
          });
        },
      }),
      [authenticated, loginMode],
    );

    async function handleCopy(id: string, value: string) {
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      const seq = ++copySeqRef.current;
      const ok = await copyTextHonestly(value);
      if (
        activeProviderRef.current !== reqProvider ||
        sessionEpochRef.current !== reqEpoch ||
        copySeqRef.current !== seq
      ) {
        return;
      }
      setCopyFeedback({ id, ok });
    }

    function switchToTokenMode() {
      setLoginMode("token");
      setLoginError("");
      setLoginErrorCode("");
      requestAnimationFrame(() => {
        accessTokenInputRef.current?.focus({ preventScroll: true });
      });
    }

    function handleExpiredSession(targetProvider = providerSlug) {
      sessionEpochRef.current += 1;
      void queryClient.cancelQueries({ queryKey: ["self-api-account", targetProvider] });
      void queryClient.cancelQueries({ queryKey: ["self-api-tokens", targetProvider] });
      queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account", targetProvider], {
        ok: true,
        authenticated: false,
        user: null,
        groups: [],
        sessionExpired: true,
      });
      queryClient.removeQueries({ queryKey: ["self-api-tokens", targetProvider] });
      if (activeProviderRef.current !== targetProvider) return;
      clearAuthenticatedState();
      setTokenGroup("");
      setAccessToken("");
      setShowAccessToken(false);
      setPassword("");
      setShowPassword(false);
      setLoginError("登录状态已失效，请重新登录");
      setLoginErrorCode("session_expired");
    }

    useEffect(() => {
      if (authenticated && isAuthExpiredError(tokensQuery.error)) {
        handleExpiredSession(providerSlug);
      }
    }, [authenticated, tokensQuery.error, providerSlug]);

    async function handlePasswordLogin(e: FormEvent) {
      e.preventDefault();
      const reqProvider = providerSlug;
      let activeEpoch = sessionEpochRef.current;
      const trimmedUser = username.trim();
      if (!trimmedUser || !password) {
        setLoginError("请输入用户名和密码");
        setLoginErrorCode("");
        return;
      }
      if (turnstileRequired && !turnstileToken) {
        setLoginError("请先完成上方人机验证，或改用访问令牌直连");
        setLoginErrorCode("turnstile_required");
        return;
      }
      setLoginBusy(true);
      setLoginError("");
      setLoginErrorCode("");
      setRedeemNotice(null);
      setListNotice(null);
      try {
        const res = await loginSelfApi(trimmedUser, password, {
          turnstileToken: turnstileToken || undefined,
          provider: reqProvider,
        });
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        const nextEpoch = sessionEpochRef.current + 1;
        sessionEpochRef.current = nextEpoch;
        activeEpoch = nextEpoch;
        await Promise.all([
          queryClient.cancelQueries({ queryKey: ["self-api-account", reqProvider] }),
          queryClient.cancelQueries({ queryKey: ["self-api-tokens", reqProvider] }),
        ]);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        queryClient.removeQueries({ queryKey: ["self-api-tokens", reqProvider] });
        queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account", reqProvider], {
          ok: true,
          authenticated: true,
          user: res.user,
          groups: [],
        });
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ["self-api-account", reqProvider] }),
          queryClient.invalidateQueries({ queryKey: ["self-api-tokens", reqProvider] }),
        ]);
        clearAuthenticatedState();
        setTokenGroup("");
        setPassword("");
        setShowPassword(false);
        setActiveTab("keys");
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        const code = err instanceof SelfApiError ? err.code : "";
        setLoginErrorCode(code);
        setLoginError(errorMessage(err, "登录失败，请检查账号密码"));
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === activeEpoch) {
          setLoginBusy(false);
          if (turnstileRequired) {
            setTurnstileToken(null);
            setTurnstileReset((n) => n + 1);
          }
        }
      }
    }

    async function handleTokenLogin(e: FormEvent) {
      e.preventDefault();
      const reqProvider = providerSlug;
      let activeEpoch = sessionEpochRef.current;
      const trimmedToken = accessToken.trim();
      if (!trimmedToken) {
        setLoginError("请粘贴访问令牌");
        setLoginErrorCode("");
        return;
      }
      const parsedUserId = patUserIdInput.trim() ? Number(patUserIdInput.trim()) : undefined;
      if (patUserIdInput.trim() && (!Number.isFinite(parsedUserId) || (parsedUserId ?? 0) <= 0)) {
        setLoginError("用户 ID 需为正整数");
        return;
      }
      setLoginBusy(true);
      setLoginError("");
      setLoginErrorCode("");
      setRedeemNotice(null);
      setListNotice(null);
      try {
        const res = await loginSelfApiWithToken(trimmedToken, {
          userId: parsedUserId,
          provider: reqProvider,
        });
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        const nextEpoch = sessionEpochRef.current + 1;
        sessionEpochRef.current = nextEpoch;
        activeEpoch = nextEpoch;
        await Promise.all([
          queryClient.cancelQueries({ queryKey: ["self-api-account", reqProvider] }),
          queryClient.cancelQueries({ queryKey: ["self-api-tokens", reqProvider] }),
        ]);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        queryClient.removeQueries({ queryKey: ["self-api-tokens", reqProvider] });
        queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account", reqProvider], {
          ok: true,
          authenticated: true,
          user: res.user,
          groups: [],
        });
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ["self-api-account", reqProvider] }),
          queryClient.invalidateQueries({ queryKey: ["self-api-tokens", reqProvider] }),
        ]);
        clearAuthenticatedState();
        setTokenGroup("");
        setAccessToken("");
        setShowAccessToken(false);
        setNeedPatUserId(false);
        setPatUserIdInput("");
        setActiveTab("keys");
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        const code = err instanceof SelfApiError ? err.code : "";
        if (
          err instanceof SelfApiError &&
          err.status < 500 &&
          (code === "user_id_required" || code === "invalid_access_token")
        ) {
          setNeedPatUserId(true);
        }
        setLoginErrorCode(code);
        setLoginError(errorMessage(err, "令牌校验失败，请核对访问令牌"));
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === activeEpoch) {
          setLoginBusy(false);
        }
      }
    }

    async function handleLogout() {
      const reqProvider = providerSlug;
      let activeEpoch = sessionEpochRef.current + 1;
      sessionEpochRef.current = activeEpoch;
      void queryClient.cancelQueries({ queryKey: ["self-api-account", reqProvider] });
      void queryClient.cancelQueries({ queryKey: ["self-api-tokens", reqProvider] });
      setLogoutBusy(true);
      setListNotice(null);
      try {
        await logoutSelfApi(reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) {
          void queryClient.invalidateQueries({ queryKey: ["self-api-account", reqProvider] });
          return;
        }
        const nextEpoch = sessionEpochRef.current + 1;
        sessionEpochRef.current = nextEpoch;
        activeEpoch = nextEpoch;
        await Promise.all([
          queryClient.cancelQueries({ queryKey: ["self-api-account", reqProvider] }),
          queryClient.cancelQueries({ queryKey: ["self-api-tokens", reqProvider] }),
        ]);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account", reqProvider], {
          ok: true,
          authenticated: false,
          user: null,
          groups: [],
        });
        queryClient.removeQueries({ queryKey: ["self-api-tokens", reqProvider] });
        clearAuthenticatedState();
        setTokenGroup("");
        setLoginError("");
        setLoginErrorCode("");
        setAccessToken("");
        setShowAccessToken(false);
        setPassword("");
        setShowPassword(false);
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== activeEpoch) return;
        setListNotice({ tone: "error", text: errorMessage(err, "退出失败，请重试") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === activeEpoch) {
          setLogoutBusy(false);
        }
      }
    }

    async function handleRefresh() {
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      setListNotice(null);
      const [accRes, tokRes] = await Promise.all([
        accountQuery.refetch(),
        authenticated ? tokensQuery.refetch() : Promise.resolve(null),
      ]);
      if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
      if (accRes.isError || tokRes?.isError) {
        if (isAuthExpiredError(accRes.error) || isAuthExpiredError(tokRes?.error)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setListNotice({ tone: "error", text: "刷新失败，请稍后重试" });
      } else {
        setCreatedPendingConfirm(false);
        setCreatedReadScopeDenied(false);
        setListNotice({ tone: "ok", text: "已同步" });
      }
    }

    async function handleRedeem(e: FormEvent) {
      e.preventDefault();
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      const trimmed = redeemKey.trim();
      if (!trimmed) {
        setRedeemNotice({ tone: "error", text: "请先粘贴兑换码" });
        return;
      }
      setRedeemBusy(true);
      setRedeemNotice(null);
      try {
        const res = await redeemSelfApiCode(trimmed, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (res.user) {
          queryClient.setQueryData<SelfApiAccountResponse>(["self-api-account", reqProvider], (prev) => ({
            ok: true,
            authenticated: true,
            user: res.user,
            groups: prev?.groups ?? [],
          }));
        }
        void queryClient.invalidateQueries({ queryKey: ["self-api-account", reqProvider] });
        setRedeemKey("");
        if (res.user) {
          setRedeemNotice({
            tone: "ok",
            text: `已到账 ¥${formatCny(res.creditedCny)}，当前余额 ¥${formatCny(res.user.quotaCny)}`,
          });
        } else {
          setRedeemNotice({
            tone: "ok",
            text: `已到账 ¥${formatCny(res.creditedCny)}，正在同步余额…`,
          });
        }
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setRedeemNotice({ tone: "error", text: errorMessage(err, "兑换失败，请核对兑换码") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setRedeemBusy(false);
        }
      }
    }

    async function handleCreateToken(e: FormEvent) {
      e.preventDefault();
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      const cleanName = tokenName.trim() || "default";
      if (utf8ByteLength(cleanName) > MAX_TOKEN_NAME_UTF8_BYTES) {
        setCreateError("令牌名称不能超过 50 字节");
        return;
      }
      let remainCny: number | undefined;
      if (!unlimitedQuota) {
        const parsed = Number(limitCnyInput);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          setCreateError("限额请输入大于 0 的金额");
          return;
        }
        if (parsed > MAX_LIMIT_CNY) {
          setCreateError(`限额不能超过 ¥${MAX_LIMIT_CNY.toLocaleString("zh-CN")}`);
          return;
        }
        if (Math.round(parsed * effectiveQuotaPerCny) <= 0) {
          const minCny = Math.max(0.01, Math.ceil((1 / effectiveQuotaPerCny) * 100) / 100);
          setCreateError(`当前渠道换算后额度须大于 0，请输入至少 ¥${formatCny(minCny)}`);
          return;
        }
        remainCny = parsed;
      }
      setCreateBusy(true);
      setCreateError("");
      setListNotice(null);
      try {
        const res = await createSelfApiToken(
          {
            name: cleanName,
            group: tokenGroup || undefined,
            unlimitedQuota,
            remainCny,
          },
          reqProvider,
        );
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (Array.isArray(res.tokens)) {
          queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens", reqProvider], {
            ok: true,
            tokens: res.tokens.map((item) => (item.key ? { ...item, key: "" } : item)),
            total: res.total,
          });
        }
        void queryClient.invalidateQueries({ queryKey: ["self-api-tokens", reqProvider] });
        if (res.createdPendingConfirm || !res.createdToken) {
          setNewlyCreated(null);
          setCreatedPendingConfirm(true);
          setCreatedReadScopeDenied(Boolean(res.listReadScopeDenied));
        } else {
          setCreatedPendingConfirm(false);
          setCreatedReadScopeDenied(false);
          setNewlyCreated({ ...res.createdToken, key: "" });
        }
        setTokenName("default");
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setCreateError(errorMessage(err, "创建 Key 失败，请重试"));
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setCreateBusy(false);
        }
      }
    }

    async function handleToggleReveal(token: SelfApiToken) {
      if (revealedKeys[token.id]) {
        setRevealedKeys((prev) => {
          const next = { ...prev };
          delete next[token.id];
          return next;
        });
        return;
      }
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      setRevealingIds((prev) => ({ ...prev, [token.id]: true }));
      setListNotice(null);
      try {
        const res = await revealSelfApiToken(token.id, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        const fullKey = normalizeSelfApiKey(res.key);
        if (!fullKey) {
          setListNotice({ tone: "error", text: "未能获取完整密钥，请稍后重试" });
          return;
        }
        setRevealedKeys((prev) => ({ ...prev, [token.id]: fullKey }));
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "获取完整密钥失败") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setRevealingIds((prev) => {
            if (!(token.id in prev)) return prev;
            const next = { ...prev };
            delete next[token.id];
            return next;
          });
        }
      }
    }

    async function handleCopyTokenKey(token: SelfApiToken, feedbackId: string) {
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      const seq = ++copySeqRef.current;
      const cached = revealedKeys[token.id];
      if (cached) {
        const ok = await copyTextHonestly(cached);
        if (
          activeProviderRef.current !== reqProvider ||
          sessionEpochRef.current !== reqEpoch ||
          copySeqRef.current !== seq
        ) {
          return;
        }
        setCopyFeedback({ id: feedbackId, ok });
        if (!ok) {
          setListNotice({ tone: "error", text: "复制失败，请手动选中已显示的密钥复制" });
        }
        return;
      }

      setRevealingIds((prev) => ({ ...prev, [token.id]: true }));
      setListNotice(null);
      try {
        const res = await revealSelfApiToken(token.id, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        const fullKey = normalizeSelfApiKey(res.key);
        if (!fullKey) {
          if (copySeqRef.current === seq) {
            setCopyFeedback({ id: feedbackId, ok: false });
          }
          setListNotice({ tone: "error", text: "未能获取完整密钥，请稍后重试" });
          return;
        }
        const ok = await copyTextHonestly(fullKey);
        if (
          activeProviderRef.current !== reqProvider ||
          sessionEpochRef.current !== reqEpoch ||
          copySeqRef.current !== seq
        ) {
          return;
        }
        setCopyFeedback({ id: feedbackId, ok });
        if (!ok) {
          setListNotice({ tone: "error", text: "复制失败，请点击显示按钮展开后手动复制" });
        }
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        if (copySeqRef.current === seq) {
          setCopyFeedback({ id: feedbackId, ok: false });
        }
        setListNotice({ tone: "error", text: errorMessage(err, "获取完整密钥失败，无法复制") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setRevealingIds((prev) => {
            if (!(token.id in prev)) return prev;
            const next = { ...prev };
            delete next[token.id];
            return next;
          });
        }
      }
    }

    async function handleConfigureToken(token: SelfApiToken) {
      const cached = revealedKeys[token.id];
      if (cached) {
        onConfigureKey(cached, token.group);
        return;
      }

      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      setRevealingIds((prev) => ({ ...prev, [token.id]: true }));
      setListNotice(null);
      try {
        const res = await revealSelfApiToken(token.id, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        const fullKey = normalizeSelfApiKey(res.key);
        if (!fullKey) {
          setListNotice({ tone: "error", text: "未能获取完整密钥，无法自动填入配端" });
          return;
        }
        onConfigureKey(fullKey, token.group);
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "获取完整密钥失败，无法自动配端") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setRevealingIds((prev) => {
            if (!(token.id in prev)) return prev;
            const next = { ...prev };
            delete next[token.id];
            return next;
          });
        }
      }
    }

    async function handleToggleStatus(token: SelfApiToken) {
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      const nextStatus: 1 | 2 = token.status === 1 ? 2 : 1;
      setBusyTokenIds((prev) => ({ ...prev, [token.id]: "toggle" }));
      setListNotice(null);
      try {
        const res = await updateSelfApiTokenStatus(token.id, nextStatus, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens", reqProvider], (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            ok: true,
            tokens: prev.tokens.map((item) =>
              item.id === res.id ? { ...item, status: res.status } : item,
            ),
          };
        });
        setListNotice({
          tone: "ok",
          text: `已${res.status === 1 ? "启用" : "停用"}「${token.name || "未命名"}」`,
        });
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "更新状态失败") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setBusyTokenIds((prev) => {
            const next = { ...prev };
            delete next[token.id];
            return next;
          });
        }
      }
    }

    async function handleDeleteToken(token: SelfApiToken) {
      const reqProvider = providerSlug;
      const reqEpoch = sessionEpochRef.current;
      setBusyTokenIds((prev) => ({ ...prev, [token.id]: "delete" }));
      setListNotice(null);
      try {
        const res = await deleteSelfApiToken(token.id, reqProvider);
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        queryClient.setQueryData<SelfApiTokensResponse>(["self-api-tokens", reqProvider], (prev) => {
          if (!prev) return prev;
          const nextTokens = prev.tokens.filter((item) => item.id !== res.id);
          const removed = nextTokens.length < prev.tokens.length;
          return {
            ...prev,
            ok: true,
            tokens: nextTokens,
            total:
              prev.total != null
                ? Math.max(nextTokens.length, prev.total - (removed ? 1 : 0))
                : undefined,
          };
        });
        setRevealedKeys((prev) => {
          if (!(res.id in prev)) return prev;
          const next = { ...prev };
          delete next[res.id];
          return next;
        });
        setConfirmDeleteId((cur) => (cur === token.id ? null : cur));
        setNewlyCreated((cur) => (cur?.id === res.id ? null : cur));
        setListNotice({
          tone: "ok",
          text: `已删除「${token.name || "未命名"}」`,
        });
      } catch (err) {
        if (activeProviderRef.current !== reqProvider || sessionEpochRef.current !== reqEpoch) return;
        if (isAuthExpiredError(err)) {
          handleExpiredSession(reqProvider);
          return;
        }
        setListNotice({ tone: "error", text: errorMessage(err, "删除失败") });
      } finally {
        if (activeProviderRef.current === reqProvider && sessionEpochRef.current === reqEpoch) {
          setBusyTokenIds((prev) => {
            const next = { ...prev };
            delete next[token.id];
            return next;
          });
        }
      }
    }

    const tokens = tokensQuery.data?.tokens ?? [];
    const totalTokens = tokensQuery.data?.total;
    const tokenBadgeCount =
      totalTokens != null && totalTokens > tokens.length ? totalTokens : tokens.length;
    const refreshing = accountQuery.isFetching || (authenticated && tokensQuery.isFetching);
    const suggestTokenSwitch =
      loginMode === "password" &&
      (loginErrorCode === "two_factor_required" ||
        loginErrorCode === "turnstile_required" ||
        loginErrorCode === "session_limit_reached" ||
        loginErrorCode === "password_encryption_required");

    return (
      <section
        id="self-api-console"
        ref={rootRef}
        aria-label={`${providerName} 直连控制台`}
        className="scroll-mt-16 border-b border-slate-200 bg-white text-xs tnum dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Single Compact Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/45">
          {authenticated && user ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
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
                已用 <strong className="font-semibold text-slate-700 dark:text-slate-200">¥{formatCny(user.usedCny)}</strong>
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>3 步上手 · {providerName}</span>
              </span>
              <div aria-label="上手步骤" className="flex items-center gap-1.5 text-[11px]">
                <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                  ① 登录
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="text-slate-500 dark:text-slate-400">② 充值</span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="text-slate-500 dark:text-slate-400">③ 建 Key</span>
              </div>
              {accountQuery.isPending && (
                <span className="text-[11px] text-slate-400">同步中…</span>
              )}
            </div>
          )}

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
                  <span>{logoutBusy ? "退出中…" : "退出"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                if (expanded) setRevealedKeys({});
                setExpanded((v) => !v);
              }}
              aria-expanded={expanded}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                expanded
                  ? "border border-slate-200 bg-white text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  : "bg-blue-600 text-white hover:bg-blue-700"
              }`}
            >
              <span>{expanded ? "收起" : "展开控制台"}</span>
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Collapsible Body */}
        {expanded && (
          <>
            {!authenticated ? (
              /* Logged-Out 3-Step Onboarding Strip */
              <div className="grid grid-cols-1 divide-y divide-slate-200/80 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
                {/* Step 1: Login (Active Focus) */}
                <div className="space-y-2.5 px-3.5 py-3 sm:px-4 lg:col-span-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {passwordLoginAllowed ? (
                        <div
                          role="tablist"
                          aria-label="登录方式"
                          className="inline-flex items-center rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800"
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={loginMode === "password"}
                            onClick={() => {
                              setLoginMode("password");
                              setLoginError("");
                              setLoginErrorCode("");
                            }}
                            className={`rounded px-2 py-0.5 font-medium transition-colors ${
                              loginMode === "password"
                                ? "bg-white font-semibold text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                                : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                            }`}
                          >
                            账号密码登录
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={loginMode === "token"}
                            onClick={switchToTokenMode}
                            className={`rounded px-2 py-0.5 font-medium transition-colors ${
                              loginMode === "token"
                                ? "bg-white font-semibold text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                                : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                            }`}
                          >
                            访问令牌直连
                          </button>
                        </div>
                      ) : (
                        <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                          访问令牌直连
                        </span>
                      )}
                      {authHost && (
                        <span
                          title={`登录凭据将发送至 ${authOrigin}`}
                          className="inline-flex max-w-[180px] items-center rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        >
                          <span className="truncate">{authHost}</span>
                        </span>
                      )}
                    </div>

                    {registerUrl && (
                      <a
                        href={registerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        没有账号？去注册
                        <ArrowUpRight className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {passwordEncryptionRequired && (
                    <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      该站已启用加密登录，请使用访问令牌直连
                    </p>
                  )}

                  {accountQuery.data?.sessionExpired && !loginError && (
                    <p role="status" className="text-[11.5px] text-amber-700 dark:text-amber-400">
                      上次登录已失效，请重新登录
                    </p>
                  )}

                  {loginMode === "password" && passwordLoginAllowed ? (
                    <form onSubmit={(e) => void handlePasswordLogin(e)} className="space-y-2.5">
                      <div className={turnstileRequired ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "flex flex-col gap-2 sm:flex-row sm:items-center"}>
                        <input
                          ref={usernameInputRef}
                          type="text"
                          name="username"
                          autoComplete="username"
                          value={username}
                          onChange={(e) => {
                            setUsername(e.target.value);
                            if (loginError) {
                              setLoginError("");
                              setLoginErrorCode("");
                            }
                          }}
                          placeholder={authHost ? `${authHost} 用户名` : "用户名"}
                          aria-label={`${providerName} 用户名`}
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
                              if (loginError) {
                                setLoginError("");
                                setLoginErrorCode("");
                              }
                            }}
                            placeholder="密码"
                            aria-label={`${providerName} 密码`}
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
                        {!turnstileRequired && (
                          <button
                            type="submit"
                            disabled={loginBusy}
                            className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                          >
                            <LogIn className="h-3.5 w-3.5" />
                            <span>{loginBusy ? "登录中…" : "登录"}</span>
                          </button>
                        )}
                      </div>

                      {turnstileUnconfigured && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          未获取到人机验证配置，如登录受阻请改用访问令牌直连
                        </p>
                      )}

                      {turnstileRequired && (
                        <>
                          <TurnstileWidget
                            sitekey={turnstileSiteKey}
                            action="login"
                            resetNonce={turnstileReset}
                            onToken={setTurnstileToken}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={switchToTokenMode}
                              className="text-[11px] font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                            >
                              改用访问令牌直连 →
                            </button>
                            <button
                              type="submit"
                              disabled={loginBusy}
                              className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-blue-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                            >
                              <LogIn className="h-3.5 w-3.5" />
                              <span>{loginBusy ? "登录中…" : "登录"}</span>
                            </button>
                          </div>
                        </>
                      )}
                    </form>
                  ) : (
                    <form onSubmit={(e) => void handleTokenLogin(e)} className="space-y-2">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <div className="relative min-w-0 flex-1">
                          <input
                            ref={accessTokenInputRef}
                            type={showAccessToken ? "text" : "password"}
                            autoComplete="off"
                            value={accessToken}
                            onChange={(e) => {
                              setAccessToken(e.target.value);
                              if (loginError) {
                                setLoginError("");
                                setLoginErrorCode("");
                              }
                            }}
                            placeholder="粘贴访问令牌 (Access Token)"
                            aria-label="访问令牌 (Access Token)"
                            className="h-8 w-full rounded-md border border-slate-200 bg-white pr-8 pl-2.5 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAccessToken((v) => !v)}
                            aria-label={showAccessToken ? "隐藏令牌" : "显示令牌"}
                            className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          >
                            {showAccessToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                        {needPatUserId && (
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={patUserIdInput}
                            onChange={(e) => setPatUserIdInput(e.target.value)}
                            placeholder="用户 ID"
                            aria-label="用户 ID"
                            className="h-8 w-24 rounded-md border border-slate-200 bg-white px-2 text-[16px] text-slate-900 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                        )}
                        <button
                          type="submit"
                          disabled={loginBusy}
                          className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                        >
                          <LogIn className="h-3.5 w-3.5" />
                          <span>{loginBusy ? "连接中…" : "直连账号"}</span>
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        <span>在站内「安全设置 → 访问令牌」创建，免人机验证，支持二步验证。</span>
                        <button
                          type="button"
                          onClick={() => {
                            setNeedPatUserId((v) => {
                              if (v) setPatUserIdInput("");
                              return !v;
                            });
                          }}
                          className="shrink-0 font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                        >
                          {needPatUserId ? "隐藏用户 ID" : "需填用户 ID？"}
                        </button>
                      </div>
                    </form>
                  )}

                  {loginError && (
                    <div role="alert" className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                      <span>{loginError}</span>
                      {suggestTokenSwitch && (
                        <button
                          type="button"
                          onClick={switchToTokenMode}
                          className="font-semibold text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
                        >
                          改用访问令牌直连 →
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Steps 2 & 3: Dynamic Multi-Channel Recharge + Payoff */}
                <div className="flex flex-col divide-y divide-slate-100 lg:col-span-7 dark:divide-slate-800">
                  {rechargeChannels.length > 0 ? (
                    rechargeChannels.map((ch) => (
                      <RechargeChannelRow
                        key={ch.id}
                        channel={ch}
                        copyFeedback={copyFeedback}
                        onCopy={(id, val) => void handleCopy(id, val)}
                        onOpenEnterpriseInquiry={onOpenEnterpriseInquiry}
                      />
                    ))
                  ) : (
                    <div className="flex items-center gap-2 px-3.5 py-2 text-[11.5px] text-slate-600 sm:px-4 dark:text-slate-300">
                      <span className="shrink-0 font-semibold text-slate-900 dark:text-slate-100">② 兑换充值</span>
                      <span className="text-slate-300 dark:text-slate-700">·</span>
                      <span>登录后可在本页粘贴兑换码充值，或前往该站控制台查看余额。</span>
                    </div>
                  )}
                  <div className="mt-auto flex items-center gap-2 bg-slate-50/45 px-3.5 py-2 text-[11.5px] text-slate-600 sm:px-4 dark:bg-slate-950/35 dark:text-slate-300">
                    <span className="shrink-0 font-semibold text-slate-900 dark:text-slate-100">③ 建 Key 配端</span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>登录后本页 1 秒建 sk-... 密钥，并一键写入 Claude Code / Codex / Cursor。</span>
                  </div>
                </div>
              </div>
            ) : (
              /* Logged-In Progressive Disclosure Workbench (2 Clean Tabs) */
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {/* Inline Tab Switcher */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 sm:px-4">
                  <div
                    role="tablist"
                    aria-label="控制台功能切换"
                    className="inline-flex items-center rounded-md bg-slate-100 p-0.5 text-[11.5px] dark:bg-slate-800"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "keys"}
                      onClick={() => setActiveTab("keys")}
                      className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium transition-colors ${
                        activeTab === "keys"
                          ? "bg-white font-semibold text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                      }`}
                    >
                      <span>API 密钥</span>
                      {tokenBadgeCount > 0 && (
                        <span className="rounded bg-blue-50 px-1 text-[10px] font-semibold text-blue-600 dark:bg-blue-950/60 dark:text-blue-300">
                          {tokenBadgeCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "topup"}
                      onClick={() => setActiveTab("topup")}
                      className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium transition-colors ${
                        activeTab === "topup"
                          ? "bg-white font-semibold text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                      }`}
                    >
                      <Gift className="h-3 w-3" />
                      <span>充值与多渠道额度</span>
                    </button>
                  </div>

                  {activeTab === "keys" && listNotice && (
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

                {activeTab === "keys" ? (
                  /* Tab 1: API Keys */
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {/* 1-Row Create Key Form */}
                    <div className="space-y-2.5 px-3.5 py-2.5 sm:px-4">
                      <form onSubmit={(e) => void handleCreateToken(e)} className="flex flex-wrap items-center gap-2">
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
                          className="h-8 w-28 rounded-md border border-slate-200 bg-white px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:w-32 sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />

                        <select
                          aria-label="所属分组"
                          value={tokenGroup}
                          onChange={(e) => setTokenGroup(e.target.value)}
                          className="h-8 max-w-[210px] rounded-md border border-slate-200 bg-white px-2 text-[16px] text-slate-800 focus:border-blue-500 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        >
                          <option value="">
                            {user?.group
                              ? `跟随账号默认分组（${displayGroupLabel(user.group)}）`
                              : "跟随账号默认分组"}
                          </option>
                          {groupOptions.map((g) => {
                            const label = displayGroupLabel(g.name, g.desc);
                            const suffix =
                              g.ratio != null && Number.isFinite(g.ratio) && g.ratio > 0
                                ? ` · ${g.ratio}x`
                                : "";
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
                              max={String(MAX_LIMIT_CNY)}
                              step="0.01"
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
                          <Plus className="h-3.5 w-3.5" />
                          <span>{createBusy ? "生成中…" : "生成 Key"}</span>
                        </button>
                      </form>

                      {createError && (
                        <p role="alert" className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                          {createError}
                        </p>
                      )}

                      {createdPendingConfirm ? (
                        <div
                          role="status"
                          className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-amber-500 bg-amber-50/75 px-3 py-2 dark:bg-amber-950/35"
                        >
                          <span className="text-[11.5px] font-medium text-amber-800 dark:text-amber-300">
                            {createdReadScopeDenied
                              ? "Key 已创建，当前访问令牌缺少列表查看权限，请前往目标站控制台查看"
                              : "Key 已创建，请刷新列表核对"}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {!createdReadScopeDenied && (
                              <button
                                type="button"
                                disabled={refreshing}
                                onClick={() => void handleRefresh()}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-50 disabled:opacity-60 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-300"
                              >
                                <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
                                <span>刷新列表</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setCreatedPendingConfirm(false);
                                setCreatedReadScopeDenied(false);
                              }}
                              aria-label="关闭提示"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : newlyCreated ? (
                        <div
                          role="status"
                          className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-emerald-500 bg-emerald-50/70 px-3 py-2 dark:bg-emerald-950/35"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                              <strong className="font-semibold text-emerald-800 dark:text-emerald-300">
                                已创建「{newlyCreated.name || "default"}」
                              </strong>
                              <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-900/70 dark:text-slate-300">
                                {displayGroupLabel(newlyCreated.group)}
                              </span>
                            </div>
                            <code className="block break-all font-mono text-[11.5px] text-slate-900 select-all dark:text-slate-100">
                              {revealedKeys[newlyCreated.id] || newlyCreated.maskedKey || "sk-••••••••"}
                            </code>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(revealingIds[newlyCreated.id])}
                              onClick={() => void handleCopyTokenKey(newlyCreated, "new-key")}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-50 disabled:opacity-60 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                            >
                              {revealingIds[newlyCreated.id] ? (
                                <span>获取中…</span>
                              ) : copyFeedback?.id === "new-key" ? (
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
                                  <span>复制完整 Key</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(revealingIds[newlyCreated.id])}
                              onClick={() => void handleConfigureToken(newlyCreated)}
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                            >
                              <Terminal className="h-3 w-3" />
                              <span>一键配客户端</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setNewlyCreated(null)}
                              aria-label="关闭提示"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {/* Flat Hairline Key List */}
                    {tokensQuery.isPending ? (
                      <div role="status" className="px-4 py-5 text-center text-[11.5px] text-slate-500 dark:text-slate-400">
                        正在加载密钥列表…
                      </div>
                    ) : tokensQuery.isError ? (
                      <div role="alert" className="flex flex-wrap items-center justify-center gap-2 px-4 py-4 text-[11.5px] text-amber-700 dark:text-amber-400">
                        <span>{errorMessage(tokensQuery.error, "密钥列表加载失败")}</span>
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
                        还没有 API 密钥，点击上方「+ 生成 Key」即可创建。
                      </div>
                    ) : (
                      <>
                        {/* Desktop Table */}
                        <div className="hidden overflow-x-auto md:block">
                          <table className="w-full min-w-[740px] text-left text-[11.5px]">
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
                                const revealedKey = revealedKeys[token.id] || "";
                                const revealed = Boolean(revealedKey);
                                const isRevealing = Boolean(revealingIds[token.id]);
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
                                        <div className="text-[10.5px] text-slate-400">{createdLabel}</div>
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
                                      <div className={revealed ? "flex flex-wrap items-start gap-1.5" : "flex items-center gap-1.5"}>
                                        <code
                                          className={
                                            revealed
                                              ? "min-w-0 break-all font-mono text-[11px] text-slate-900 select-all dark:text-slate-100"
                                              : "max-w-[200px] truncate font-mono text-[11px] text-slate-700 dark:text-slate-200"
                                          }
                                        >
                                          {revealed ? revealedKey : token.maskedKey || "sk-••••••••"}
                                        </code>
                                        <button
                                          type="button"
                                          disabled={isRevealing}
                                          onClick={() => void handleToggleReveal(token)}
                                          aria-label={revealed ? "隐藏密钥" : "显示完整密钥"}
                                          title={revealed ? "隐藏密钥" : "显示完整密钥"}
                                          className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-55 dark:hover:text-slate-200"
                                        >
                                          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isRevealing}
                                          onClick={() => void handleCopyTokenKey(token, copyId)}
                                          aria-label="复制密钥"
                                          className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-blue-600 disabled:opacity-55 dark:text-slate-300 dark:hover:bg-slate-800"
                                        >
                                          {isRevealing ? (
                                            <span>…</span>
                                          ) : copyFeedback?.id === copyId ? (
                                            <span
                                              role="status"
                                              className={
                                                copyFeedback.ok
                                                  ? "text-emerald-700 dark:text-emerald-400"
                                                  : "text-rose-600 dark:text-rose-400"
                                              }
                                            >
                                              {copyFeedback.ok ? "已复制" : "复制失败"}
                                            </span>
                                          ) : (
                                            <>
                                              <Copy className="h-3 w-3" />
                                              <span>复制</span>
                                            </>
                                          )}
                                        </button>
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
                                          disabled={isRevealing}
                                          onClick={() => void handleConfigureToken(token)}
                                          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                                        >
                                          <Terminal className="h-3 w-3" />
                                          <span>{isRevealing ? "…" : "配端"}</span>
                                        </button>
                                        {(token.status === 1 || token.status === 2) && (
                                          <button
                                            type="button"
                                            disabled={Boolean(busyKind)}
                                            onClick={() => void handleToggleStatus(token)}
                                            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-55 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                          >
                                            {busyKind === "toggle" ? "…" : token.status === 1 ? "停用" : "启用"}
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
                                              {busyKind === "delete" ? "删除中…" : "确认"}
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
                            const revealedKey = revealedKeys[token.id] || "";
                            const revealed = Boolean(revealedKey);
                            const isRevealing = Boolean(revealingIds[token.id]);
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

                                <div className={revealed ? "flex flex-col gap-1.5" : "flex items-center justify-between gap-2"}>
                                  <code
                                    className={
                                      revealed
                                        ? "break-all font-mono text-[11px] text-slate-900 select-all dark:text-slate-100"
                                        : "min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700 dark:text-slate-200"
                                    }
                                  >
                                    {revealed ? revealedKey : token.maskedKey || "sk-••••••••"}
                                  </code>
                                  <div className="flex shrink-0 items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isRevealing}
                                      onClick={() => void handleToggleReveal(token)}
                                      aria-label={revealed ? "隐藏密钥" : "显示完整密钥"}
                                      className="rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-55 dark:hover:text-slate-200"
                                    >
                                      {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isRevealing}
                                      onClick={() => void handleCopyTokenKey(token, copyId)}
                                      className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 disabled:opacity-55 dark:border-slate-700 dark:text-slate-200"
                                    >
                                      {isRevealing ? (
                                        <span>…</span>
                                      ) : copyFeedback?.id === copyId ? (
                                        <span
                                          role="status"
                                          className={
                                            copyFeedback.ok
                                              ? "text-emerald-700 dark:text-emerald-400"
                                              : "text-rose-600 dark:text-rose-400"
                                          }
                                        >
                                          {copyFeedback.ok ? "已复制" : "复制失败"}
                                        </span>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" />
                                          <span>复制</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {token.unlimitedQuota ? "不限额" : `剩 ¥${formatCny(token.remainCny)}`} · 已用 ¥{formatCny(token.usedCny)}
                                  </span>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isRevealing}
                                      onClick={() => void handleConfigureToken(token)}
                                      className="inline-flex min-h-[30px] items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white disabled:opacity-60"
                                    >
                                      <Terminal className="h-3 w-3" />
                                      <span>{isRevealing ? "…" : "配端"}</span>
                                    </button>
                                    {(token.status === 1 || token.status === 2) && (
                                      <button
                                        type="button"
                                        disabled={Boolean(busyKind)}
                                        onClick={() => void handleToggleStatus(token)}
                                        className="inline-flex min-h-[30px] items-center rounded-md border border-slate-200 px-2 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                                      >
                                        {busyKind === "toggle" ? "…" : token.status === 1 ? "停用" : "启用"}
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
                                          {busyKind === "delete" ? "删除中…" : "确认"}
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

                        {totalTokens != null && totalTokens > tokens.length && (
                          <div className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                            当前显示前 {tokens.length} 把（共 {totalTokens} 把密钥）
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  /* Tab 2: Topup & Multi-Channel Recharge */
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
                      <form onSubmit={(e) => void handleRedeem(e)} className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={redeemKey}
                          onChange={(e) => {
                            setRedeemKey(e.target.value);
                            if (redeemNotice) setRedeemNotice(null);
                          }}
                          placeholder="粘贴兑换码或试跑码"
                          aria-label="输入兑换码"
                          className="h-8 min-w-[200px] flex-1 rounded-md border border-slate-200 bg-white px-2.5 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:max-w-md sm:text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <button
                          type="submit"
                          disabled={redeemBusy || !redeemKey.trim()}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-55"
                        >
                          <span>{redeemBusy ? "兑换中…" : "立即到账"}</span>
                        </button>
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

                    {rechargeChannels.map((ch) => (
                      <RechargeChannelRow
                        key={ch.id}
                        channel={ch}
                        copyFeedback={copyFeedback}
                        onCopy={(id, val) => void handleCopy(id, val)}
                        onOpenEnterpriseInquiry={onOpenEnterpriseInquiry}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
    );
  },
);
