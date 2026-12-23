import type { ReactElement } from "react";

export interface NormalizedPayMethod {
  key: string;
  label: string;
  shortLabel: string;
  priority: number;
}

const CANONICAL_METHODS: Record<string, NormalizedPayMethod> = {
  alipay: { key: "alipay", label: "支付宝", shortLabel: "支付宝", priority: 1 },
  wechat: { key: "wechat", label: "微信支付", shortLabel: "微信", priority: 2 },
  usdt: { key: "usdt", label: "USDT", shortLabel: "USDT", priority: 3 },
  stripe: { key: "stripe", label: "Stripe", shortLabel: "Stripe", priority: 4 },
  paypal: { key: "paypal", label: "PayPal", shortLabel: "PayPal", priority: 5 },
  apple_pay: { key: "apple_pay", label: "Apple Pay", shortLabel: "Apple Pay", priority: 6 },
  card_shop: { key: "card_shop", label: "发卡网", shortLabel: "发卡网", priority: 7 },
  card: { key: "card", label: "银行卡", shortLabel: "银行卡", priority: 8 },
  exchange_code: { key: "exchange_code", label: "兑换码", shortLabel: "兑换码", priority: 9 },
  bank_transfer: { key: "bank_transfer", label: "银行转账", shortLabel: "银行转账", priority: 10 },
  epay: { key: "epay", label: "易支付", shortLabel: "易支付", priority: 11 },
  online: { key: "online", label: "在线支付", shortLabel: "在线付", priority: 20 },
};

const PAY_METHOD_ALIAS: Record<string, string> = {
  alipay: "alipay",
  支付宝: "alipay",
  wechat: "wechat",
  wechat_pay: "wechat",
  wxpay: "wechat",
  wx: "wechat",
  weixin: "wechat",
  微信: "wechat",
  微信支付: "wechat",
  usdt: "usdt",
  crypto: "usdt",
  trc20: "usdt",
  erc20: "usdt",
  加密货币: "usdt",
  stripe: "stripe",
  paypal: "paypal",
  card_shop: "card_shop",
  faka: "card_shop",
  发卡网: "card_shop",
  自助发卡: "card_shop",
  apple_pay: "apple_pay",
  applepay: "apple_pay",
  "apple pay": "apple_pay",
  card: "card",
  credit_card: "card",
  visa: "card",
  mastercard: "card",
  unionpay: "card",
  银行卡: "card",
  信用卡: "card",
  exchange_code: "exchange_code",
  cdk: "exchange_code",
  redeem: "exchange_code",
  兑换码: "exchange_code",
  卡密: "exchange_code",
  bank_transfer: "bank_transfer",
  bank: "bank_transfer",
  银行转账: "bank_transfer",
  对公转账: "bank_transfer",
  epay: "epay",
  易支付: "epay",
  online: "online",
  topup: "online",
  online_topup: "online",
  在线支付: "online",
  在线充值: "online",
};

const EXTRA_LABEL_ZH: Record<string, string> = {
  suixingpay: "随行付",
  monero: "Monero",
};

function canonicalizeKey(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, "_");
  return PAY_METHOD_ALIAS[cleaned] ?? PAY_METHOD_ALIAS[raw.trim()] ?? cleaned;
}

export function normalizePayMethods(methods?: readonly string[] | null): NormalizedPayMethod[] {
  if (!methods || methods.length === 0) return [];
  const seen = new Set<string>();
  const out: NormalizedPayMethod[] = [];

  for (const rawItem of methods) {
    const raw = String(rawItem ?? "").trim();
    if (!raw || raw.startsWith("{") || raw.startsWith("[")) continue;
    const key = canonicalizeKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const known = CANONICAL_METHODS[key];
    if (known) {
      out.push(known);
    } else {
      const label = EXTRA_LABEL_ZH[key] ?? raw;
      out.push({
        key,
        label,
        shortLabel: label.length > 6 ? label.slice(0, 6) : label,
        priority: 15,
      });
    }
  }

  out.sort((a, b) => a.priority - b.priority);
  return out;
}

