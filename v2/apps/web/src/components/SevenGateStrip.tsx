import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "wouter";
import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Globe,
  HelpCircle,
  Layers,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  formatRelativeTime,
  type EvidenceGrade,
  type Gate1Policy,
  type GateStatusItem,
  type SevenGatePassport,
} from "@relay/shared";

interface CanonicalGateMeta {
  gate: number;
  key: GateStatusItem["key"];
  circled: string;
  shortLabel: string;
  fullLabel: string;
  defaultTtlHours: number;
}

const CANONICAL_GATES: readonly CanonicalGateMeta[] = [
  { gate: 1, key: "window", circled: "①", shortLabel: "开窗", fullLabel: "开窗策略", defaultTtlHours: 168 },
  { gate: 2, key: "model", circled: "②", shortLabel: "模型", fullLabel: "模型与路由", defaultTtlHours: 24 },
  { gate: 3, key: "rate", circled: "③", shortLabel: "汇率", fullLabel: "充值汇率", defaultTtlHours: 72 },
  { gate: 4, key: "activity", circled: "④", shortLabel: "活跃", fullLabel: "调用活跃", defaultTtlHours: 48 },
  { gate: 5, key: "perf", circled: "⑤", shortLabel: "速度/缓存", fullLabel: "速度与真缓存", defaultTtlHours: 48 },
  { gate: 6, key: "trial", circled: "⑥", shortLabel: "试用", fullLabel: "试用与起充", defaultTtlHours: 168 },
  { gate: 7, key: "support", circled: "⑦", shortLabel: "售后", fullLabel: "售后与状态页", defaultTtlHours: 336 },
];

const PAY_METHOD_LABELS: Record<string, string> = {
  alipay: "支付宝",
  ali: "支付宝",
  zfb: "支付宝",
  "支付宝": "支付宝",
  wechat: "微信支付",
  wxpay: "微信支付",
  weixin: "微信支付",
  wx: "微信支付",
  "微信": "微信支付",
  "微信支付": "微信支付",
  stripe: "Stripe",
  card: "银行卡",
  credit_card: "银行卡",
  unionpay: "银联",
  usdt: "USDT",
  crypto: "加密货币",
  epay: "易支付",
  card_key: "卡密兑换",
  card_shop: "发卡网",
  redeem: "兑换码",
  paypal: "PayPal",
};

function translatePayMethod(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  return PAY_METHOD_LABELS[clean.toLowerCase()] || PAY_METHOD_LABELS[clean] || clean;
}

