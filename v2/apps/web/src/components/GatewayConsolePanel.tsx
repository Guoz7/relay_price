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
  Activity,
  AlertCircle,
  ArrowUpRight,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Gift,
  KeyRound,
  LogIn,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import {
  copyTextHonestly,
  createGatewayKey,
  deleteGatewayKey,
  fetchGatewayAccount,
  fetchGatewayFreeQuota,
  fetchGatewayKeys,
  fetchGatewayPayOrders,
  fetchGatewayUsage,
  GatewayApiError,
  normalizeRoutingProfile,
  parseGatewayTimestamp,
  redeemGatewayCode,
  safeHttpsUrl,
  tokenScopeTag,
  updateGatewayKey,
  type GatewayCatalogResponse,
  type GatewayKeyItem,
  type GatewayLedgerItem,
  type GatewayPayChannel,
  type GatewayPaymentOrder,
  type GatewayPayOrderStatus,
  type GatewayRoutingProfile,
  type GatewayUsageLog,
} from "../lib/gatewayClient";
import { appStore, useAppStore } from "../lib/store";
import {
  GatewayRechargeModal,
  type RechargeModalTab,
} from "./GatewayRechargeModal";

export type ConsoleTab = "keys" | "recharge" | "usage";

export interface GatewayConsoleHandle {
  focusPanel: (tab?: ConsoleTab) => void;
  openRecharge: (tab?: RechargeModalTab, orderNo?: string | null) => void;
}

interface GatewayConsolePanelProps {
  catalog?: GatewayCatalogResponse;
  baseUrl: string;
  brandName: string;
  onCreatedKeyChange?: (apiKey: string | null) => void;
  onWalletBalanceChange?: (balanceCny: number | null) => void;
  onConfigureKey: (apiKey: string) => void;
  onOpenEnterpriseInquiry: () => void;
}

type NoticeState = {
  tone: "ok" | "error";
  text: string;
  scope: string;
} | null;

interface EphemeralCreatedKey {
  id: number;
  apiKey: string;
  name: string;
  keyPrefix: string;
  scope: string;
}

const DEFAULT_SUPPORT_QQ = "547366488";
const MAX_KEY_NAME_UTF8_BYTES = 50;
const MAX_LIMIT_CNY = 1_000_000;
const MAX_PRICE_MULTIPLIER = 20;

const CREATE_ROUTING_OPTIONS: ReadonlyArray<{
  value: "balanced" | "verified" | "economy";
  label: string;
  hint: string;
}> = [
  { value: "balanced", label: "均衡稳健", hint: "兼顾速度、质量与成本" },
  { value: "verified", label: "品质保真", hint: "优先高一致与稳定回复" },
  { value: "economy", label: "性价比优先", hint: "优先更低按量单价" },
];

const ROUTING_SHORT_LABEL: Record<GatewayRoutingProfile, string> = {
  balanced: "均衡",
  verified: "保真",
  economy: "省钱",
  stable: "稳态",
  fast: "极速",
};

const ROUTING_FULL_LABEL: Record<GatewayRoutingProfile, string> = {
  balanced: "均衡稳健",
  verified: "品质保真",
  economy: "性价比优先",
  stable: "稳态优先",
  fast: "极速响应",
};

const ROUTING_PILL_CLASS: Record<GatewayRoutingProfile, string> = {
  balanced:
    "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200",
  verified:
    "border-blue-200 bg-blue-50/75 text-blue-700 hover:border-blue-300 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300",
  economy:
    "border-emerald-200 bg-emerald-50/75 text-emerald-700 hover:border-emerald-300 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300",
  stable:
    "border-indigo-200 bg-indigo-50/75 text-indigo-700 hover:border-indigo-300 dark:border-indigo-800/80 dark:bg-indigo-950/50 dark:text-indigo-300",
  fast:
    "border-amber-200 bg-amber-50/75 text-amber-700 hover:border-amber-300 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300",
};

const PRICE_GUARD_PRESETS = [0.5, 0.8, 1] as const;

function formatMultiplier(val: number): string {
  return Number(val.toFixed(2)).toString();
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

function formatCny(value: number): string {
  if (!Number.isFinite(value)) return "0.00";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) {
    return value.toFixed(4);
  }
  return value.toFixed(2);
}

function formatCostCny(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0.00";
  const abs = Math.abs(value);
  if (abs < 0.0001) return "<0.0001";
  if (abs < 0.01) return value.toFixed(4);
  return value.toFixed(2);
}

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function formatShortTime(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = parseGatewayTimestamp(raw);
  if (!d) return raw;
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return sameYear ? `${mm}-${dd} ${hh}:${min}` : `${d.getFullYear()}-${mm}-${dd} ${hh}:${min}`;
}

function formatLedgerKind(kind: string): string {
  const k = (kind || "").trim().toLowerCase();
  if (k === "redeem" || k === "code_redeem" || k === "voucher") return "兑换码充值";
  if (k === "online_pay" || k === "recharge" || k === "topup" || k === "deposit") return "在线充值";
  if (k === "admin_credit" || k === "manual_credit" || k === "manual") return "人工入账";
  if (k === "admin_debit") return "人工扣减";
  if (k === "usage_refund" || k === "refund") return "失败退款";
  if (k === "usage_settle" || k === "usage" || k === "deduct" || k === "charge") return "调用扣费";
  if (k === "usage_hold") return "预扣冻结";
  return "余额变动";
}

function formatPayChannel(channel: GatewayPayChannel): string {
  if (channel === "alipay") return "支付宝";
  if (channel === "wxpay") return "微信支付";
  if (channel === "card") return "充值码";
  return "在线支付";
}

function formatPayOrderStatus(status: GatewayPayOrderStatus): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case "paid":
      return {
        label: "已到账",
        badgeClass: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      };
    case "pending":
      return {
        label: "待支付",
        badgeClass: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
      };
    case "expired":
      return {
        label: "已过期",
        badgeClass: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
      };
    case "closed":
      return {
        label: "已关闭",
        badgeClass: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
      };
    case "failed":
    default:
      return {
        label: "失败",
        badgeClass: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
      };
  }
}

function formatUsageErrorLabel(errorCode: string | null | undefined, httpStatus: number): string | null {
  const code = (errorCode || "").trim().toLowerCase();
  if (!code && httpStatus < 400) return null;
  if (code.includes("free_quota_exhausted")) return "免费额度已用完";
  if (code.includes("price_guard_triggered")) return "触发限价保护";
  if (code.includes("insufficient_balance") || code.includes("balance")) return "余额不足";
  if (code.includes("quota") || code.includes("limit_exceeded") || code.includes("key_limit")) return "密钥限额已用完";
  if (
    code.includes("model_not_found") ||
    code.includes("model_unavailable") ||
    code.includes("unsupported_model") ||
    code.includes("model_not_allowed")
  ) {
    return "模型不可用";
  }
  if (
    code.includes("upstream") ||
    code.includes("rate_limit") ||
    code.includes("timeout") ||
    code.includes("overloaded") ||
    httpStatus === 429 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504
  ) {
    return "上游繁忙，未扣费";
  }
  if (code.includes("invalid") || code.includes("bad_request") || code.includes("param") || httpStatus === 400) {
    return "请求参数错误";
  }
  return "调用失败";
}