export function PayMethodLogo({
  methodKey,
  size = 14,
}: {
  methodKey: string;
  size?: number;
}): ReactElement {
  const key = canonicalizeKey(methodKey);
  const svgProps = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    className: "inline-block shrink-0 select-none",
    "aria-hidden": true as const,
    focusable: false as const,
  };

  switch (key) {
    case "alipay":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#1677FF" />
          <path
            d="M12 4.7V8.8M5.8 8.8H18.2M7.3 12H16.5M15.8 12C14.3 15.8 10.6 18.2 5.7 19.1M8.5 12.6C10.8 15.6 14.3 17.7 19 19"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "wechat":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#07C160" />
          <path
            d="M12 4.7C7.4 4.7 3.8 7.7 3.8 11.5C3.8 13.6 4.9 15.5 6.7 16.8L5.7 19.5L8.9 18C9.9 18.3 10.9 18.4 12 18.4C16.6 18.4 20.2 15.4 20.2 11.5C20.2 7.7 16.6 4.7 12 4.7Z"
            fill="#FFFFFF"
          />
          <path
            d="M8.3 11.6L10.9 14.1L16.1 9.2"
            fill="none"
            stroke="#07C160"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "usdt":
      return (
        <svg {...svgProps}>
          <circle cx="12" cy="12" r="12" fill="#26A17B" />
          <rect x="6.4" y="5.6" width="11.2" height="2.4" rx="0.8" fill="#FFFFFF" />
          <rect x="10.7" y="7.4" width="2.6" height="11.5" rx="0.8" fill="#FFFFFF" />
          <ellipse
            cx="12"
            cy="12"
            rx="6.4"
            ry="2"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.65"
          />
        </svg>
      );

    case "stripe":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#635BFF" />
          <path
            d="M15.7 8.4C15.1 7.1 13.7 6.4 12 6.4C9.7 6.4 8.2 7.6 8.2 9.3C8.2 11.1 10 11.7 12.2 12.2C14.6 12.7 16.3 13.5 16.3 15.5C16.3 17.5 14.5 18.7 11.8 18.7C9.8 18.7 8.3 17.9 7.5 16.6"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "paypal":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#0070BA" />
          <path
            d="M10.8 18.6L12.4 9.5H15.5C17.2 9.5 18.2 10.5 17.9 12.1C17.6 13.8 16.3 14.8 14.3 14.8H12.4"
            fill="none"
            stroke="#7FD1FF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M7.9 18L9.9 6.2H14C16.2 6.2 17.4 7.4 17 9.4C16.6 11.6 15 12.8 12.6 12.8H9.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "apple_pay":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#111827" />
          <rect
            x="0.5"
            y="0.5"
            width="23"
            height="23"
            rx="5"
            fill="none"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="1"
          />
          <path
            d="M14.1 4.4C13.2 4.5 12.1 5.1 11.6 5.9C11.1 6.7 11 7.6 11.1 8.2C12.1 8.3 13.2 7.7 13.7 6.9C14.2 6.1 14.4 5.2 14.1 4.4Z"
            fill="#FFFFFF"
          />
          <path
            d="M17 15.6C16.5 16.8 16.2 17.3 15.5 18.3C14.6 19.4 13.6 19.6 12.6 19.1C12 18.8 11.6 18.8 11 19.1C9.9 19.6 9 19.3 8.1 18.2C6.6 16.2 5.9 13.1 7.2 10.9C8 9.5 9.4 8.8 10.7 8.8C11.6 8.8 12.2 9.3 12.7 9.3C13.2 9.3 14 8.7 15.1 8.8C16 8.8 17 9.2 17.6 10.1C15.4 11.3 15.8 14.3 17.8 15.1C17.6 15.3 17.3 15.5 17 15.6Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "card":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#334155" />
          <rect
            x="0.5"
            y="0.5"
            width="23"
            height="23"
            rx="5"
            fill="none"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="1"
          />
          <rect
            x="4.5"
            y="6.8"
            width="15"
            height="10.4"
            rx="1.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.75"
          />
          <rect x="4.5" y="9.8" width="15" height="2.1" fill="#FFFFFF" />
          <path d="M7.2 14.4H10.6" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );

    case "bank_transfer":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#475569" />
          <rect
            x="0.5"
            y="0.5"
            width="23"
            height="23"
            rx="5"
            fill="none"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="1"
          />
          <path d="M4.8 9.6L12 5.2L19.2 9.6H4.8Z" fill="#FFFFFF" />
          <path
            d="M7.3 11.4V16.2M12 11.4V16.2M16.7 11.4V16.2M5.2 18.2H18.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );

    case "card_shop":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#F59E0B" />
          <path
            d="M4.6 8.3C4.6 7.4 5.3 6.7 6.2 6.7H17.8C18.7 6.7 19.4 7.4 19.4 8.3V10.1C18.3 10.1 17.5 10.9 17.5 12C17.5 13.1 18.3 13.9 19.4 13.9V15.7C19.4 16.6 18.7 17.3 17.8 17.3H6.2C5.3 17.3 4.6 16.6 4.6 15.7V13.9C5.7 13.9 6.5 13.1 6.5 12C6.5 10.9 5.7 10.1 4.6 10.1V8.3Z"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M9.6 10.2H14.4M9.6 13.8H13.2"
            stroke="#FFFFFF"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );

    case "exchange_code":
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#8B5CF6" />
          <path
            d="M4.8 8.3C4.8 7.4 5.5 6.7 6.4 6.7H17.6C18.5 6.7 19.2 7.4 19.2 8.3V10.1C18.1 10.1 17.3 10.9 17.3 12C17.3 13.1 18.1 13.9 19.2 13.9V15.7C19.2 16.6 18.5 17.3 17.6 17.3H6.4C5.5 17.3 4.8 16.6 4.8 15.7V13.9C5.9 13.9 6.7 13.1 6.7 12C6.7 10.9 5.9 10.1 4.8 10.1V8.3Z"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M11.6 7.4V16.6"
            stroke="#FFFFFF"
            strokeWidth="1.5"
            strokeDasharray="1.8 1.8"
            strokeLinecap="round"
          />
          <circle cx="14.9" cy="12" r="1.2" fill="#FFFFFF" />
        </svg>
      );

    case "epay":
    case "online":
    default:
      return (
        <svg {...svgProps}>
          <rect width="24" height="24" rx="5.5" fill="#0EA5E9" />
          <rect
            x="4.8"
            y="6.2"
            width="13.8"
            height="11.6"
            rx="2.1"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.8"
          />
          <path
            d="M14.2 10.4H19.1V13.6H14.2C13.3 13.6 12.6 12.9 12.6 12C12.6 11.1 13.3 10.4 14.2 10.4Z"
            fill="#FFFFFF"
          />
        </svg>
      );
  }
}