function formatTtlShort(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "";
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24}d`;
  return `${Math.round(hours)}h`;
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

function resolveOrderedGates(passport: SevenGatePassport): Array<{
  meta: CanonicalGateMeta;
  item: GateStatusItem;
}> {
  const byGate = new Map<number, GateStatusItem>();
  const byKey = new Map<GateStatusItem["key"], GateStatusItem>();
  for (const g of passport.gates || []) {
    byGate.set(g.gate, g);
    byKey.set(g.key, g);
  }
  return CANONICAL_GATES.map((meta) => {
    const found = byGate.get(meta.gate) || byKey.get(meta.key);
    const item: GateStatusItem = found ?? {
      gate: meta.gate,
      key: meta.key,
      label: meta.shortLabel,
      grade: "L-D",
      status: "unknown",
      summary: "暂无验证证据",
      detail: null,
      probedAt: null,
      ttlHours: meta.defaultTtlHours,
      expired: false,
    };
    return { meta, item };
  });
}

function getDotClass(item: GateStatusItem): string {
  if (item.status === "fail") {
    return "bg-rose-500 ring-1 ring-rose-600/20 dark:bg-rose-500 dark:ring-rose-400/30";
  }
  if (item.status === "pass" && item.grade === "L-A") {
    return "bg-emerald-500 ring-1 ring-emerald-600/20 dark:bg-emerald-400 dark:ring-emerald-300/30";
  }
  if (item.status === "pass" && item.grade === "L-B") {
    return "bg-blue-500 ring-1 ring-blue-600/20 dark:bg-blue-400 dark:ring-blue-300/30";
  }
  if (item.status === "warn") {
    return "border-2 border-amber-400 bg-amber-50 dark:border-amber-400 dark:bg-amber-950/60";
  }
  if (item.grade === "L-C") {
    return "border-2 border-slate-400 bg-white dark:border-slate-500 dark:bg-slate-900";
  }
  // L-D or unknown: muted gray dot with subtle slash & ring
  return "bg-slate-200 ring-1 ring-slate-300/90 dark:bg-slate-700 dark:ring-slate-600 [background-image:linear-gradient(135deg,transparent_43%,rgba(100,116,139,0.5)_43%,rgba(100,116,139,0.5)_57%,transparent_57%)]";
}

function getGradeBadgeMeta(grade: EvidenceGrade): { label: string; shortDesc: string; cls: string } {
  switch (grade) {
    case "L-A":
      return {
        label: "L-A",
        shortDesc: "实测铁证",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80",
      };
    case "L-B":
      return {
        label: "L-B",
        shortDesc: "多源交叉",
        cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/90 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/80",
      };
    case "L-C":
      return {
        label: "L-C",
        shortDesc: "接口自报",
        cls: "bg-amber-50/90 text-amber-800 ring-1 ring-amber-200/90 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/75",
      };
    case "L-D":
    default:
      return {
        label: "L-D",
        shortDesc: "未知/降级",
        cls: "bg-slate-100 text-slate-500 ring-1 ring-slate-200/90 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
      };
  }
}

function getStatusPillMeta(status: GateStatusItem["status"]): { label: string; cls: string } {
  switch (status) {
    case "pass":
      return {
        label: "通过",
        cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      };
    case "warn":
      return {
        label: "留意",
        cls: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
      };
    case "fail":
      return {
        label: "预警",
        cls: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
      };
    default:
      return {
        label: "待验",
        cls: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
      };
  }
}

export interface SevenGateStripProps {
  passport?: SevenGatePassport;
  compact?: boolean;
}

export function SevenGateStrip({ passport, compact = false }: SevenGateStripProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    width: number;
    above: boolean;
  } | null>(null);

  const isOpen = hoverOpen || pinnedOpen;

  const clearHoverTimer = () => {
    if (hoverCloseTimer.current) {
      clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  };

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(352, Math.max(260, vw - 16));
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const spaceBelow = vh - rect.bottom;
    const above = spaceBelow < 360 && rect.top > spaceBelow;
    const top = above ? Math.max(8, rect.top - 8) : Math.min(vh - 8, rect.bottom + 8);
    setCoords({ left, top, width, above });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleScrollOrResize = () => updatePosition();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinnedOpen(false);
        setHoverOpen(false);
      }
    };
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setPinnedOpen(false);
      setHoverOpen(false);
    };

    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    return () => {
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => () => clearHoverTimer(), []);

  if (!passport) return null;

  const ordered = resolveOrderedGates(passport);
  const expiredCount = ordered.filter((g) => g.item.expired).length;

  const handleTriggerEnter = () => {
    clearHoverTimer();
    updatePosition();
    setHoverOpen(true);
  };

  const handleTriggerLeave = () => {
    clearHoverTimer();
    hoverCloseTimer.current = setTimeout(() => {
      setHoverOpen(false);
    }, 140);
  };

  const handlePanelEnter = () => {
    clearHoverTimer();
  };

  const handlePanelLeave = () => {
    clearHoverTimer();
    hoverCloseTimer.current = setTimeout(() => {
      setHoverOpen(false);
    }, 120);
  };

  const handleToggleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    clearHoverTimer();
    updatePosition();
    setPinnedOpen((prev) => {
      const next = !prev;
      if (!next) setHoverOpen(false);
      return next;
    });
  };

  return (
    <span className="inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggleClick}
        onMouseEnter={handleTriggerEnter}
        onMouseLeave={handleTriggerLeave}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={`7 关确定性体检：${passport.passCount}/7 通过${passport.failCount > 0 ? `，${passport.failCount} 项预警` : ""}`}
        title="悬停或点击查看「7 关确定性体检报告卡」（开窗 · 模型 · 汇率 · 活跃 · 速度/缓存 · 试用 · 售后）"
        className={`inline-flex shrink-0 items-center rounded-md border transition-colors ${
          isOpen
            ? "border-blue-300 bg-blue-50/90 dark:border-blue-700 dark:bg-blue-950/60"
            : passport.failCount > 0
              ? "border-rose-200/80 bg-rose-50/40 hover:border-rose-300 hover:bg-rose-50/80 dark:border-rose-900/60 dark:bg-rose-950/25 dark:hover:border-rose-800"
              : passport.strictVerified
                ? "border-emerald-200/90 bg-emerald-50/60 hover:border-emerald-300 dark:border-emerald-800/80 dark:bg-emerald-950/35"
                : "border-slate-200/80 bg-slate-50/75 hover:border-slate-300 hover:bg-white dark:border-slate-700/80 dark:bg-slate-800/70 dark:hover:border-slate-600"
        } ${compact ? "gap-1 px-1.5 py-[2px]" : "gap-1.5 px-2 py-0.5"}`}
      >
        <span className="inline-flex items-center gap-[3px]">
          {ordered.map(({ meta, item }) => (
            <span
              key={meta.key}
              className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full transition-transform ${getDotClass(item)} ${
                item.expired ? "opacity-65 outline outline-1 outline-dashed outline-amber-500/80 outline-offset-[1px]" : ""
              }`}
              aria-hidden="true"
            />
          ))}
        </span>
        <span
          className={`tnum font-mono leading-none ${
            compact ? "text-[10px]" : "text-[10.5px]"
          } ${
            passport.strictVerified
              ? "font-bold text-emerald-700 dark:text-emerald-300"
              : passport.failCount > 0
                ? "font-semibold text-rose-700 dark:text-rose-300"
                : "font-medium text-slate-500 dark:text-slate-400"
          }`}
        >
          {passport.passCount}/7
        </span>
      </button>

      {isOpen &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="7 关确定性体检报告卡"
            onMouseEnter={handlePanelEnter}
            onMouseLeave={handlePanelLeave}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${coords.width}px`,
              transform: coords.above ? "translateY(-100%)" : undefined,
              maxHeight: "calc(100vh - 24px)",
            }}
            className="z-50 flex flex-col overflow-hidden rounded-xl border border-slate-200/95 bg-white shadow-xl ring-1 ring-slate-950/5 dark:border-slate-700/90 dark:bg-slate-900 dark:ring-white/10"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/85 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/75">
              <div className="flex items-center gap-1.5 min-w-0">
                <ShieldCheck
                  className={`h-3.5 w-3.5 shrink-0 ${
                    passport.strictVerified
                      ? "text-emerald-600 dark:text-emerald-400"
                      : passport.failCount > 0
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-blue-600 dark:text-blue-400"
                  }`}
                />
                <span className="truncate text-[12px] font-bold text-slate-900 dark:text-white">
                  7 关确定性体检报告卡
                </span>
                {passport.strictVerified && (
                  <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-[1px] text-[10px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                    严验
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5 tnum">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  {passport.passCount}/7 通过
                </span>
                {passport.failCount > 0 && (
                  <span className="rounded bg-rose-50 px-1 py-[1px] text-[10px] font-bold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                    {passport.failCount} 预警
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPinnedOpen(false);
                    setHoverOpen(false);
                  }}
                  aria-label="关闭体检报告卡"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="overflow-y-auto px-3 py-2 space-y-1.5">
              {passport.supportGrade === "NONE" && (
                <div className="flex items-start gap-1.5 rounded-lg border border-rose-200/90 bg-rose-50/90 px-2.5 py-1.5 text-[11px] font-semibold leading-snug text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/60 dark:text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                  <span>⚠ 三无风险站：未检测到客服群、工单、文档或状态页</span>
                </div>
              )}

              {expiredCount > 0 && (
                <div className="flex items-center gap-1.5 rounded-lg border border-amber-200/85 bg-amber-50/80 px-2.5 py-1 text-[10.5px] font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/45 dark:text-amber-300">
                  <Clock className="h-3 w-3 shrink-0" />
                  <span>其中 {expiredCount} 项证据已过保鲜期·待复验，已自动降级</span>
                </div>
              )}

              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {ordered.map(({ meta, item }) => {
                  const gradeMeta = getGradeBadgeMeta(item.grade);
                  const relTime = formatRelativeTime(item.probedAt);
                  const ttlShort = formatTtlShort(item.ttlHours);
                  return (
                    <div key={meta.key} className="py-1.5 first:pt-0.5 last:pb-0.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${getDotClass(item)}`}
                            aria-hidden="true"
                          />
                          <span className="shrink-0 text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
                            {meta.circled} {item.label || meta.shortLabel}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center rounded px-1 py-[1px] font-mono text-[9.5px] font-bold leading-none ${gradeMeta.cls}`}
                          >
                            {gradeMeta.label}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {item.expired ? (
                            <span className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-amber-100/90 px-1.5 py-[1px] text-[9.5px] font-semibold text-amber-800 dark:bg-amber-950/80 dark:text-amber-300">
                              已过保鲜期·待复验
                            </span>
                          ) : (
                            <span className="whitespace-nowrap text-[10px] text-slate-400 dark:text-slate-500 tnum">
                              {relTime ? `${relTime}` : ttlShort ? `保鲜 ${ttlShort}` : ""}
                            </span>
                          )}
                        </div>
                      </div>
                      <div
                        className={`mt-0.5 pl-4 text-[11px] leading-snug break-words ${
                          item.status === "fail"
                            ? "font-medium text-rose-700 dark:text-rose-300"
                            : item.status === "warn"
                              ? "text-amber-800 dark:text-amber-300"
                              : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {item.summary}
                      </div>
                      {item.detail && item.detail !== item.summary && (
                        <div className="mt-0.5 pl-4 text-[10.5px] leading-snug text-slate-400 dark:text-slate-500 break-words">
                          {item.detail}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Legend Footer */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 bg-slate-50/75 px-3 py-1.5 text-[10px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  L-A 实测
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-blue-500" />
                  L-B 交叉
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full border-[1.5px] border-amber-400 bg-amber-50" />
                  L-C/留意
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-slate-300 dark:bg-slate-600" />
                  L-D 未知
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  预警
                </span>
              </div>
              <Link
                href="/governance#evidence-constitution"
                onClick={() => {
                  setPinnedOpen(false);
                  setHoverOpen(false);
                }}
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                证据规则 →
              </Link>
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}

export interface SevenGateDetailCardProps {
  passport: SevenGatePassport;
  defaultExpanded?: boolean;
}

export function SevenGateDetailCard({ passport, defaultExpanded = true }: SevenGateDetailCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const ordered = resolveOrderedGates(passport);
  const payLabels = Array.from(
    new Set((passport.payMethods || []).map(translatePayMethod).filter(Boolean)),
  );
  const hasFrictionBadges =
    passport.registrationEnabled === false ||
    passport.registrationEnabled === true ||
    passport.emailVerify === true ||
    passport.turnstile === true ||
    passport.hasStatusPage ||
    payLabels.length > 0;

  return (
    <section
      aria-label="7 关确定性体检护照"
      className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900"
    >
      {/* Ultra-Compact Single-Line Header + Inline Dots + Friction/Payment Facts */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 bg-slate-50/75 px-3 py-2 dark:bg-slate-950/55 ${
          expanded ? "border-b border-slate-200/80 dark:border-slate-800" : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
              passport.strictVerified
                ? "bg-emerald-100/90 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                : passport.failCount > 0
                  ? "bg-rose-100/90 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
                  : "bg-blue-100/90 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
            }`}
          >
            {passport.failCount > 0 ? (
              <ShieldAlert className="h-3.5 w-3.5" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
          </span>
          <h2 className="text-[12.5px] font-bold text-slate-900 dark:text-white">
            7 关确定性体检护照
          </h2>
          <span className="inline-flex items-center rounded bg-slate-200/75 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-slate-700 tnum dark:bg-slate-800 dark:text-slate-200">
            {passport.passCount}/7 通过
          </span>
          {passport.failCount > 0 && (
            <span className="inline-flex items-center rounded bg-rose-100/90 px-1.5 py-0.5 text-[10.5px] font-bold text-rose-700 tnum dark:bg-rose-950/70 dark:text-rose-300">
              {passport.failCount} 项预警
            </span>
          )}
          {passport.strictVerified && (
            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100/90 px-1.5 py-0.5 text-[10.5px] font-bold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
              <CheckCircle2 className="h-3 w-3" /> 严验通过
            </span>
          )}
          {passport.supportGrade === "NONE" && !expanded && (
            <span className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80">
              <AlertTriangle className="h-2.5 w-2.5" /> 三无风险站
            </span>
          )}
          {!expanded && (
            <span
              className="hidden md:inline-flex items-center gap-1 rounded-md border border-slate-200/80 bg-white/90 px-1.5 py-0.5 text-[10px] text-slate-500 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-400"
              title="①开窗 ②模型 ③汇率 ④活跃 ⑤速度 ⑥试用 ⑦售后"
            >
              {ordered.map(({ meta, item }) => (
                <span key={meta.key} className="inline-flex items-center gap-0.5 whitespace-nowrap">
                  <span className={`inline-block h-1.5 w-1.5 rounded-full ${getDotClass(item)}`} />
                  <span>{meta.shortLabel}</span>
                </span>
              ))}
            </span>
          )}

          {hasFrictionBadges && (
            <>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
              <div className="flex flex-wrap items-center gap-1">
                {passport.registrationEnabled === false && (
                  <span className="inline-flex items-center rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80">
                    暂停注册
                  </span>
                )}
                {passport.registrationEnabled === true && (
                  <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75">
                    开放注册
                  </span>
                )}
                {passport.emailVerify === true && (
                  <span className="inline-flex items-center rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/80">
                    需邮箱
                  </span>
                )}
                {passport.turnstile === true && (
                  <span className="inline-flex items-center rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/80">
                    含人机验证
                  </span>
                )}
                {passport.hasStatusPage &&
                  (isSafeHttpUrl(passport.statusPageUrl) ? (
                    <a
                      href={passport.statusPageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200/80 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/80"
                    >
                      <span>状态页</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : (
                    <span className="inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/80">
                      有状态页
                    </span>
                  ))}
                {payLabels.map((pay) => (
                  <span
                    key={pay}
                    className="inline-flex items-center rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200/85 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  >
                    {pay}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/governance#evidence-constitution"
            className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
            title="按四级证据（L-A 实测 / L-B 交叉 / L-C 自报 / L-D 未知）与保鲜期 TTL 逐项核验，过期自动降级"
          >
            证据规则 →
          </Link>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <span>{expanded ? "收起" : "展开 7 关明细"}</span>
            {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Compact Mandatory Red Alert Strip when supportGrade === "NONE" */}
      {expanded && passport.supportGrade === "NONE" && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-rose-200/90 bg-rose-50/90 px-3 py-1.5 text-[11px] font-semibold text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/55 dark:text-rose-200"
        >
          <span className="inline-flex items-center gap-1">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
            <span>三无风险站：未检测到客服群、工单、文档或状态页</span>
          </span>
          {passport.supportSummary && (
            <span className="break-words font-normal text-rose-700/90 dark:text-rose-300/90">
              （{passport.supportSummary}）
            </span>
          )}
        </div>
      )}

      {/* High-Density 7-Row Structured Audit Matrix (stacked cleanly on mobile, aligned 5-col on sm+) */}
      {expanded && (
        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
        {ordered.map(({ meta, item }) => {
          const gradeMeta = getGradeBadgeMeta(item.grade);
          const statusMeta = getStatusPillMeta(item.status);
          const relTime = formatRelativeTime(item.probedAt);
          const ttlShort = formatTtlShort(item.ttlHours);

          const statusBadge = item.expired ? (
            <span className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-amber-100 px-1.5 py-[1px] text-[10px] font-bold text-amber-800 dark:bg-amber-950/80 dark:text-amber-300">
              <Clock className="h-2.5 w-2.5" /> 过期待复验
            </span>
          ) : (
            <span
              className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] font-semibold ${statusMeta.cls}`}
            >
              {statusMeta.label}
            </span>
          );

          return (
            <div
              key={meta.key}
              className={`flex min-w-0 flex-col gap-1.5 px-3 py-2 text-[11.5px] transition-colors sm:flex-row sm:items-center sm:gap-x-2.5 sm:gap-y-1 sm:py-1.5 ${
                item.status === "fail"
                  ? "bg-rose-50/45 dark:bg-rose-950/25"
                  : item.expired
                    ? "bg-amber-50/35 dark:bg-amber-950/15"
                    : "hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
              }`}
            >
              {/* Mobile top header bar (unwraps via sm:contents on desktop to keep exact 5-col alignment) */}
              <div className="flex min-w-0 items-center justify-between gap-2 sm:contents">
                <div className="flex min-w-0 items-center gap-1.5 sm:contents">
                  {/* Col 1: Gate indicator + name (fixed width on desktop for instant vertical scanning) */}
                  <div className="flex min-w-0 items-center gap-1.5 sm:w-[92px] sm:shrink-0">
                    <span
                      className={`inline-block h-2 w-2 shrink-0 rounded-full ${getDotClass(item)}`}
                      aria-hidden="true"
                    />
                    <span className="truncate font-bold text-slate-900 dark:text-white">
                      {meta.circled} {item.label || meta.fullLabel}
                    </span>
                  </div>

                  {/* Col 2: Evidence Grade Pill */}
                  <span
                    className={`inline-flex shrink-0 items-center justify-center rounded px-1.5 py-[1px] font-mono text-[10px] font-bold leading-tight sm:w-[86px] ${gradeMeta.cls}`}
                    title={`${gradeMeta.label} · ${gradeMeta.shortDesc}`}
                  >
                    {gradeMeta.label}·{gradeMeta.shortDesc.replace(/\/.*/, "")}
                  </span>
                </div>

                {/* Mobile-only right-aligned status pill */}
                <div className="flex shrink-0 justify-end sm:hidden">{statusBadge}</div>
              </div>

              {/* Col 3: Summary + inline detail (full-width wrapped on mobile, single tight line on desktop) */}
              <div className="min-w-0 break-words leading-snug sm:flex-1">
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  {item.summary}
                </span>
                {item.detail && item.detail !== item.summary && (
                  <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    · {item.detail}
                  </span>
                )}
              </div>

              {/* Col 4: Compact TTL + freshness */}
              {(ttlShort || relTime) && (
                <span className="text-[10.5px] text-slate-400 dark:text-slate-500 tnum sm:shrink-0 sm:whitespace-nowrap">
                  {ttlShort ? `TTL ${ttlShort}` : ""}
                  {ttlShort && relTime ? " · " : ""}
                  {relTime || ""}
                </span>
              )}

              {/* Col 5: Desktop Status Pill */}
              <div className="hidden sm:flex sm:w-[86px] sm:shrink-0 sm:justify-end">
                {statusBadge}
              </div>
            </div>
          );
        })}
        </div>
      )}
    </section>
  );
}

