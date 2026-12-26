import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Gift,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import {
  closeGatewayPayOrder,
  copyTextHonestly,
  createGatewayPayOrder,
  fetchGatewayPayOrder,
  GatewayApiError,
  parseGatewayTimestamp,
  redeemGatewayCode,
  safeHttpsUrl,
  tokenScopeTag,
  type GatewayCatalogResponse,
  type GatewayOnlinePayChannel,
  type GatewayPayChannel,
  type GatewayPaymentOrder,
  type GatewayPayOrderStatus,
} from "../lib/gatewayClient";

export type RechargeModalTab = "online" | "code";

export interface GatewayRechargeModalProps {
  open: boolean;
  initialTab?: RechargeModalTab;
  initialAmountCny?: number | null;
  initialOrderNo?: string | null;
  initialOrder?: GatewayPaymentOrder | null;
  authToken: string | null;
  walletBalanceCny?: number | null;
  walletFrozen?: boolean;
  catalog?: GatewayCatalogResponse;
  onClose: () => void;
  onSuccess?: () => void;
  onOpenEnterpriseInquiry: () => void;
}

type ModalNotice = {
  tone: "ok" | "error";
  text: string;
  scope: string;
} | null;

interface ScopedOrderState {
  order: GatewayPaymentOrder;
  scope: string;
}

interface ScopedBalanceState {
  value: number;
  scope: string;
}

const DEFAULT_SUPPORT_QQ = "547366488";
const DEFAULT_PRESETS_CNY = [10, 30, 50, 100, 500];
const DEFAULT_MIN_CNY = 1;
const DEFAULT_MAX_CNY = 10_000;
const POLL_INTERVAL_MS = 3000;
const AMOUNT_RE = /^\d+(?:\.\d{1,2})?$/;
const TERMINAL_ORDER_STATUSES = new Set<GatewayPayOrderStatus>([
  "paid",
  "closed",
  "expired",
  "failed",
]);

function formatCny(value: number): string {
  if (!Number.isFinite(value)) return "0.00";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) {
    return value.toFixed(4);
  }
  return value.toFixed(2);
}

function formatShortTime(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = parseGatewayTimestamp(raw);
  if (!d) return raw;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function formatChannelLabel(channel: GatewayPayChannel): string {
  if (channel === "alipay") return "支付宝";
  if (channel === "wxpay") return "微信支付";
  if (channel === "card") return "充值码";
  return "在线支付";
}

function formatOrderStatusMeta(status: GatewayPayOrderStatus): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case "paid":
      return {
        label: "已到账",
        toneClass: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      };
    case "pending":
      return {
        label: "待支付",
        toneClass: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
      };
    case "expired":
      return {
        label: "已过期",
        toneClass: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
      };
    case "closed":
      return {
        label: "已关闭",
        toneClass: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
      };
    case "failed":
    default:
      return {
        label: "支付失败",
        toneClass: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
      };
  }
}