export function PaymentMethodBadges({
  methods,
  max = 2,
  compact = false,
  iconOnly = false,
}: {
  methods?: readonly string[] | null;
  max?: number;
  compact?: boolean;
  iconOnly?: boolean;
}): ReactElement | null {
  const normalized = normalizePayMethods(methods);
  if (normalized.length === 0) return null;

  const visible = normalized.slice(0, Math.max(1, max));
  const extraCount = normalized.length - visible.length;
  const fullTooltip = `支持支付方式：${normalized.map((m) => m.label).join("、")}`;

  if (iconOnly) {
    const iconSize = compact ? 13 : 14;
    return (
      <span
        className="inline-flex shrink-0 items-center gap-[3px]"
        title={fullTooltip}
        aria-label={fullTooltip}
      >
        <span className="inline-flex items-center -space-x-[2px]">
          {visible.map((m) => (
            <span
              key={m.key}
              className="inline-flex rounded-[4px] ring-1 ring-white dark:ring-slate-900"
            >
              <PayMethodLogo methodKey={m.key} size={iconSize} />
            </span>
          ))}
        </span>
        {extraCount > 0 && (
          <span className="text-[10px] font-medium leading-none text-slate-400 tabular-nums dark:text-slate-500">
            +{extraCount}
          </span>
        )}
      </span>
    );
  }

  const logoSize = compact ? 13 : 14;
  const chipCls = compact
    ? "inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200/80 bg-slate-50/85 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-slate-700 dark:border-slate-700/80 dark:bg-slate-800/75 dark:text-slate-200"
    : "inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/85 bg-slate-50/90 px-2 py-0.5 text-[11px] font-medium leading-tight text-slate-700 dark:border-slate-700/85 dark:bg-slate-800/80 dark:text-slate-200";

  return (
    <span
      className="inline-flex flex-wrap items-center gap-1"
      title={fullTooltip}
      aria-label={fullTooltip}
    >
      {visible.map((m) => (
        <span key={m.key} className={chipCls}>
          <PayMethodLogo methodKey={m.key} size={logoSize} />
          <span>{compact ? m.shortLabel : m.label}</span>
        </span>
      ))}
      {extraCount > 0 && (
        <span className="inline-flex items-center whitespace-nowrap text-[10px] font-medium leading-none text-slate-400 tabular-nums dark:text-slate-500">
          +{extraCount}
        </span>
      )}
    </span>
  );
}