export interface SmartGateActionButtonProps {
  passport?: SevenGatePassport;
  domain: string;
  siteToken?: string;
  name: string;
  onOpenPreview: () => void;
  onOpenCompanion: () => void;
  onOpenOutbound: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * STRICT OPUS GATE 1 IRON RULE:
 * NEVER render misleading「站内预览/开窗」when gate1Policy !== "OPEN".
 */
export function SmartGateActionButton({
  passport,
  name,
  onOpenPreview,
  onOpenCompanion,
  onOpenOutbound,
  compact = false,
  className = "",
}: SmartGateActionButtonProps) {
  const gate1Item = passport?.gates?.find((g) => g.gate === 1 || g.key === "window");
  const effectivePolicy: Gate1Policy =
    !passport || gate1Item?.expired ? "UNKNOWN" : passport.gate1Policy;
  const detailText = passport?.gate1Detail?.trim() || gate1Item?.detail?.trim() || "";

  const sizeCls = compact
    ? "h-[26px] box-border px-2 text-[11px] rounded-md gap-1 font-medium"
    : "px-3.5 py-2 text-xs rounded-xl gap-1.5 font-bold shadow-xs";

  if (effectivePolicy === "OPEN") {
    return (
      <button
        type="button"
        data-gate1-policy="OPEN"
        onClick={onOpenPreview}
        title={detailText ? `站内预览 ${name}：${detailText}` : `已预探允许站内嵌框，点击站内预览 ${name}`}
        className={`inline-flex items-center whitespace-nowrap bg-blue-600 text-white transition-colors hover:bg-blue-700 dark:bg-blue-600 dark:hover:bg-blue-500 ${sizeCls} ${className}`}
      >
        <Globe className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        <span>站内预览</span>
      </button>
    );
  }

  if (effectivePolicy === "COMPANION") {
    return (
      <button
        type="button"
        data-gate1-policy="COMPANION"
        onClick={onOpenCompanion}
        title={
          detailText
            ? `存在 SameSite Cookie，用伴侣真窗原生登录不掉线（${detailText}）`
            : "存在 SameSite Cookie，用伴侣真窗原生登录不掉线"
        }
        className={`inline-flex items-center whitespace-nowrap bg-indigo-600 text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 ${sizeCls} ${className}`}
      >
        <AppWindow className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        <span>伴侣真窗</span>
      </button>
    );
  }

  if (
    effectivePolicy === "BLOCKED" ||
    effectivePolicy === "CF_SHIELD" ||
    effectivePolicy === "REDIRECT"
  ) {
    const fallbackReason =
      effectivePolicy === "CF_SHIELD"
        ? "需过 CF 验证，请直达官网访问"
        : effectivePolicy === "REDIRECT"
          ? "站点存在外域跳转，请直达官网访问"
          : "站点禁止嵌框（X-Frame-Options / CSP），请直达官网访问";
    return (
      <button
        type="button"
        data-gate1-policy={effectivePolicy}
        onClick={onOpenOutbound}
        title={detailText || fallbackReason}
        className={`inline-flex items-center whitespace-nowrap border border-slate-300/90 bg-slate-100 text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-slate-600 dark:hover:bg-slate-700 ${sizeCls} ${className}`}
      >
        <ExternalLink className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        <span>{compact ? "直达官网" : "直达官网 ↗"}</span>
      </button>
    );
  }

  if (effectivePolicy === "TIMEOUT") {
    return (
      <button
        type="button"
        data-gate1-policy="TIMEOUT"
        onClick={onOpenOutbound}
        title={detailText ? `入口超时，可用性未确认（${detailText}）` : "入口超时，可用性未确认"}
        className={`inline-flex items-center whitespace-nowrap border border-slate-200/90 bg-slate-50 text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-200 ${sizeCls} ${className}`}
      >
        <HelpCircle className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        <span>尝试访问 ↗</span>
      </button>
    );
  }

  // UNKNOWN or missing passport: still opens the in-site MiniBrowser (iframe + companion + 4-window tiling)
  const historyEmbedOk = detailText.includes("无嵌框拦截") && !passport?.turnstile;
  return (
    <button
      type="button"
      data-gate1-policy="UNKNOWN"
      onClick={onOpenCompanion}
      title={
        detailText
          ? `点击在站内小窗打开 ${name}（支持网页嵌框、伴侣真窗与 4 窗同屏试水；${detailText}）`
          : `点击在站内小窗打开 ${name}（支持网页嵌框、伴侣真窗与 4 窗同屏试水）`
      }
      className={`inline-flex items-center whitespace-nowrap border border-slate-200/90 bg-white text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/70 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:bg-blue-950/50 dark:hover:text-blue-300 ${sizeCls} ${className}`}
    >
      <span className="relative inline-flex shrink-0 items-center justify-center">
        <Layers className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        {historyEmbedOk && (
          <span
            className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-teal-500 ring-1 ring-white dark:ring-slate-900"
            aria-hidden="true"
          />
        )}
      </span>
      <span>站内开窗</span>
    </button>
  );
}