function errMessage(err: unknown, fallback: string): string {
  if (err instanceof GatewayApiError) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

export function GatewayRechargeModal({
  open,
  initialTab = "online",
  initialAmountCny = null,
  initialOrderNo = null,
  initialOrder = null,
  authToken,
  walletBalanceCny = null,
  walletFrozen = false,
  catalog,
  onClose,
  onSuccess,
  onOpenEnterpriseInquiry,
}: GatewayRechargeModalProps) {
  const qc = useQueryClient();

  const sessionScope = tokenScopeTag(authToken);
  const prevScopeRef = useRef(sessionScope);
  const isSwitchingAuth = prevScopeRef.current !== sessionScope;

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const authTokenRef = useRef<string | null>(authToken);
  authTokenRef.current = authToken;
  const sessionScopeRef = useRef(sessionScope);
  sessionScopeRef.current = sessionScope;
  const epochRef = useRef(0);
  const paidNotifiedRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const redeemInputRef = useRef<HTMLInputElement>(null);

  const rechargeNotice = catalog?.rechargeNotice;
  const supportQq = (rechargeNotice?.supportQq || DEFAULT_SUPPORT_QQ).trim();
  const cardShopUrl = safeHttpsUrl(rechargeNotice?.cardShopUrl);

  const presets = useMemo(() => {
    const raw = rechargeNotice?.presetsCny;
    if (Array.isArray(raw)) {
      const cleaned = raw.filter((n) => typeof n === "number" && Number.isFinite(n) && n > 0);
      if (cleaned.length > 0) return cleaned;
    }
    return DEFAULT_PRESETS_CNY;
  }, [rechargeNotice?.presetsCny]);

  const minCny = useMemo(() => {
    const raw = rechargeNotice?.minCny;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MIN_CNY;
  }, [rechargeNotice?.minCny]);

  const maxCny = useMemo(() => {
    const raw = rechargeNotice?.maxCny;
    return typeof raw === "number" && Number.isFinite(raw) && raw >= minCny ? raw : DEFAULT_MAX_CNY;
  }, [rechargeNotice?.maxCny, minCny]);

  const catalogOnlineAvailable = Boolean(rechargeNotice?.onlinePayAvailable);

  const [runtimePayUnavailableScope, setRuntimePayUnavailableScope] = useState<string | null>(null);
  const onlinePayAvailable =
    catalogOnlineAvailable && runtimePayUnavailableScope !== sessionScope;

  const displayChannels = useMemo<GatewayOnlinePayChannel[]>(() => {
    const raw = rechargeNotice?.channels;
    if (onlinePayAvailable && Array.isArray(raw)) {
      const unique = Array.from(
        new Set(raw.filter((c): c is GatewayOnlinePayChannel => c === "alipay" || c === "wxpay")),
      );
      if (unique.length > 0) return unique;
    }
    return ["alipay", "wxpay"];
  }, [onlinePayAvailable, rechargeNotice?.channels]);

  const defaultPresetAmount = useMemo(() => {
    if (presets.includes(50)) return "50";
    return String(presets[0] ?? 50);
  }, [presets]);

  const preferCodeTab = !onlinePayAvailable && Boolean(cardShopUrl);

  const [activeTab, setActiveTab] = useState<RechargeModalTab>(
    initialOrder || initialOrderNo ? "online" : preferCodeTab ? "code" : initialTab,
  );
  const [amountInput, setAmountInput] = useState<string>(defaultPresetAmount);
  const [channel, setChannel] = useState<GatewayOnlinePayChannel>("alipay");
  const [submitting, setSubmitting] = useState(false);
  const [loadingInitialOrder, setLoadingInitialOrder] = useState(false);
  const [checkingOrder, setCheckingOrder] = useState(false);
  const [closingOrder, setClosingOrder] = useState(false);
  const [activeOrder, setActiveOrder] = useState<ScopedOrderState | null>(null);
  const [liveBalance, setLiveBalance] = useState<ScopedBalanceState | null>(null);
  const [notice, setNotice] = useState<ModalNotice>(null);

  const [redeemCode, setRedeemCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);

  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [copyFailedTarget, setCopyFailedTarget] = useState<string | null>(null);
  const [pollRestartNonce, setPollRestartNonce] = useState(0);

  const effectiveChannel: GatewayOnlinePayChannel = displayChannels.includes(channel)
    ? channel
    : displayChannels[0] ?? "alipay";

  const isActiveCall = (
    tokenAtStart: string | null,
    scopeAtStart: string,
    epochAtStart: number,
  ) =>
    mountedRef.current &&
    openRef.current &&
    authTokenRef.current === tokenAtStart &&
    sessionScopeRef.current === scopeAtStart &&
    epochRef.current === epochAtStart;

  // Monotonic order state updater: a stale "pending" snapshot can never regress
  // a terminal status (paid / closed / expired / failed) of the same orderNo.
  const applyOrderUpdate = (nextOrder: GatewayPaymentOrder, scopeAtStart: string) => {
    setActiveOrder((prev) => {
      if (
        prev &&
        prev.scope === scopeAtStart &&
        prev.order.orderNo === nextOrder.orderNo &&
        TERMINAL_ORDER_STATUSES.has(prev.order.status) &&
        nextOrder.status === "pending"
      ) {
        return prev;
      }
      return { order: nextOrder, scope: scopeAtStart };
    });
  };

  const resetEphemeralState = () => {
    window.clearTimeout(copyTimerRef.current);
    setSubmitting(false);
    setLoadingInitialOrder(false);
    setCheckingOrder(false);
    setClosingOrder(false);
    setActiveOrder(null);
    setLiveBalance(null);
    setNotice(null);
    setRedeemCode("");
    setRedeeming(false);
    setCopiedTarget(null);
    setCopyFailedTarget(null);
    paidNotifiedRef.current = null;
  };

  // Lifecycle mount / unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Immediate account-switch reset
  useEffect(() => {
    if (prevScopeRef.current !== sessionScope) {
      prevScopeRef.current = sessionScope;
      epochRef.current += 1;
      resetEphemeralState();
    }
  }, [sessionScope]);

  // Helper to fire arrival side-effects exactly once per order
  const notifyOrderPaid = (scopeAtStart: string, orderNo: string) => {
    if (paidNotifiedRef.current === orderNo) return;
    paidNotifiedRef.current = orderNo;
    void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
    void qc.invalidateQueries({ queryKey: ["gateway-console", "usage", scopeAtStart] });
    void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
    onSuccessRef.current?.();
  };

  // Sync modal open / close + load initialOrder or initialOrderNo
  useEffect(() => {
    epochRef.current += 1;
    const epochAtOpen = epochRef.current;

    if (!open) {
      resetEphemeralState();
      return;
    }

    resetEphemeralState();
    setActiveTab(
      initialOrder || initialOrderNo || (initialAmountCny != null && initialAmountCny > 0)
        ? "online"
        : initialTab === "code" || preferCodeTab
          ? "code"
          : initialTab,
    );
    setAmountInput(
      initialAmountCny != null && Number.isFinite(initialAmountCny) && initialAmountCny > 0
        ? String(initialAmountCny)
        : defaultPresetAmount,
    );

    if (!authToken || isSwitchingAuth) return;
    const tokenAtStart = authToken;
    const scopeAtStart = sessionScope;

    if (initialOrder) {
      applyOrderUpdate(initialOrder, scopeAtStart);
      if (initialOrder.status === "paid") {
        notifyOrderPaid(scopeAtStart, initialOrder.orderNo);
        return;
      }
      if (initialOrder.status === "pending") {
        // Perform a quiet fresh status check immediately in case payment already completed
        void fetchGatewayPayOrder(initialOrder.orderNo, tokenAtStart)
          .then((res) => {
            if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtOpen)) return;
            applyOrderUpdate(res.order, scopeAtStart);
            if (typeof res.walletBalanceCny === "number" && Number.isFinite(res.walletBalanceCny)) {
              setLiveBalance({ value: res.walletBalanceCny, scope: scopeAtStart });
            }
            if (res.order.status === "paid") {
              notifyOrderPaid(scopeAtStart, res.order.orderNo);
            } else if (res.order.status !== "pending") {
              void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
            }
          })
          .catch(() => {
            // Keep existing order visible; automatic polling / manual refresh handles retries
          });
      }
      return;
    }

    const cleanOrderNo = (initialOrderNo || "").trim();
    if (cleanOrderNo) {
      setLoadingInitialOrder(true);
      void fetchGatewayPayOrder(cleanOrderNo, tokenAtStart)
        .then((res) => {
          if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtOpen)) return;
          applyOrderUpdate(res.order, scopeAtStart);
          if (typeof res.walletBalanceCny === "number" && Number.isFinite(res.walletBalanceCny)) {
            setLiveBalance({ value: res.walletBalanceCny, scope: scopeAtStart });
          }
          if (res.order.status === "paid") {
            notifyOrderPaid(scopeAtStart, res.order.orderNo);
          } else if (res.order.status !== "pending") {
            void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
          }
        })
        .catch((err) => {
          if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtOpen)) return;
          if (err instanceof GatewayApiError && err.status === 401) {
            void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
          }
          setNotice({
            tone: "error",
            text: errMessage(err, "未能查询到该充值订单状态，请重试或重新下单"),
            scope: scopeAtStart,
          });
        })
        .finally(() => {
          if (isActiveCall(tokenAtStart, scopeAtStart, epochAtOpen)) {
            setLoadingInitialOrder(false);
          }
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, initialOrderNo, initialOrder, sessionScope]);

  // Escape key & scroll lock while open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Focus code input when switching to code tab
  useEffect(() => {
    if (!open || activeTab !== "code") return;
    const timer = window.setTimeout(() => {
      if (mountedRef.current) redeemInputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, activeTab]);

  // Automatic 3-second polling while modal is open and order is pending
  const pollingOrderNo =
    !isSwitchingAuth && activeOrder && activeOrder.scope === sessionScope
      ? activeOrder.order.orderNo
      : null;
  const pollingOrderStatus =
    !isSwitchingAuth && activeOrder && activeOrder.scope === sessionScope
      ? activeOrder.order.status
      : null;

  useEffect(() => {
    if (!open || !authToken || !pollingOrderNo || pollingOrderStatus !== "pending") return;

    let cancelled = false;
    let timerId: number | undefined;
    const tokenAtStart = authToken;
    const scopeAtStart = sessionScope;
    const epochAtStart = epochRef.current;

    const pollOnce = async () => {
      if (cancelled || !isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      try {
        const res = await fetchGatewayPayOrder(pollingOrderNo, tokenAtStart);
        if (cancelled || !isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;

        applyOrderUpdate(res.order, scopeAtStart);
        if (typeof res.walletBalanceCny === "number" && Number.isFinite(res.walletBalanceCny)) {
          setLiveBalance({ value: res.walletBalanceCny, scope: scopeAtStart });
        }

        if (res.order.status === "paid") {
          notifyOrderPaid(scopeAtStart, res.order.orderNo);
          return;
        }
        if (res.order.status !== "pending") {
          void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
          return;
        }
      } catch (err) {
        if (cancelled || !isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
        if (
          err instanceof GatewayApiError &&
          (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404)
        ) {
          setNotice({
            tone: "error",
            text: errMessage(err, "无法查询该订单状态，请刷新后重试"),
            scope: scopeAtStart,
          });
          if (err.status === 401) {
            void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
          }
          return;
        }
        // Ignore transient network / 5xx poll errors; next tick will retry
      }

      if (!cancelled && isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) {
        timerId = window.setTimeout(() => {
          void pollOnce();
        }, POLL_INTERVAL_MS);
      }
    };

    timerId = window.setTimeout(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, authToken, pollingOrderNo, pollingOrderStatus, sessionScope, pollRestartNonce, qc]);

  if (!open) return null;

  const visibleOrder =
    !isSwitchingAuth && activeOrder && activeOrder.scope === sessionScope ? activeOrder.order : null;
  const visibleNotice =
    !isSwitchingAuth && notice && notice.scope === sessionScope ? notice : null;
  const visibleBalanceCny =
    !isSwitchingAuth && liveBalance && liveBalance.scope === sessionScope
      ? liveBalance.value
      : walletBalanceCny;
  const effectiveSubmitting = !isSwitchingAuth && submitting;
  const effectiveRedeeming = !isSwitchingAuth && redeeming;
  const effectiveChecking = !isSwitchingAuth && checkingOrder;
  const effectiveClosing = !isSwitchingAuth && closingOrder;

  const parsedInputAmount = AMOUNT_RE.test(amountInput.trim()) ? Number(amountInput.trim()) : NaN;
  const parsedAmountValid =
    Number.isFinite(parsedInputAmount) &&
    parsedInputAmount >= minCny &&
    parsedInputAmount <= maxCny;

  const handleCopy = async (id: string, value: string) => {
    const scopeAtStart = sessionScopeRef.current;
    const epochAtStart = epochRef.current;
    window.clearTimeout(copyTimerRef.current);
    setCopyFailedTarget(null);
    const ok = await copyTextHonestly(value);
    if (!isActiveCall(authTokenRef.current, scopeAtStart, epochAtStart)) return;
    if (ok) {
      setCopiedTarget(id);
    } else {
      setCopiedTarget(null);
      setCopyFailedTarget(id);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setCopiedTarget(null);
        setCopyFailedTarget(null);
      }
    }, 2200);
  };

  const handleCreateOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!authToken || effectiveSubmitting || walletFrozen || !onlinePayAvailable) return;

    const tokenAtStart = authToken;
    const scopeAtStart = sessionScopeRef.current;
    const epochAtStart = epochRef.current;

    const trimmed = amountInput.trim();
    if (!trimmed) {
      setNotice({ tone: "error", text: "请先选择或输入充值金额", scope: scopeAtStart });
      return;
    }
    if (!AMOUNT_RE.test(trimmed)) {
      setNotice({ tone: "error", text: "请输入正确金额，最多支持两位小数", scope: scopeAtStart });
      return;
    }
    const amountCny = Math.round(Number(trimmed) * 100) / 100;
    if (!Number.isFinite(amountCny) || amountCny < minCny || amountCny > maxCny) {
      setNotice({
        tone: "error",
        text: `充值金额需在 ¥${minCny} 至 ¥${maxCny.toLocaleString()} 之间`,
        scope: scopeAtStart,
      });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    try {
      const res = await createGatewayPayOrder(
        { amountCny, channel: effectiveChannel },
        tokenAtStart,
      );
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      applyOrderUpdate(res.order, scopeAtStart);
      void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
      if (res.order.status === "paid") {
        notifyOrderPaid(scopeAtStart, res.order.orderNo);
      }
    } catch (err) {
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      if (err instanceof GatewayApiError && err.code === "payment_not_configured") {
        setRuntimePayUnavailableScope(scopeAtStart);
        setNotice({
          tone: "error",
          text: "收款通道尚未启用，请先改用充值码或联系客服充值",
          scope: scopeAtStart,
        });
      } else {
        setNotice({
          tone: "error",
          text: errMessage(err, "创建充值订单失败，请稍后重试"),
          scope: scopeAtStart,
        });
      }
    } finally {
      if (isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) {
        setSubmitting(false);
      }
    }
  };

  const handleManualCheckOrder = async () => {
    if (!authToken || !visibleOrder || effectiveChecking || effectiveClosing) return;
    const tokenAtStart = authToken;
    const scopeAtStart = sessionScopeRef.current;
    const epochAtStart = epochRef.current;
    const orderNo = visibleOrder.orderNo;

    setCheckingOrder(true);
    setNotice(null);
    try {
      const res = await fetchGatewayPayOrder(orderNo, tokenAtStart);
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      applyOrderUpdate(res.order, scopeAtStart);
      if (typeof res.walletBalanceCny === "number" && Number.isFinite(res.walletBalanceCny)) {
        setLiveBalance({ value: res.walletBalanceCny, scope: scopeAtStart });
      }
      if (res.order.status === "paid") {
        notifyOrderPaid(scopeAtStart, res.order.orderNo);
      } else if (res.order.status === "pending") {
        setNotice({
          tone: "ok",
          text: "暂未收到付款确认，如刚完成支付请稍候几秒再查",
          scope: scopeAtStart,
        });
      } else {
        void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
      }
    } catch (err) {
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      if (err instanceof GatewayApiError && err.status === 401) {
        void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
      }
      setNotice({
        tone: "error",
        text: errMessage(err, "查询订单状态失败，请稍后重试"),
        scope: scopeAtStart,
      });
    } finally {
      if (isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) {
        setCheckingOrder(false);
      }
    }
  };

  const handleCloseOrder = async () => {
    if (!authToken || !visibleOrder || effectiveClosing || effectiveChecking) return;
    const tokenAtStart = authToken;
    const scopeAtStart = sessionScopeRef.current;
    // Invalidate any in-flight status poll/check so a stale "pending" response cannot overwrite close
    epochRef.current += 1;
    const epochAtStart = epochRef.current;
    const orderNo = visibleOrder.orderNo;

    setClosingOrder(true);
    setNotice(null);
    try {
      const res = await closeGatewayPayOrder(orderNo, tokenAtStart);
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      applyOrderUpdate(res.order, scopeAtStart);
      void qc.invalidateQueries({ queryKey: ["gateway-console", "pay-orders", scopeAtStart] });
      if (res.order.status === "paid") {
        notifyOrderPaid(scopeAtStart, res.order.orderNo);
      }
    } catch (err) {
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      if (err instanceof GatewayApiError && err.status === 401) {
        void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
      } else {
        // Order may still be pending; resume polling under the new epoch
        setPollRestartNonce((n) => n + 1);
      }
      setNotice({
        tone: "error",
        text: errMessage(err, "取消订单失败，请刷新状态后重试"),
        scope: scopeAtStart,
      });
    } finally {
      if (isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) {
        setClosingOrder(false);
      }
    }
  };

  const handleRedeemSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!authToken || effectiveRedeeming || walletFrozen) return;
    const tokenAtStart = authToken;
    const scopeAtStart = sessionScopeRef.current;
    const epochAtStart = epochRef.current;
    const cleanCode = redeemCode.trim();
    if (!cleanCode) {
      setNotice({ tone: "error", text: "请先粘贴充值码", scope: scopeAtStart });
      return;
    }

    setRedeeming(true);
    setNotice(null);
    try {
      const res = await redeemGatewayCode(cleanCode, tokenAtStart);
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      setRedeemCode("");
      setLiveBalance({ value: res.balanceCny, scope: scopeAtStart });
      const hint = res.codeHint ? `（${res.codeHint}）` : "";
      setNotice({
        tone: "ok",
        text: `充值已到账${hint}：+¥${formatCny(res.creditedCny)}，当前余额 ¥${formatCny(res.balanceCny)}`,
        scope: scopeAtStart,
      });
      void qc.invalidateQueries({ queryKey: ["gateway-console", "account", scopeAtStart] });
      void qc.invalidateQueries({ queryKey: ["gateway-console", "usage", scopeAtStart] });
      onSuccessRef.current?.();
    } catch (err) {
      if (!isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) return;
      setNotice({
        tone: "error",
        text: errMessage(err, "充值码兑换失败，请核对后重试"),
        scope: scopeAtStart,
      });
    } finally {
      if (isActiveCall(tokenAtStart, scopeAtStart, epochAtStart)) {
        setRedeeming(false);
      }
    }
  };

  const handleEnterpriseClick = () => {
    onClose();
    onOpenEnterpriseInquiry();
  };

  const safePayUrl = visibleOrder ? safeHttpsUrl(visibleOrder.payUrl) : null;
  const qrPayload = visibleOrder?.qrCode?.trim() || null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gateway-recharge-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200/90 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2
              id="gateway-recharge-title"
              className="text-[15.5px] font-semibold text-slate-900 dark:text-slate-100"
            >
              余额充值
            </h2>
            {visibleBalanceCny != null && Number.isFinite(visibleBalanceCny) && (
              <span className="text-[12.5px] text-slate-500 tnum dark:text-slate-400">
                可用余额{" "}
                <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                  ¥{formatCny(visibleBalanceCny)}
                </span>
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* 2 Top Underline Tabs */}
        <div
          role="tablist"
          aria-label="充值方式"
          className="flex items-center gap-6 border-b border-slate-100 px-5 dark:border-slate-800"
        >
          {(preferCodeTab
            ? ([
                { id: "code", label: "充值码兑换", icon: Gift },
                { id: "online", label: "在线充值", icon: CreditCard },
              ] as const)
            : ([
                { id: "online", label: "在线充值", icon: CreditCard },
                { id: "code", label: "充值码兑换", icon: Gift },
              ] as const)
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
                className={`relative inline-flex items-center gap-1.5 py-2.5 text-[13px] font-medium transition-colors ${
                  active
                    ? "text-blue-600 dark:text-blue-400"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400" />
                )}
              </button>
            );
          })}
        </div>

        {/* Frozen Account Warning */}
        {walletFrozen && (
          <div
            role="alert"
            className="flex items-center gap-2 border-b border-rose-200 bg-rose-50/75 px-5 py-2.5 text-[12px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>当前账户已冻结，暂不支持充值，请联系客服处理。</span>
          </div>
        )}

        {/* Inline Notice */}
        {visibleNotice && (
          <div
            role={visibleNotice.tone === "error" ? "alert" : "status"}
            className={`flex items-center justify-between gap-2 border-b px-5 py-2.5 text-[12px] ${
              visibleNotice.tone === "ok"
                ? "border-emerald-200/80 bg-emerald-50/75 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
                : "border-rose-200/80 bg-rose-50/75 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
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

        {/* TAB 1: ONLINE RECHARGE */}
        {activeTab === "online" && (
          <div>
            {loadingInitialOrder ? (
              <div className="flex items-center justify-center gap-2 px-5 py-12 text-[13px] text-slate-500 dark:text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
                <span>正在查询充值订单…</span>
              </div>
            ) : visibleOrder ? (
              /* Active Checkout / Order Result View */
              <div>
                {visibleOrder.status === "paid" ? (
                  <div className="px-5 py-6">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-950/80 dark:text-emerald-400">
                        <CheckCircle2 className="h-5 w-5" />
                      </span>
                      <div>
                        <div className="text-[16px] font-semibold text-emerald-700 tnum dark:text-emerald-300">
                          充值已到账 ¥{formatCny(visibleOrder.amountCny)}
                        </div>
                        <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
                          余额已更新，可立即用于模型调用
                        </p>
                      </div>
                    </div>

                    <dl className="mt-5 divide-y divide-slate-100 border-y border-slate-100 text-[12.5px] tnum dark:divide-slate-800 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="text-slate-500 dark:text-slate-400">订单号</dt>
                        <dd className="flex items-center gap-1.5 font-mono text-[12px] text-slate-800 dark:text-slate-200">
                          <span>{visibleOrder.orderNo}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy("order-no", visibleOrder.orderNo)}
                            aria-label="复制订单号"
                            className="text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                          >
                            {copiedTarget === "order-no" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                          {copyFailedTarget === "order-no" && (
                            <span className="font-sans text-[11px] text-rose-600 dark:text-rose-400">
                              复制失败
                            </span>
                          )}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="text-slate-500 dark:text-slate-400">支付方式</dt>
                        <dd className="text-slate-800 dark:text-slate-200">
                          {formatChannelLabel(visibleOrder.channel)}
                        </dd>
                      </div>
                      {visibleBalanceCny != null && Number.isFinite(visibleBalanceCny) && (
                        <div className="flex items-center justify-between gap-3 py-2.5">
                          <dt className="text-slate-500 dark:text-slate-400">当前可用余额</dt>
                          <dd className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                            ¥{formatCny(visibleBalanceCny)}
                          </dd>
                        </div>
                      )}
                      {visibleOrder.paidAt && (
                        <div className="flex items-center justify-between gap-3 py-2.5">
                          <dt className="text-slate-500 dark:text-slate-400">到账时间</dt>
                          <dd className="text-slate-600 dark:text-slate-300">
                            {formatShortTime(visibleOrder.paidAt)}
                          </dd>
                        </div>
                      )}
                    </dl>

                    <div className="mt-5 flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={onClose}
                        className="flex-1 rounded-lg bg-emerald-600 px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-emerald-700"
                      >
                        完成
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          epochRef.current += 1;
                          setActiveOrder(null);
                          setNotice(null);
                          paidNotifiedRef.current = null;
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        继续充值
                      </button>
                    </div>
                  </div>
                ) : visibleOrder.status === "pending" ? (
                  <div className="px-5 py-5">
                    {/* Order Summary Header */}
                    <div className="flex items-baseline justify-between gap-3">
                      <div>
                        <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                          应付金额（{formatChannelLabel(visibleOrder.channel)}）
                        </div>
                        <div className="mt-0.5 font-mono text-[24px] font-bold tracking-tight text-slate-900 tnum dark:text-white">
                          ¥{formatCny(visibleOrder.amountCny)}
                        </div>
                      </div>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${formatOrderStatusMeta(visibleOrder.status).toneClass}`}
                      >
                        {formatOrderStatusMeta(visibleOrder.status).label}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-y border-slate-100 py-2.5 text-[12px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <div className="flex items-center gap-1.5">
                        <span>订单号</span>
                        <span className="font-mono text-slate-800 dark:text-slate-200">
                          {visibleOrder.orderNo}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopy("order-no", visibleOrder.orderNo)}
                          aria-label="复制订单号"
                          className="text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          {copiedTarget === "order-no" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {copyFailedTarget === "order-no" && (
                          <span className="text-[11px] text-rose-600 dark:text-rose-400">复制失败</span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 tnum">
                        <Clock className="h-3.5 w-3.5" />
                        <span>30 分钟内有效（至 {formatShortTime(visibleOrder.expiresAt)}）</span>
                      </span>
                    </div>

                    {/* Checkout Link & QR Code Actions */}
                    <div className="mt-4 space-y-3">
                      {safePayUrl && (
                        <a
                          href={safePayUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                        >
                          <span>前往收银台支付</span>
                          <ArrowUpRight className="h-4 w-4" />
                        </a>
                      )}

                      {qrPayload && (
                        <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-slate-700 dark:text-slate-300">
                              支付链接
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopy("qr-link", qrPayload)}
                              className="inline-flex items-center gap-1 text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {copiedTarget === "qr-link" ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {copiedTarget === "qr-link"
                                  ? "已复制支付链接"
                                  : copyFailedTarget === "qr-link"
                                    ? "复制失败，请手动复制"
                                    : "复制支付链接"}
                              </span>
                            </button>
                          </div>
                          <code className="mt-1.5 block max-h-20 overflow-y-auto break-all select-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11.5px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                            {qrPayload}
                          </code>
                        </div>
                      )}

                      {!safePayUrl && !qrPayload && (
                        <p className="text-[12px] text-amber-700 dark:text-amber-300">
                          收银台链接暂未返回，请刷新结果或取消后重新下单。
                        </p>
                      )}
                    </div>

                    <p className="mt-4 text-[11.5px] text-slate-500 dark:text-slate-400">
                      支付完成后将自动到账，页面每 3 秒检查一次结果。
                    </p>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleManualCheckOrder()}
                        disabled={effectiveChecking || effectiveClosing}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${effectiveChecking ? "animate-spin" : ""}`} />
                        <span>{effectiveChecking ? "查询中…" : "我已完成支付，刷新结果"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCloseOrder()}
                        disabled={effectiveClosing || effectiveChecking}
                        className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-medium text-slate-500 transition-colors hover:border-rose-300 hover:text-rose-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-rose-400"
                      >
                        {effectiveClosing ? "取消中…" : "取消订单"}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Expired / Closed / Failed Order State */
                  <div className="px-5 py-6">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        {visibleOrder.status === "expired"
                          ? "充值订单已过期"
                          : visibleOrder.status === "closed"
                            ? "充值订单已关闭"
                            : "支付未完成"}
                      </div>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${formatOrderStatusMeta(visibleOrder.status).toneClass}`}
                      >
                        {formatOrderStatusMeta(visibleOrder.status).label}
                      </span>
                    </div>

                    <dl className="mt-4 divide-y divide-slate-100 border-y border-slate-100 text-[12.5px] tnum dark:divide-slate-800 dark:border-slate-800">
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-slate-500 dark:text-slate-400">订单号</dt>
                        <dd className="font-mono text-[12px] text-slate-700 dark:text-slate-300">
                          {visibleOrder.orderNo}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-slate-500 dark:text-slate-400">金额</dt>
                        <dd className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          ¥{formatCny(visibleOrder.amountCny)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-slate-500 dark:text-slate-400">方式</dt>
                        <dd className="text-slate-700 dark:text-slate-300">
                          {formatChannelLabel(visibleOrder.channel)}
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-5 flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          epochRef.current += 1;
                          setActiveOrder(null);
                          setNotice(null);
                          paidNotifiedRef.current = null;
                        }}
                        className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-blue-700"
                      >
                        重新发起充值
                      </button>
                      <button
                        type="button"
                        onClick={onClose}
                        className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Amount & Channel Selection Form */
              <form onSubmit={handleCreateOrder}>
                <div className="space-y-4 px-5 py-4">
                  {/* Amount Presets */}
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <label className="text-[12.5px] font-medium text-slate-800 dark:text-slate-200">
                        选择充值金额
                      </label>
                      <span className="text-[11.5px] text-slate-400 dark:text-slate-500">
                        人民币 1:1 记账，永久有效
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 tnum sm:grid-cols-5">
                      {presets.map((preset) => {
                        const selected =
                          parsedAmountValid && Math.abs(parsedInputAmount - preset) < 0.001;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setAmountInput(String(preset));
                              setNotice(null);
                            }}
                            className={`rounded-lg border py-2 font-mono text-[13px] font-semibold transition-colors ${
                              selected
                                ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300"
                                : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-blue-700"
                            }`}
                          >
                            ¥{preset}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Custom RMB Input */}
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <label
                        htmlFor="gateway-recharge-amount"
                        className="text-[12.5px] font-medium text-slate-800 dark:text-slate-200"
                      >
                        自定义金额
                      </label>
                      <span className="text-[11.5px] text-slate-400 tnum dark:text-slate-500">
                        ¥{minCny} – ¥{maxCny.toLocaleString()}，最多两位小数
                      </span>
                    </div>
                    <div className="relative mt-1.5">
                      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-[14px] font-medium text-slate-400">
                        ¥
                      </span>
                      <input
                        id="gateway-recharge-amount"
                        type="text"
                        inputMode="decimal"
                        value={amountInput}
                        onChange={(e) => {
                          const next = e.target.value.replace(/[^\d.]/g, "");
                          setAmountInput(next);
                          setNotice(null);
                        }}
                        placeholder={`输入 ${minCny} - ${maxCny} 金额`}
                        disabled={effectiveSubmitting || walletFrozen}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white pr-3 pl-7 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-[13.5px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  {/* Payment Method Selector */}
                  <div>
                    <span className="text-[12.5px] font-medium text-slate-800 dark:text-slate-200">
                      支付方式
                    </span>
                    <div
                      className={`mt-1.5 grid gap-2 ${
                        displayChannels.length === 1 ? "grid-cols-1" : "grid-cols-2"
                      }`}
                    >
                      {displayChannels.map((ch) => {
                        const selected = effectiveChannel === ch;
                        const isAlipay = ch === "alipay";
                        return (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => setChannel(ch)}
                            className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors ${
                              selected
                                ? isAlipay
                                  ? "border-blue-500 bg-blue-50/70 text-blue-700 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-300"
                                  : "border-emerald-500 bg-emerald-50/70 text-emerald-700 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-300"
                                : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  isAlipay ? "bg-blue-500" : "bg-emerald-500"
                                }`}
                              />
                              <span>{isAlipay ? "支付宝" : "微信支付"}</span>
                            </span>
                            {selected && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Honest Online Availability Action Area */}
                  {onlinePayAvailable ? (
                    <button
                      type="submit"
                      disabled={effectiveSubmitting || walletFrozen}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                    >
                      {effectiveSubmitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>创建订单中…</span>
                        </>
                      ) : (
                        <span>
                          {parsedAmountValid
                            ? `确认支付 ¥${formatCny(parsedInputAmount)}`
                            : "确认并前往支付"}
                        </span>
                      )}
                    </button>
                  ) : (
                    <div className="space-y-3 pt-1">
                      <div className="rounded-lg bg-amber-50/80 px-3 py-2.5 text-[12px] leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                        微信 / 支付宝收款通道接入中，现可先用充值码即时到账，或联系客服开通。
                      </div>

                      <button
                        type="button"
                        disabled
                        className="w-full cursor-not-allowed rounded-lg bg-slate-100 px-4 py-2.5 text-[13px] font-semibold text-slate-400 dark:bg-slate-800 dark:text-slate-500"
                      >
                        收款通道接入中
                      </button>

                      <div className="grid grid-cols-2 gap-2">
                        {cardShopUrl ? (
                          <a
                            href={cardShopUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                          >
                            <span>去小铺买充值码</span>
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab("code");
                              setNotice(null);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-emerald-700"
                          >
                            <Gift className="h-3.5 w-3.5" />
                            <span>改用充值码</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={
                            cardShopUrl
                              ? () => {
                                  setActiveTab("code");
                                  setNotice(null);
                                }
                              : handleEnterpriseClick
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          {cardShopUrl ? (
                            <>
                              <Gift className="h-3.5 w-3.5" />
                              <span>已有码直接兑换</span>
                            </>
                          ) : (
                            <>
                              <Building2 className="h-3.5 w-3.5" />
                              <span>对公充值</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer Support Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-5 py-3 text-[12px] dark:border-slate-800 dark:bg-slate-950/35">
                  <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <span>
                      客服 QQ：<span className="font-mono font-medium">{supportQq}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy("modal-qq-online", supportQq)}
                      className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {copiedTarget === "modal-qq-online" ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>
                        {copiedTarget === "modal-qq-online"
                          ? "已复制"
                          : copyFailedTarget === "modal-qq-online"
                            ? "复制失败"
                            : "复制"}
                      </span>
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    {cardShopUrl && (
                      <a
                        href={cardShopUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        <span>在线购码</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </a>
                    )}
                    {onlinePayAvailable && (
                      <button
                        type="button"
                        onClick={handleEnterpriseClick}
                        className="text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                      >
                        企业对公充值
                      </button>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>
        )}

        {/* TAB 2: REDEMPTION CODE */}
        {activeTab === "code" && (
          <form onSubmit={handleRedeemSubmit}>
            {cardShopUrl && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-blue-50/45 px-5 py-3.5 dark:border-slate-800 dark:bg-blue-950/20">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    在线买充值码，付款后自动发码
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                    小铺内认准「中转雷达自营」RP- 充值码，回本页粘贴即时到账
                  </p>
                </div>
                <a
                  href={cardShopUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                >
                  <span>去小铺买码</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>
            )}

            <div className="space-y-4 px-5 py-5">
              <div>
                <label
                  htmlFor="gateway-modal-redeem-code"
                  className="text-[12.5px] font-medium text-slate-800 dark:text-slate-200"
                >
                  输入充值码
                </label>
                <div className="relative mt-1.5">
                  <Gift className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="gateway-modal-redeem-code"
                    ref={redeemInputRef}
                    type="text"
                    value={redeemCode}
                    onChange={(e) => {
                      setRedeemCode(e.target.value);
                      setNotice(null);
                    }}
                    placeholder="粘贴 RP-XXXX-XXXX-XXXX 充值码，兑换后立即到账"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={effectiveRedeeming || walletFrozen}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white pr-3 pl-9 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-[13px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                  人民币 1:1 记账，余额永久有效，全站主力模型通用。
                </p>
              </div>

              <button
                type="submit"
                disabled={effectiveRedeeming || walletFrozen}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
              >
                {effectiveRedeeming ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>兑换中…</span>
                  </>
                ) : (
                  <span>立即到账</span>
                )}
              </button>
            </div>

            {/* Footer Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-5 py-3 text-[12px] dark:border-slate-800 dark:bg-slate-950/35">
              <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span>
                  获取充值码 QQ：<span className="font-mono font-medium">{supportQq}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy("modal-qq-code", supportQq)}
                  className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  {copiedTarget === "modal-qq-code" ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>
                    {copiedTarget === "modal-qq-code"
                      ? "已复制"
                      : copyFailedTarget === "modal-qq-code"
                        ? "复制失败"
                        : "复制"}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-3">
                {cardShopUrl && (
                  <a
                    href={cardShopUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>在线购码</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={handleEnterpriseClick}
                  className="text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                >
                  企业对公充值
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