function errMessage(err: unknown, fallback: string): string {
  if (err instanceof GatewayApiError) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

export const GatewayConsolePanel = forwardRef<GatewayConsoleHandle, GatewayConsolePanelProps>(
  function GatewayConsolePanel(
    {
      catalog,
      baseUrl,
      brandName,
      onCreatedKeyChange,
      onWalletBalanceChange,
      onConfigureKey,
      onOpenEnterpriseInquiry,
    },
    ref,
  ) {
    const qc = useQueryClient();
    const { authToken, authUser } = useAppStore();
    const signedIn = Boolean(authToken);

    const containerRef = useRef<HTMLElement>(null);
    const keyNameInputRef = useRef<HTMLInputElement>(null);
    const redeemInputRef = useRef<HTMLInputElement>(null);
    const mountedRef = useRef(true);
    const authTokenRef = useRef<string | null>(authToken);
    authTokenRef.current = authToken;
    const onCreatedKeyChangeRef = useRef(onCreatedKeyChange);
    onCreatedKeyChangeRef.current = onCreatedKeyChange;
    const onWalletBalanceChangeRef = useRef(onWalletBalanceChange);
    onWalletBalanceChangeRef.current = onWalletBalanceChange;

    const sessionScope = tokenScopeTag(authToken);
    const sessionScopeRef = useRef(sessionScope);
    sessionScopeRef.current = sessionScope;
    const prevAuthTokenRef = useRef<string | null>(authToken);
    const isSwitchingAuth = prevAuthTokenRef.current !== authToken;

    const [expanded, setExpanded] = useState(true);
    const [activeTab, setActiveTab] = useState<ConsoleTab>("keys");
    const [notice, setNotice] = useState<NoticeState>(null);

    // Ephemeral one-time created key (strictly local memory, never cached in React Query or storage)
    const [createdKey, setCreatedKey] = useState<EphemeralCreatedKey | null>(null);
    const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
    const copyTimerRef = useRef<number | undefined>(undefined);

    // Create key form state
    const [keyName, setKeyName] = useState("");
    const [unlimitedQuota, setUnlimitedQuota] = useState(true);
    const [quotaLimitInput, setQuotaLimitInput] = useState("");
    const [routingProfile, setRoutingProfile] = useState<"balanced" | "verified" | "economy">("balanced");
    const [advancedKeyOptsOpen, setAdvancedKeyOptsOpen] = useState(false);
    const [maxPriceMultiplierInput, setMaxPriceMultiplierInput] = useState("");
    const [creatingKey, setCreatingKey] = useState(false);

    // Key row mutation states
    const [busyKeyId, setBusyKeyId] = useState<number | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

    // Redeem form state
    const [redeemCode, setRedeemCode] = useState("");
    const [redeeming, setRedeeming] = useState(false);

    // Recharge modal state
    const [rechargeModalOpen, setRechargeModalOpen] = useState(false);
    const [rechargeModalTab, setRechargeModalTab] = useState<RechargeModalTab>("online");
    const [rechargeModalOrderNo, setRechargeModalOrderNo] = useState<string | null>(null);
    const [rechargeModalOrder, setRechargeModalOrder] = useState<GatewayPaymentOrder | null>(null);

    const supportQq = (catalog?.rechargeNotice?.supportQq || DEFAULT_SUPPORT_QQ).trim();
    const cardShopUrl = safeHttpsUrl(catalog?.rechargeNotice?.cardShopUrl);
    const onlinePayAvailable = Boolean(catalog?.rechargeNotice?.onlinePayAvailable);
    const multiChannelActive = catalog?.multiChannelActive === true;
    const freeCampaign = catalog?.freeCampaign ?? null;
    const defaultRechargeTab: RechargeModalTab =
      !onlinePayAvailable && Boolean(cardShopUrl) ? "code" : "online";
    const defaultRechargeTabRef = useRef<RechargeModalTab>(defaultRechargeTab);
    defaultRechargeTabRef.current = defaultRechargeTab;

    const authExpiredRef = useRef(false);

    const openRechargeModal = (
      tab?: RechargeModalTab,
      orderNo?: string | null,
      order?: GatewayPaymentOrder | null,
    ) => {
      if (!authTokenRef.current || authExpiredRef.current) {
        appStore.setAuthModalOpen(true);
        return;
      }
      const resolvedTab: RechargeModalTab =
        orderNo || order ? "online" : tab ?? defaultRechargeTabRef.current;
      setRechargeModalTab(resolvedTab);
      setRechargeModalOrderNo(orderNo ?? order?.orderNo ?? null);
      setRechargeModalOrder(order ?? null);
      setRechargeModalOpen(true);
    };

    // Clear all ephemeral state & stale React Query caches on account switch or logout
    useEffect(() => {
      if (prevAuthTokenRef.current !== authToken) {
        prevAuthTokenRef.current = authToken;
        qc.removeQueries({
          predicate: (q) =>
            Array.isArray(q.queryKey) &&
            q.queryKey[0] === "gateway-console" &&
            q.queryKey[2] !== sessionScope,
        });
        window.clearTimeout(copyTimerRef.current);
        setCopiedTarget(null);
        setCreatingKey(false);
        setRedeeming(false);
        setCreatedKey(null);
        onCreatedKeyChangeRef.current?.(null);
        setNotice(null);
        setConfirmDeleteId(null);
        setBusyKeyId(null);
        setRedeemCode("");
        setKeyName("");
        setQuotaLimitInput("");
        setUnlimitedQuota(true);
        setRoutingProfile("balanced");
        setAdvancedKeyOptsOpen(false);
        setMaxPriceMultiplierInput("");
        setRechargeModalOpen(false);
        setRechargeModalOrderNo(null);
        setRechargeModalOrder(null);
      }
    }, [authToken, sessionScope, qc]);

    // Cleanup on unmount
    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        window.clearTimeout(copyTimerRef.current);
        onCreatedKeyChangeRef.current?.(null);
        onWalletBalanceChangeRef.current?.(null);
      };
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focusPanel(tab?: ConsoleTab) {
          if (!authTokenRef.current) {
            appStore.setAuthModalOpen(true);
            return;
          }
          setExpanded(true);
          if (tab) setActiveTab(tab);
          containerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          window.setTimeout(() => {
            if (!mountedRef.current) return;
            if ((tab ?? activeTab) === "recharge") {
              redeemInputRef.current?.focus();
            } else if ((tab ?? activeTab) === "keys") {
              keyNameInputRef.current?.focus();
            }
          }, 120);
        },
        openRecharge(tab?: RechargeModalTab, orderNo?: string | null) {
          openRechargeModal(tab, orderNo ?? null, null);
        },
      }),
      [activeTab],
    );

    const accountQ = useQuery({
      queryKey: ["gateway-console", "account", sessionScope],
      queryFn: () => fetchGatewayAccount(authToken),
      enabled: signedIn,
      staleTime: 15_000,
      retry: false,
    });

    const freeQuotaQ = useQuery({
      queryKey: ["gateway-console", "free-quota", sessionScope],
      queryFn: () => fetchGatewayFreeQuota(authToken),
      enabled: signedIn && Boolean(freeCampaign),
      staleTime: 20_000,
      retry: false,
    });

    const keysQ = useQuery({
      queryKey: ["gateway-console", "keys", sessionScope],
      queryFn: () => fetchGatewayKeys(authToken),
      enabled: signedIn && expanded,
      staleTime: 15_000,
      retry: false,
    });

    const usageQ = useQuery({
      queryKey: ["gateway-console", "usage", sessionScope],
      queryFn: () => fetchGatewayUsage(authToken),
      enabled: signedIn && expanded && (activeTab === "usage" || activeTab === "recharge"),
      staleTime: 15_000,
      retry: false,
    });

    const payOrdersQ = useQuery({
      queryKey: ["gateway-console", "pay-orders", sessionScope],
      queryFn: () => fetchGatewayPayOrders(authToken),
      enabled: signedIn && expanded && activeTab === "recharge",
      staleTime: 15_000,
      retry: false,
    });

    const authExpired =
      signedIn &&
      ((accountQ.error instanceof GatewayApiError && accountQ.error.status === 401) ||
        (keysQ.error instanceof GatewayApiError && keysQ.error.status === 401) ||
        (payOrdersQ.error instanceof GatewayApiError && payOrdersQ.error.status === 401));
    authExpiredRef.current = authExpired;

    const wallet = accountQ.data?.wallet;
    const reportedWalletBalance =
      signedIn && !isSwitchingAuth && !authExpired && wallet && Number.isFinite(wallet.balanceCny)
        ? wallet.balanceCny
        : null;

    useEffect(() => {
      onWalletBalanceChangeRef.current?.(reportedWalletBalance);
    }, [reportedWalletBalance]);
    const displayUser = accountQ.data?.username || authUser?.username || "当前账号";
    const keys: GatewayKeyItem[] = keysQ.data?.keys ?? [];
    const logs: GatewayUsageLog[] = usageQ.data?.logs ?? [];
    const ledger: GatewayLedgerItem[] = usageQ.data?.ledger ?? [];
    const payOrders: GatewayPaymentOrder[] = payOrdersQ.data?.orders ?? [];
    const walletFrozen = wallet?.status === "frozen";

    const visibleNotice = !isSwitchingAuth && notice && notice.scope === sessionScope ? notice : null;
    const visibleCreatedKey =
      !isSwitchingAuth && createdKey && createdKey.scope === sessionScope ? createdKey : null;
    const effectiveCreatingKey = !isSwitchingAuth && creatingKey;
    const effectiveRedeeming = !isSwitchingAuth && redeeming;

    const isRefreshing =
      accountQ.isFetching ||
      (expanded && keysQ.isFetching) ||
      (expanded && (activeTab === "usage" || activeTab === "recharge") && usageQ.isFetching) ||
      (expanded && activeTab === "recharge" && payOrdersQ.isFetching);

    const isStillSameSession = (tokenAtStart: string | null, scopeAtStart: string) =>
      mountedRef.current &&
      authTokenRef.current === tokenAtStart &&
      sessionScopeRef.current === scopeAtStart;

    const handleCopy = async (id: string, value: string, failText = "复制失败，请手动选中复制") => {
      const scopeAtStart = sessionScopeRef.current;
      window.clearTimeout(copyTimerRef.current);
      const ok = await copyTextHonestly(value);
      if (!mountedRef.current || sessionScopeRef.current !== scopeAtStart) return;
      if (ok) {
        setCopiedTarget(id);
        copyTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setCopiedTarget(null);
        }, 2000);
      } else {
        setCopiedTarget(null);
        setNotice({ tone: "error", text: failText, scope: scopeAtStart });
      }
    };

    const handleRefreshAll = () => {
      if (!signedIn) return;
      setNotice(null);
      void accountQ.refetch();
      void qc.invalidateQueries({ queryKey: ["gateway-console", "free-quota", sessionScope] });
      if (expanded) {
        void keysQ.refetch();
        if (activeTab === "usage" || activeTab === "recharge") {
          void usageQ.refetch();
        }
        if (activeTab === "recharge") {
          void payOrdersQ.refetch();
        }
      }
    };

    const dismissCreatedKey = () => {
      setCreatedKey(null);
      onCreatedKeyChangeRef.current?.(null);
    };

    const handleCreateKey = async (e: FormEvent) => {
      e.preventDefault();
      if (!authToken || effectiveCreatingKey) return;
      const tokenAtStart = authToken;
      const scopeAtStart = sessionScopeRef.current;

      const finalName = keyName.trim() || "默认密钥";
      if (utf8ByteLength(finalName) > MAX_KEY_NAME_UTF8_BYTES) {
        setNotice({
          tone: "error",
          text: `密钥名称不能超过 ${MAX_KEY_NAME_UTF8_BYTES} 字节`,
          scope: scopeAtStart,
        });
        return;
      }

      let quotaLimitCny: number | undefined;
      if (!unlimitedQuota) {
        const parsed = Number(quotaLimitInput);
        if (!Number.isFinite(parsed) || parsed < 0.01 || parsed > MAX_LIMIT_CNY) {
          setNotice({
            tone: "error",
            text: "限额需在 ¥0.01 至 ¥1,000,000 之间",
            scope: scopeAtStart,
          });
          return;
        }
        quotaLimitCny = Math.round(parsed * 100) / 100;
      }

      let maxPriceMultiplier: number | null | undefined;
      const trimmedMult = maxPriceMultiplierInput.trim();
      if (trimmedMult) {
        const parsedMult = Number(trimmedMult);
        if (!Number.isFinite(parsedMult) || parsedMult < 0.05 || parsedMult > MAX_PRICE_MULTIPLIER) {
          setNotice({
            tone: "error",
            text: `限价保护倍数需在 0.05 至 ${MAX_PRICE_MULTIPLIER} 倍之间`,
            scope: scopeAtStart,
          });
          return;
        }
        maxPriceMultiplier = Math.round(parsedMult * 100) / 100;
      }

      setCreatingKey(true);
      setNotice(null);
      try {
        const res = await createGatewayKey(
          {
            name: finalName,
            unlimitedQuota,
            quotaLimitCny,
            routingProfile,
            ...(maxPriceMultiplier != null ? { maxPriceMultiplier } : {}),
          },
          tokenAtStart,
        );
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;

        // Keep full apiKey strictly in ephemeral local state — never in React Query cache
        setCreatedKey({
          id: res.key.id,
          apiKey: res.apiKey,
          name: res.key.name,
          keyPrefix: res.key.keyPrefix,
          scope: scopeAtStart,
        });
        onCreatedKeyChangeRef.current?.(res.apiKey);
        setKeyName("");
        setQuotaLimitInput("");
        setUnlimitedQuota(true);
        setRoutingProfile("balanced");
        setAdvancedKeyOptsOpen(false);
        setMaxPriceMultiplierInput("");
        setConfirmDeleteId(null);

        // Update cached key list with sanitized metadata only (res.key has prefix only)
        qc.setQueryData<{ ok: true; keys: GatewayKeyItem[] }>(
          ["gateway-console", "keys", scopeAtStart],
          (prev) => {
            const existing = prev?.keys ?? [];
            const next = [res.key, ...existing.filter((item) => item.id !== res.key.id)];
            return { ok: true, keys: next };
          },
        );
        void qc.invalidateQueries({ queryKey: ["gateway-console", "keys", scopeAtStart] });
        void qc.invalidateQueries({ queryKey: ["gateway-console", "free-quota", scopeAtStart] });
      } catch (err) {
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setNotice({
          tone: "error",
          text: errMessage(err, "创建密钥失败，请稍后重试"),
          scope: scopeAtStart,
        });
      } finally {
        if (isStillSameSession(tokenAtStart, scopeAtStart)) {
          setCreatingKey(false);
        }
      }
    };

    const handleToggleKeyStatus = async (item: GatewayKeyItem) => {
      if (!authToken || busyKeyId != null) return;
      const tokenAtStart = authToken;
      const scopeAtStart = sessionScopeRef.current;
      const nextStatus: "active" | "disabled" = item.status === "active" ? "disabled" : "active";

      setBusyKeyId(item.id);
      setNotice(null);
      try {
        const res = await updateGatewayKey(item.id, { status: nextStatus }, tokenAtStart);
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        qc.setQueryData<{ ok: true; keys: GatewayKeyItem[] }>(
          ["gateway-console", "keys", scopeAtStart],
          (prev) => {
            if (!prev) return prev;
            return {
              ok: true,
              keys: prev.keys.map((k) => (k.id === item.id ? res.key : k)),
            };
          },
        );
        setNotice({
          tone: "ok",
          text: `密钥「${item.name}」已${nextStatus === "active" ? "启用" : "停用"}`,
          scope: scopeAtStart,
        });
        void qc.invalidateQueries({ queryKey: ["gateway-console", "free-quota", scopeAtStart] });
      } catch (err) {
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setNotice({
          tone: "error",
          text: errMessage(err, "更新密钥状态失败"),
          scope: scopeAtStart,
        });
      } finally {
        if (isStillSameSession(tokenAtStart, scopeAtStart)) {
          setBusyKeyId(null);
        }
      }
    };

    const handleChangeKeyRouting = async (
      item: GatewayKeyItem,
      nextProfile: GatewayRoutingProfile,
    ) => {
      if (!authToken || busyKeyId != null) return;
      if (normalizeRoutingProfile(item.routingProfile) === nextProfile) return;
      const tokenAtStart = authToken;
      const scopeAtStart = sessionScopeRef.current;

      setBusyKeyId(item.id);
      setNotice(null);
      try {
        const res = await updateGatewayKey(item.id, { routingProfile: nextProfile }, tokenAtStart);
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        qc.setQueryData<{ ok: true; keys: GatewayKeyItem[] }>(
          ["gateway-console", "keys", scopeAtStart],
          (prev) => {
            if (!prev) return prev;
            return {
              ok: true,
              keys: prev.keys.map((k) => (k.id === item.id ? res.key : k)),
            };
          },
        );
        setNotice({
          tone: "ok",
          text: `密钥「${item.name}」路线偏好已切换为${ROUTING_FULL_LABEL[nextProfile]}`,
          scope: scopeAtStart,
        });
      } catch (err) {
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setNotice({
          tone: "error",
          text: errMessage(err, "更新路线偏好失败"),
          scope: scopeAtStart,
        });
      } finally {
        if (isStillSameSession(tokenAtStart, scopeAtStart)) {
          setBusyKeyId(null);
        }
      }
    };

    const handleDeleteKey = async (item: GatewayKeyItem) => {
      if (!authToken || busyKeyId != null) return;
      const tokenAtStart = authToken;
      const scopeAtStart = sessionScopeRef.current;

      setBusyKeyId(item.id);
      setNotice(null);
      try {
        await deleteGatewayKey(item.id, tokenAtStart);
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setConfirmDeleteId(null);
        if (createdKey && createdKey.id === item.id) {
          dismissCreatedKey();
        }
        qc.setQueryData<{ ok: true; keys: GatewayKeyItem[] }>(
          ["gateway-console", "keys", scopeAtStart],
          (prev) => {
            if (!prev) return prev;
            return {
              ok: true,
              keys: prev.keys.filter((k) => k.id !== item.id),
            };
          },
        );
        setNotice({
          tone: "ok",
          text: `已删除密钥「${item.name}」`,
          scope: scopeAtStart,
        });
        void qc.invalidateQueries({ queryKey: ["gateway-console", "free-quota", scopeAtStart] });
      } catch (err) {
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setNotice({
          tone: "error",
          text: errMessage(err, "删除密钥失败"),
          scope: scopeAtStart,
        });
      } finally {
        if (isStillSameSession(tokenAtStart, scopeAtStart)) {
          setBusyKeyId(null);
        }
      }
    };

    const handleRedeem = async (e: FormEvent) => {
      e.preventDefault();
      if (!authToken || effectiveRedeeming) return;
      const cleanCode = redeemCode.trim();
      const scopeAtStart = sessionScopeRef.current;
      if (!cleanCode) {
        setNotice({ tone: "error", text: "请先粘贴充值码", scope: scopeAtStart });
        return;
      }
      const tokenAtStart = authToken;

      setRedeeming(true);
      setNotice(null);
      try {
        const res = await redeemGatewayCode(cleanCode, tokenAtStart);
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setRedeemCode("");
        const hint = res.codeHint ? `（${res.codeHint}）` : "";
        setNotice({
          tone: "ok",
          text: `充值成功${hint}：到账 ¥${formatCny(res.creditedCny)}，当前余额 ¥${formatCny(res.balanceCny)}`,
          scope: scopeAtStart,
        });
        void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
        void qc.invalidateQueries({ queryKey: ["gateway-console", "usage", scopeAtStart] });
      } catch (err) {
        if (!isStillSameSession(tokenAtStart, scopeAtStart)) return;
        setNotice({
          tone: "error",
          text: errMessage(err, "充值码兑换失败，请核对后重试"),
          scope: scopeAtStart,
        });
      } finally {
        if (isStillSameSession(tokenAtStart, scopeAtStart)) {
          setRedeeming(false);
        }
      }
    };

    const recentLedger = useMemo(() => ledger.slice(0, 20), [ledger]);
    const recentLogs = useMemo(() => logs.slice(0, 50), [logs]);

    // Logged-out view: ONE unmistakable focus on free entitlement + single primary login CTA
    if (!signedIn) {
      return (
        <section
          ref={containerRef}
          aria-label="控制台入口"
          className="border-b border-slate-200 bg-emerald-50/35 px-3.5 py-4 sm:px-5 dark:border-slate-800 dark:bg-emerald-950/20"
        >
          <div className="flex flex-wrap items-center justify-between gap-3.5">
            <div className="min-w-0">
              {freeCampaign ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                    <span className="text-[15px] font-bold tracking-tight text-slate-900 tnum dark:text-white">
                      每天免费{" "}
                      <span className="font-mono text-emerald-600 dark:text-emerald-400">
                        {freeCampaign.dailyCalls} 次
                      </span>{" "}
                      {freeCampaign.modelDisplayName}
                    </span>
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      免充值直接用
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] text-slate-600 dark:text-slate-300">
                    登录后免费生成 API Key 即可调用；同一把 Key 充值后通用 Claude / GPT 等全部主力模型
                  </p>
                </>
              ) : (
                <>
                  <div className="text-[14.5px] font-semibold text-slate-900 dark:text-white">
                    登录生成 API Key，人民币 1:1 按量调用全站主力模型
                  </div>
                  <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
                    已有中转雷达账号免登复用 · 余额永久有效
                  </p>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>{freeCampaign ? `登录领 ${freeCampaign.dailyCalls} 次免费额度` : "登录 / 注册开始使用"}</span>
            </button>
          </div>
        </section>
      );
    }

    const activeFreeCampaign =
      freeQuotaQ.isSuccess && freeQuotaQ.data.campaign === null
        ? null
        : freeQuotaQ.data?.campaign ?? freeCampaign;
    const freeRemaining = freeQuotaQ.data?.dailyCallsRemaining;
    const freeBonusTokens = freeQuotaQ.data?.bonusTokensRemaining ?? 0;
    const freeDepleted = freeRemaining === 0;
    const showFreeEntitlement =
      Boolean(activeFreeCampaign) &&
      !(freeQuotaQ.error instanceof GatewayApiError && freeQuotaQ.error.status === 401);

    const advancedSummaryParts: string[] = [];
    if (!unlimitedQuota && quotaLimitInput.trim()) {
      advancedSummaryParts.push(`限额 ¥${quotaLimitInput.trim()}`);
    }
    if (multiChannelActive && routingProfile !== "balanced") {
      advancedSummaryParts.push(ROUTING_SHORT_LABEL[routingProfile]);
    }
    if (maxPriceMultiplierInput.trim()) {
      advancedSummaryParts.push(`限价 ≤${maxPriceMultiplierInput.trim()}x`);
    }
    const hasAdvancedConfig = advancedSummaryParts.length > 0;
    const isZeroKeyState =
      !keysQ.isPending && !keysQ.isError && keys.length === 0 && !visibleCreatedKey;

    // Logged-in view
    return (
      <>
      <section
        ref={containerRef}
        aria-label={`${brandName} 控制台`}
        className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Compact Account Identity & Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12.5px]">
            <span className="font-semibold text-slate-900 dark:text-slate-100">{displayUser}</span>
            {walletFrozen && (
              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                账户已冻结
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => openRechargeModal()}
              disabled={walletFrozen}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
            >
              <Wallet className="h-3 w-3" />
              <span>充值</span>
            </button>
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isRefreshing}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              <RefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              {expanded ? (
                <>
                  <span>收起</span>
                  <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  <span>展开</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </div>

        {/* High-Hierarchy Flat Wallet KPI Strip (Zero card-in-card nesting) */}
        {!authExpired && (
          <div
            className={`grid grid-cols-1 divide-y divide-slate-100 border-b border-slate-100 tnum md:divide-x md:divide-y-0 dark:divide-slate-800 dark:border-slate-800 ${
              showFreeEntitlement && activeFreeCampaign ? "md:grid-cols-3" : "md:grid-cols-2"
            }`}
          >
            {showFreeEntitlement && activeFreeCampaign && (
              <div
                className={`px-3.5 py-3 sm:px-4 ${
                  freeDepleted
                    ? "bg-amber-50/35 dark:bg-amber-950/15"
                    : "bg-emerald-50/40 dark:bg-emerald-950/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        freeDepleted ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                      aria-hidden="true"
                    />
                    <span>今日免费调用 · {activeFreeCampaign.modelDisplayName}</span>
                  </span>
                  {!freeDepleted && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                      免充值可用
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex items-baseline gap-1.5">
                  <span
                    className={`font-mono text-[24px] leading-none font-bold tracking-tight ${
                      freeDepleted
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {freeRemaining != null ? freeRemaining : "—"}
                  </span>
                  <span className="font-mono text-[13px] text-slate-500 dark:text-slate-400">
                    / {activeFreeCampaign.dailyCalls} 次
                  </span>
                  {freeBonusTokens > 0 && (
                    <span className="ml-1 font-mono text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      +{Math.round(freeBonusTokens / 1000)}K 奖励
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                  {freeDepleted
                    ? `${activeFreeCampaign.resetNote || "北京时间 0 点重置"} · 超出部分自动走余额`
                    : `同一把 Key 自动优先抵扣 · ${activeFreeCampaign.resetNote || "北京时间 0 点重置"}`}
                </p>
              </div>
            )}

            <div className="px-3.5 py-3 sm:px-4">
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
                <span>可用余额</span>
                {wallet && wallet.balanceCny === 0 && !walletFrozen && (
                  <button
                    type="button"
                    onClick={() => openRechargeModal()}
                    className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    去充值 →
                  </button>
                )}
              </div>
              <div className="mt-1.5 font-mono text-[24px] leading-none font-bold tracking-tight text-slate-900 dark:text-white">
                {wallet ? `¥${formatCny(wallet.balanceCny)}` : accountQ.isPending ? "…" : "—"}
              </div>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                人民币 1:1 记账 · 余额永久有效 · 全模型通用
              </p>
            </div>

            <div className="px-3.5 py-3 sm:px-4">
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">累计用量</div>
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="font-mono text-[24px] leading-none font-bold tracking-tight text-slate-900 dark:text-white">
                  {wallet ? wallet.requestCount.toLocaleString() : "—"}
                </span>
                <span className="text-[12.5px] text-slate-500 dark:text-slate-400">次调用</span>
                {wallet && (
                  <span className="font-mono text-[12px] text-slate-500 dark:text-slate-400">
                    已用 ¥{formatCny(wallet.usedCny)}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                免费次数用完或调用 Claude / GPT 时自动扣余额
              </p>
            </div>
          </div>
        )}

        {/* Auth expired notice */}
        {authExpired && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/70 px-3.5 py-2 text-[12px] text-amber-800 sm:px-4 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              登录状态已失效，请重新登录中转雷达账号。
            </span>
            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className="rounded-md bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700"
            >
              重新登录
            </button>
          </div>
        )}

        {/* Account load error (non-401) */}
        {!authExpired && accountQ.isError && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50/70 px-3.5 py-2 text-[12px] text-rose-700 sm:px-4 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-300">
            <span>{errMessage(accountQ.error, "无法读取余额账户信息")}</span>
            <button
              type="button"
              onClick={() => void accountQ.refetch()}
              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              重试
            </button>
          </div>
        )}

        {expanded && !authExpired && (
          <div>
            {/* 3 Flat Tabs */}
            <div
              role="tablist"
              aria-label="控制台分页"
              className="flex items-center gap-5 border-b border-slate-100 px-3.5 sm:px-4 dark:border-slate-800"
            >
              {(
                [
                  { id: "keys", label: "API 密钥", icon: KeyRound, count: keys.length },
                  { id: "recharge", label: "充值余额", icon: Wallet, count: 0 },
                  { id: "usage", label: "调用明细", icon: Activity, count: 0 },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setActiveTab(tab.id);
                      setNotice(null);
                    }}
                    className={`relative inline-flex items-center gap-1.5 py-2.5 text-[12.5px] font-medium transition-colors ${
                      active
                        ? "text-blue-600 dark:text-blue-400"
                        : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span className="rounded bg-slate-100 px-1 text-[10.5px] font-mono text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                        {tab.count}
                      </span>
                    )}
                    {active && (
                      <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Inline feedback notice */}
            {visibleNotice && (
              <div
                role={visibleNotice.tone === "error" ? "alert" : "status"}
                className={`flex items-center justify-between gap-2 border-b px-3.5 py-2 text-[12px] sm:px-4 ${
                  visibleNotice.tone === "ok"
                    ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
                    : "border-rose-200/80 bg-rose-50/70 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
                }`}
              >
                <span>{visibleNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="关闭提示"
                  className="rounded p-0.5 opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* TAB 1: API KEYS */}
            {activeTab === "keys" && (
              <div>
                {/* Create Key form — cohesive activation prompt when 0 keys, compact row once keys exist */}
                <form
                  onSubmit={handleCreateKey}
                  className={`${isZeroKeyState ? "px-3.5 py-4 sm:px-4" : "border-b border-slate-100 px-3.5 py-2.5 sm:px-4 dark:border-slate-800"}`}
                >
                  {isZeroKeyState && (
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                          {showFreeEntitlement && activeFreeCampaign && !freeDepleted
                            ? `生成你的第一把 API Key，立即免费用 ${freeRemaining ?? activeFreeCampaign.dailyCalls} 次 ${activeFreeCampaign.modelDisplayName}`
                            : "生成你的第一把 API Key"}
                        </div>
                        <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
                          支持 Claude Code / Codex CLI / Cursor / Cherry Studio，接入地址{" "}
                          <span className="font-mono text-slate-700 dark:text-slate-300">{baseUrl}</span>
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={keyNameInputRef}
                      type="text"
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                      placeholder="密钥名称（如 Claude Code）"
                      aria-label="密钥名称"
                      maxLength={50}
                      disabled={effectiveCreatingKey || walletFrozen}
                      className="h-8 min-w-[160px] flex-1 rounded-md border border-slate-200 bg-white px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:max-w-[260px] sm:text-[12px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />

                    <button
                      type="button"
                      aria-expanded={advancedKeyOptsOpen}
                      disabled={effectiveCreatingKey || walletFrozen}
                      onClick={() => setAdvancedKeyOptsOpen((v) => !v)}
                      className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors ${
                        advancedKeyOptsOpen || hasAdvancedConfig
                          ? "border-blue-300 bg-blue-50/70 text-blue-700 dark:border-blue-800/80 dark:bg-blue-950/45 dark:text-blue-300"
                          : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      }`}
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      <span>
                        {hasAdvancedConfig ? advancedSummaryParts.join(" · ") : "高级设置"}
                      </span>
                      {advancedKeyOptsOpen ? (
                        <ChevronUp className="h-3 w-3 opacity-70" />
                      ) : (
                        <ChevronDown className="h-3 w-3 opacity-70" />
                      )}
                    </button>

                    <button
                      type="submit"
                      disabled={effectiveCreatingKey || walletFrozen}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{effectiveCreatingKey ? "生成中…" : "生成 Key"}</span>
                    </button>
                  </div>

                  {advancedKeyOptsOpen && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-2.5 text-[11.5px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="font-medium text-slate-700 dark:text-slate-200">消费上限</span>
                        <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50/80 p-0.5 dark:border-slate-700 dark:bg-slate-800/70">
                          <button
                            type="button"
                            onClick={() => setUnlimitedQuota(true)}
                            className={`rounded px-2 py-0.5 font-medium transition-colors ${
                              unlimitedQuota
                                ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                                : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                            }`}
                          >
                            不限额
                          </button>
                          <button
                            type="button"
                            onClick={() => setUnlimitedQuota(false)}
                            className={`rounded px-2 py-0.5 font-medium transition-colors ${
                              !unlimitedQuota
                                ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                                : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                            }`}
                          >
                            限额 ¥
                          </button>
                        </div>
                        {!unlimitedQuota && (
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            max={MAX_LIMIT_CNY}
                            value={quotaLimitInput}
                            onChange={(e) => setQuotaLimitInput(e.target.value)}
                            placeholder="上限金额"
                            aria-label="密钥消费上限（人民币）"
                            required
                            disabled={effectiveCreatingKey || walletFrozen}
                            className="h-7 w-24 rounded-md border border-slate-200 bg-white px-2 font-mono text-[16px] text-slate-900 focus:border-blue-500 focus:outline-none sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                        )}
                      </div>

                      {multiChannelActive && (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="font-medium text-slate-700 dark:text-slate-200">路线偏好</span>
                          <div
                            role="radiogroup"
                            aria-label="路线偏好"
                            className="inline-flex max-w-full items-center rounded-md border border-slate-200 bg-slate-50/80 p-0.5 dark:border-slate-700 dark:bg-slate-800/70"
                          >
                            {CREATE_ROUTING_OPTIONS.map((opt) => {
                              const active = routingProfile === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  role="radio"
                                  aria-checked={active}
                                  title={opt.hint}
                                  disabled={effectiveCreatingKey || walletFrozen}
                                  onClick={() => setRoutingProfile(opt.value)}
                                  className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-colors ${
                                    active
                                      ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-slate-700 dark:text-slate-200">限价保护</span>
                        <button
                          type="button"
                          onClick={() => setMaxPriceMultiplierInput("")}
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            !maxPriceMultiplierInput.trim()
                              ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                              : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          不限
                        </button>
                        {PRICE_GUARD_PRESETS.map((preset) => {
                          const presetStr = String(preset);
                          const active = maxPriceMultiplierInput.trim() === presetStr;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setMaxPriceMultiplierInput(presetStr)}
                              className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                                active
                                  ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              }`}
                            >
                              ≤ 官网 {preset} 倍
                            </button>
                          );
                        })}
                        <label className="inline-flex items-center gap-1">
                          <span className="text-slate-500 dark:text-slate-400">自定义 ≤</span>
                          <input
                            type="number"
                            step="0.05"
                            min="0.05"
                            max={MAX_PRICE_MULTIPLIER}
                            value={maxPriceMultiplierInput}
                            onChange={(e) => setMaxPriceMultiplierInput(e.target.value)}
                            placeholder="不限"
                            aria-label="自定义限价保护倍数"
                            className="h-7 w-18 rounded-md border border-slate-200 bg-white px-2 font-mono text-[16px] text-slate-900 focus:border-blue-500 focus:outline-none sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                          <span className="text-slate-500 dark:text-slate-400">倍</span>
                        </label>
                      </div>
                    </div>
                  )}
                </form>

                {/* One-time Created Key Highlight Bar */}
                {visibleCreatedKey && (
                  <div className="border-b border-emerald-200/90 bg-emerald-50/75 px-3.5 py-3 sm:px-4 dark:border-emerald-900/60 dark:bg-emerald-950/35">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="font-semibold text-emerald-800 dark:text-emerald-200">
                          已创建密钥「{visibleCreatedKey.name}」
                        </span>
                        <span className="text-amber-700 dark:text-amber-300">
                          密钥仅展示一次，请立即保存
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={dismissCreatedKey}
                        className="text-[11.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        我已保存，收起
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <code className="min-w-0 flex-1 break-all select-all rounded-md border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-slate-900 dark:border-emerald-800/70 dark:bg-slate-950 dark:text-emerald-200">
                        {visibleCreatedKey.apiKey}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopy("created-key", visibleCreatedKey.apiKey)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-[12px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                      >
                        {copiedTarget === "created-key" ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedTarget === "created-key" ? "已复制" : "复制密钥"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onConfigureKey(visibleCreatedKey.apiKey)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                      >
                        <Terminal className="h-3.5 w-3.5" />
                        <span>一键配客户端</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Key List */}
                {keysQ.isPending ? (
                  <div className="px-4 py-6 text-center text-[12px] text-slate-500 dark:text-slate-400">
                    正在读取密钥列表…
                  </div>
                ) : keysQ.isError ? (
                  <div className="flex items-center justify-between px-4 py-4 text-[12px] text-rose-700 dark:text-rose-300">
                    <span>{errMessage(keysQ.error, "密钥列表读取失败")}</span>
                    <button
                      type="button"
                      onClick={() => void keysQ.refetch()}
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      重试
                    </button>
                  </div>
                ) : keys.length === 0 ? null : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[12px] tnum">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50/40 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                          <th className="whitespace-nowrap px-3.5 py-2 sm:px-4">名称</th>
                          <th className="whitespace-nowrap px-3 py-2">密钥前缀</th>
                          {multiChannelActive && (
                            <th className="whitespace-nowrap px-3 py-2">路线偏好</th>
                          )}
                          <th className="whitespace-nowrap px-3 py-2">额度使用</th>
                          <th className="hidden whitespace-nowrap px-3 py-2 sm:table-cell">最近调用</th>
                          <th className="whitespace-nowrap px-3 py-2">状态</th>
                          <th className="whitespace-nowrap px-3.5 py-2 text-right sm:px-4">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {keys.map((item) => {
                          const busy = busyKeyId === item.id;
                          const confirming = confirmDeleteId === item.id;
                          const active = item.status === "active";
                          const currentRouting = normalizeRoutingProfile(item.routingProfile);
                          const hasPriceGuard =
                            item.maxPriceMultiplier != null &&
                            Number.isFinite(item.maxPriceMultiplier) &&
                            item.maxPriceMultiplier > 0;
                          const rowRoutingOptions: GatewayRoutingProfile[] =
                            currentRouting === "stable" || currentRouting === "fast"
                              ? ["balanced", "verified", "economy", currentRouting]
                              : ["balanced", "verified", "economy"];
                          return (
                            <tr
                              key={item.id}
                              className="transition-colors hover:bg-slate-50/60 dark:hover:bg-slate-800/35"
                            >
                              <td className="px-3.5 py-2.5 sm:px-4">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-slate-900 dark:text-slate-100">
                                    {item.name}
                                  </span>
                                  {!multiChannelActive && hasPriceGuard && (
                                    <span className="inline-flex items-center rounded border border-amber-200/80 bg-amber-50/75 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300">
                                      限价 ≤{formatMultiplier(item.maxPriceMultiplier!)}x
                                    </span>
                                  )}
                                </div>
                                {item.allowedModels && item.allowedModels.length > 0 && (
                                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    限定 {item.allowedModels.length} 款模型
                                  </div>
                                )}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px] text-slate-600 dark:text-slate-300">
                                {item.keyPrefix}
                              </td>
                              {multiChannelActive && (
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <div className="inline-flex items-center gap-1.5">
                                    <select
                                      aria-label={`调整密钥 ${item.name} 的路线偏好`}
                                      value={currentRouting}
                                      disabled={busy}
                                      onChange={(e) =>
                                        void handleChangeKeyRouting(
                                          item,
                                          normalizeRoutingProfile(e.target.value),
                                        )
                                      }
                                      className={`h-6 cursor-pointer rounded-md border px-1.5 text-[11px] font-medium transition-colors focus:border-blue-500 focus:outline-none disabled:opacity-50 ${ROUTING_PILL_CLASS[currentRouting]}`}
                                    >
                                      {rowRoutingOptions.map((opt) => (
                                        <option
                                          key={opt}
                                          value={opt}
                                          className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                                        >
                                          {ROUTING_SHORT_LABEL[opt]}
                                        </option>
                                      ))}
                                    </select>
                                    {hasPriceGuard && (
                                      <span className="inline-flex items-center rounded border border-amber-200/80 bg-amber-50/75 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300">
                                        限价 ≤{formatMultiplier(item.maxPriceMultiplier!)}x
                                      </span>
                                    )}
                                  </div>
                                </td>
                              )}
                              <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-700 dark:text-slate-300">
                                ¥{formatCny(item.usedCny)}
                                <span className="text-slate-400 dark:text-slate-500">
                                  {" "}
                                  / {item.unlimitedQuota ? "不限额" : `¥${formatCny(item.quotaLimitCny)}`}
                                </span>
                              </td>
                              <td className="hidden px-3 py-2.5 text-slate-500 sm:table-cell dark:text-slate-400">
                                {item.lastUsedAt ? formatShortTime(item.lastUsedAt) : "尚未使用"}
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`inline-flex items-center gap-1.5 font-medium ${
                                    active
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-slate-400 dark:text-slate-500"
                                  }`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                      active ? "bg-emerald-500" : "bg-slate-400"
                                    }`}
                                  />
                                  {active ? "启用中" : "已停用"}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5 text-right whitespace-nowrap sm:px-4">
                                {confirming ? (
                                  <span className="inline-flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleDeleteKey(item)}
                                      className="font-semibold text-rose-600 hover:underline disabled:opacity-50 dark:text-rose-400"
                                    >
                                      {busy ? "删除中…" : "确认删除"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="text-slate-500 hover:text-slate-800 dark:text-slate-400"
                                    >
                                      取消
                                    </button>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-3">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleToggleKeyStatus(item)}
                                      className="font-medium text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                                    >
                                      {active ? "停用" : "启用"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setConfirmDeleteId(item.id)}
                                      aria-label={`删除密钥 ${item.name}`}
                                      className="inline-flex items-center gap-0.5 text-slate-400 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: RECHARGE */}
            {activeTab === "recharge" && (
              <div>
                {/* 1-row inline Redemption Code Form */}
                <form
                  onSubmit={handleRedeem}
                  className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 dark:border-slate-800"
                >
                  <div className="relative min-w-[200px] flex-1 sm:max-w-[360px]">
                    <Gift className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      ref={redeemInputRef}
                      type="text"
                      value={redeemCode}
                      onChange={(e) => setRedeemCode(e.target.value)}
                      placeholder="粘贴充值码"
                      aria-label="充值码"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={effectiveRedeeming || walletFrozen}
                      className="h-8 w-full rounded-md border border-slate-200 bg-white pr-2.5 pl-8 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-[12px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={effectiveRedeeming || walletFrozen}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3.5 text-[12px] font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <span>{effectiveRedeeming ? "充值中…" : "立即到账"}</span>
                  </button>
                  {cardShopUrl && (
                    <a
                      href={cardShopUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
                    >
                      <span>去小铺买码</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    人民币 1:1 记账，余额永久有效
                  </span>
                </form>

                {/* Flat 3-column Recharge Channels Strip (NO card-in-card nesting) */}
                <div className="grid grid-cols-1 divide-y divide-slate-100 border-b border-slate-100 text-[12px] md:grid-cols-3 md:divide-x md:divide-y-0 dark:divide-slate-800 dark:border-slate-800">
                  <div className="flex flex-col justify-between gap-2 px-3.5 py-3 sm:px-4">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {cardShopUrl ? "在线购买充值码" : "联系获取充值码"}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                        {cardShopUrl
                          ? "小铺下单自动发 RP- 码；售后 QQ："
                          : "客服 QQ："}
                        <span className="font-mono text-slate-700 dark:text-slate-200">{supportQq}</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {cardShopUrl && (
                        <a
                          href={cardShopUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                        >
                          <span>去小铺购码</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy("support-qq", supportQq)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        {copiedTarget === "support-qq" ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedTarget === "support-qq" ? "已复制 QQ" : "复制 QQ"}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-2 px-3.5 py-3 sm:px-4">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">在线支付</div>
                      <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                        {onlinePayAvailable
                          ? "支持支付宝 / 微信支付，支付后自动到账"
                          : "微信 / 支付宝收款通道接入中"}
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => openRechargeModal("online")}
                        disabled={walletFrozen}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                          onlinePayAvailable
                            ? "bg-blue-600 font-semibold text-white hover:bg-blue-700"
                            : "border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        }`}
                      >
                        <Wallet className="h-3 w-3" />
                        <span>打开充值窗口</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-2 px-3.5 py-3 sm:px-4">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        企业对公充值
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                        支持对公打款、增值税发票与团队额度配置
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={onOpenEnterpriseInquiry}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <Building2 className="h-3 w-3" />
                        <span>对接对公充值</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Recent Online Payment Orders (only shown when > 0 orders exist) */}
                {payOrders.length > 0 && (
                  <div className="border-b border-slate-100 dark:border-slate-800">
                    <div className="border-b border-slate-100 bg-slate-50/40 px-3.5 py-1.5 text-[11.5px] font-medium text-slate-600 sm:px-4 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-300">
                      近期充值订单
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[12px] tnum">
                        <thead>
                          <tr className="border-b border-slate-100 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:text-slate-400">
                            <th className="whitespace-nowrap px-3.5 py-2 sm:px-4">时间</th>
                            <th className="whitespace-nowrap px-3 py-2">订单号</th>
                            <th className="whitespace-nowrap px-3 py-2">方式</th>
                            <th className="whitespace-nowrap px-3 py-2">金额</th>
                            <th className="whitespace-nowrap px-3 py-2">状态</th>
                            <th className="whitespace-nowrap px-3.5 py-2 text-right sm:px-4">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {payOrders.map((order) => {
                            const statusMeta = formatPayOrderStatus(order.status);
                            const canResumePay = order.status === "pending";
                            return (
                              <tr key={order.orderNo}>
                                <td className="whitespace-nowrap px-3.5 py-2 text-slate-500 sm:px-4 dark:text-slate-400">
                                  {formatShortTime(order.createdAt)}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 font-mono text-[11.5px] text-slate-700 dark:text-slate-300">
                                  {order.orderNo}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-slate-700 dark:text-slate-300">
                                  {formatPayChannel(order.channel)}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 font-mono font-medium text-slate-900 dark:text-slate-100">
                                  ¥{formatCny(order.amountCny)}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2">
                                  <span
                                    className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${statusMeta.badgeClass}`}
                                  >
                                    {statusMeta.label}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3.5 py-2 text-right sm:px-4">
                                  {canResumePay ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openRechargeModal("online", order.orderNo, order)
                                      }
                                      className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                                    >
                                      继续支付
                                    </button>
                                  ) : (
                                    <span className="text-slate-400 dark:text-slate-600">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Recent Recharge / Balance Ledger */}
                <div>
                  <div className="border-b border-slate-100 bg-slate-50/40 px-3.5 py-1.5 text-[11.5px] font-medium text-slate-600 sm:px-4 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-300">
                    近期余额变动
                  </div>
                  {usageQ.isPending ? (
                    <div className="px-4 py-5 text-center text-[12px] text-slate-500 dark:text-slate-400">
                      正在读取余额流水…
                    </div>
                  ) : usageQ.isError ? (
                    <div className="flex items-center justify-between px-4 py-3 text-[12px] text-rose-700 dark:text-rose-300">
                      <span>{errMessage(usageQ.error, "余额流水读取失败")}</span>
                      <button
                        type="button"
                        onClick={() => void usageQ.refetch()}
                        className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        重试
                      </button>
                    </div>
                  ) : recentLedger.length === 0 ? (
                    <div className="px-4 py-5 text-center text-[12px] text-slate-500 dark:text-slate-400">
                      暂无余额变动记录
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[12px] tnum">
                        <thead>
                          <tr className="border-b border-slate-100 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:text-slate-400">
                            <th className="px-3.5 py-2 sm:px-4">时间</th>
                            <th className="px-3 py-2">类型</th>
                            <th className="px-3 py-2">变动金额</th>
                            <th className="px-3 py-2">变动后余额</th>
                            <th className="px-3.5 py-2 sm:px-4">备注</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {recentLedger.map((row) => {
                            const positive = row.deltaCny >= 0;
                            return (
                              <tr key={row.id}>
                                <td className="px-3.5 py-2 whitespace-nowrap text-slate-500 sm:px-4 dark:text-slate-400">
                                  {formatShortTime(row.createdAt)}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap text-slate-800 dark:text-slate-200">
                                  {formatLedgerKind(row.kind)}
                                </td>
                                <td
                                  className={`px-3 py-2 whitespace-nowrap font-mono font-medium ${
                                    positive
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-slate-700 dark:text-slate-300"
                                  }`}
                                >
                                  {positive ? "+" : "-"}¥{formatCostCny(Math.abs(row.deltaCny))}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap font-mono text-slate-600 dark:text-slate-300">
                                  ¥{formatCny(row.balanceAfterCny)}
                                </td>
                                <td className="max-w-[260px] truncate px-3.5 py-2 text-slate-500 sm:px-4 dark:text-slate-400">
                                  {row.note || row.refId || "—"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 3: USAGE LOGS */}
            {activeTab === "usage" && (
              <div>
                {usageQ.isPending ? (
                  <div className="px-4 py-6 text-center text-[12px] text-slate-500 dark:text-slate-400">
                    正在读取调用明细…
                  </div>
                ) : usageQ.isError ? (
                  <div className="flex items-center justify-between px-4 py-4 text-[12px] text-rose-700 dark:text-rose-300">
                    <span>{errMessage(usageQ.error, "调用明细读取失败")}</span>
                    <button
                      type="button"
                      onClick={() => void usageQ.refetch()}
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      重试
                    </button>
                  </div>
                ) : recentLogs.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[12px] text-slate-500 dark:text-slate-400">
                    暂无调用记录，生成密钥发起请求后将在此实时显示。
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[12px] tnum">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50/40 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                          <th className="px-3.5 py-2 sm:px-4">时间</th>
                          <th className="px-3 py-2">模型</th>
                          <th className="px-3 py-2">Token（输入 / 输出 / 缓存）</th>
                          <th className="px-3 py-2">实扣金额</th>
                          <th className="px-3 py-2">耗时</th>
                          <th className="px-3.5 py-2 text-right sm:px-4">状态</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {recentLogs.map((log) => {
                          const isError = log.httpStatus >= 400;
                          const zeroChargeError = isError && log.costCny === 0;
                          const errorLabel = isError
                            ? formatUsageErrorLabel(log.errorCode, log.httpStatus)
                            : null;
                          return (
                            <tr key={log.id}>
                              <td className="px-3.5 py-2 whitespace-nowrap text-slate-500 sm:px-4 dark:text-slate-400">
                                {formatShortTime(log.createdAt)}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11.5px] text-slate-900 dark:text-slate-100">
                                {log.modelId}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap font-mono text-[11.5px] text-slate-600 dark:text-slate-300">
                                {formatTokenCount(log.promptTokens)} / {formatTokenCount(log.completionTokens)}
                                {log.cachedTokens > 0 && (
                                  <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">
                                    缓 {formatTokenCount(log.cachedTokens)}
                                  </span>
                                )}
                                {log.cacheWriteTokens != null && log.cacheWriteTokens > 0 && (
                                  <span className="ml-1.5 text-slate-500 dark:text-slate-400">
                                    写 {formatTokenCount(log.cacheWriteTokens)}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap font-mono">
                                <div className="inline-flex items-center gap-1.5">
                                  {zeroChargeError ? (
                                    <span className="font-sans text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                                      报错零扣费
                                    </span>
                                  ) : (
                                    <span className="text-slate-800 dark:text-slate-200">
                                      ¥{formatCostCny(log.costCny)}
                                    </span>
                                  )}
                                  {log.isFreeTrial && (
                                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                      免费试跑
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap font-mono text-slate-500 dark:text-slate-400">
                                {formatLatency(log.latencyMs)}
                              </td>
                              <td className="px-3.5 py-2 text-right whitespace-nowrap sm:px-4">
                                <span
                                  className={`font-mono text-[11.5px] font-medium ${
                                    isError
                                      ? "text-rose-600 dark:text-rose-400"
                                      : "text-emerald-600 dark:text-emerald-400"
                                  }`}
                                >
                                  {log.httpStatus}
                                </span>
                                {errorLabel && (
                                  <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    {errorLabel}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <GatewayRechargeModal
        key={sessionScope}
        open={rechargeModalOpen && !isSwitchingAuth}
        initialTab={rechargeModalTab}
        initialOrderNo={isSwitchingAuth ? null : rechargeModalOrderNo}
        initialOrder={isSwitchingAuth ? null : rechargeModalOrder}
        authToken={authToken}
        walletBalanceCny={isSwitchingAuth ? null : (wallet?.balanceCny ?? null)}
        walletFrozen={isSwitchingAuth ? false : walletFrozen}
        catalog={catalog}
        onClose={() => {
          setRechargeModalOpen(false);
          setRechargeModalOrderNo(null);
          setRechargeModalOrder(null);
        }}
        onSuccess={() => {
          void accountQ.refetch();
          if (expanded && (activeTab === "usage" || activeTab === "recharge")) {
            void usageQ.refetch();
          }
          if (expanded && activeTab === "recharge") {
            void payOrdersQ.refetch();
          }
        }}
        onOpenEnterpriseInquiry={onOpenEnterpriseInquiry}
      />
      </>
    );
  },
);
