import type { ReactNode } from "react";

/**
 * Unified V3 Workspace Frame — matches MarketPage V3's calm elevated single-surface canvas.
 * Internal sections divide via crisp 1px hairlines (`border-b border-slate-100 dark:border-slate-800`)
 * rather than nested card-in-card boxes.
 */
export function V3WorkspaceFrame({
  children,
  className = "",
  overflowVisible = false,
}: {
  children: ReactNode;
  className?: string;
  overflowVisible?: boolean;
}) {
  return (
    <section
      className={`${overflowVisible ? "overflow-visible" : "overflow-hidden"} rounded-2xl border border-slate-200/90 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900 ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * Compact V3 Page Header Bar — replaces bulky marketing hero banners with a crisp 1-2 line
 * structural bar pairing navigation/title on the left with high-density KPIs or primary actions on the right.
 */
export function V3PageHeader({
  title,
  subtitle,
  leading,
  actions,
  meta,
  className = "",
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={`flex flex-col gap-2.5 border-b border-slate-100 px-3.5 py-3 sm:px-4 dark:border-slate-800 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          {leading}
          {title != null && (
            <div className="min-w-0">
              <h1 className="text-[16px] sm:text-[17.5px] font-semibold tracking-tight text-slate-900 dark:text-white leading-snug">
                {title}
              </h1>
              {subtitle != null && (
                <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400 leading-snug">
                  {subtitle}
                </p>
              )}
            </div>
          )}
        </div>
        {actions != null && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">{actions}</div>
        )}
      </div>
      {meta != null && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-slate-600 dark:text-slate-300 tnum">
          {meta}
        </div>
      )}
    </header>
  );
}

/**
 * Layer-1 V3 Control Toolbar — identical density and background token to MarketPage V3's toolbar.
 */
export function V3Toolbar({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rp-no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3 sm:px-4 py-2 dark:border-slate-800 dark:bg-slate-950/40 ${className}`}
    >
      {children}
    </div>
  );
}

export interface V3SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number | null;
  icon?: ReactNode;
  title?: string;
}

/**
 * Unified V3 Segmented Control — matches MarketPage V3 sort/view/filter pills.
 * Automatically suppresses zero counts when `hideZeroCount` is true (default).
 */
export function V3SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  hideZeroCount = true,
  className = "",
}: {
  options: ReadonlyArray<V3SegmentOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  hideZeroCount?: boolean;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`rp-no-scrollbar inline-flex max-w-full shrink-0 items-center overflow-x-auto rounded-lg bg-slate-200/65 p-0.5 text-[11.5px] ring-1 ring-slate-900/5 dark:bg-slate-800/90 dark:ring-white/5 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const showCount =
          typeof opt.count === "number" &&
          Number.isFinite(opt.count) &&
          (!hideZeroCount || opt.count > 0);
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors tnum ${
              active
                ? "bg-white font-semibold text-blue-700 shadow-xs ring-1 ring-slate-900/8 dark:bg-slate-700 dark:text-blue-300 dark:ring-white/10"
                : "text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-slate-100"
            }`}
          >
            {opt.icon}
            <span>{opt.label}</span>
            {showCount && (
              <span
                className={`rounded px-1 text-[10px] leading-tight ${
                  active
                    ? "bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-300"
                    : "bg-slate-200/70 text-slate-500 dark:bg-slate-700/80 dark:text-slate-400"
                }`}
              >
                {opt.count!.toLocaleString()}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export interface V3KpiItem {
  label: string;
  value: ReactNode;
  tone?: "neutral" | "blue" | "emerald" | "amber" | "rose";
  hint?: string;
  /** Hide item entirely if secondary metric is zero/empty */
  hidden?: boolean;
}

const KPI_TONE_CLS: Record<NonNullable<V3KpiItem["tone"]>, string> = {
  neutral: "text-slate-900 dark:text-white",
  blue: "text-blue-600 dark:text-blue-400",
  emerald: "text-emerald-600 dark:text-emerald-400",
  amber: "text-amber-600 dark:text-amber-400",
  rose: "text-rose-600 dark:text-rose-400",
};

/**
 * Flat hairline KPI metric strip (no nested card borders).
 */
export function V3KpiStrip({
  items,
  className = "",
}: {
  items: ReadonlyArray<V3KpiItem>;
  className?: string;
}) {
  const visible = items.filter((item) => !item.hidden);
  if (visible.length === 0) return null;
  return (
    <div
      className={`grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 border-b border-slate-100 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900 ${className}`}
    >
      {visible.map((item) => (
        <div key={item.label} className="px-3.5 py-2.5 min-w-0" title={item.hint}>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
            {item.label}
          </div>
          <div
            className={`mt-0.5 text-[16px] sm:text-[17px] font-semibold leading-tight tnum truncate ${
              KPI_TONE_CLS[item.tone ?? "neutral"]
            }`}
          >
            {item.value}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Calm flat section header inside a V3WorkspaceFrame.
 */
export function V3SectionHeader({
  title,
  count,
  right,
  className = "",
}: {
  title: ReactNode;
  count?: number | null;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 sm:px-4 py-2 dark:border-slate-800 dark:bg-slate-950/35 ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <h2 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate">
          {title}
        </h2>
        {typeof count === "number" && count > 0 && (
          <span className="rounded bg-slate-200/75 px-1.5 py-[1px] font-mono text-[10.5px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
            {count.toLocaleString()}
          </span>
        )}
      </div>
      {right != null && <div className="flex items-center gap-1.5 shrink-0">{right}</div>}
    </div>
  );
}

/**
 * Calm honest empty/error block inside a V3WorkspaceFrame.
 */
export function V3EmptyState({
  icon,
  title,
  description,
  action,
  tone = "neutral",
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  tone?: "neutral" | "amber" | "rose";
}) {
  const titleCls =
    tone === "rose"
      ? "text-rose-700 dark:text-rose-300"
      : tone === "amber"
        ? "text-amber-800 dark:text-amber-300"
        : "text-slate-800 dark:text-slate-100";
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {icon != null && <div className="text-slate-400 dark:text-slate-500">{icon}</div>}
      <p className={`text-[13.5px] font-semibold ${titleCls}`}>{title}</p>
      {description != null && (
        <p className="max-w-md text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
          {description}
        </p>
      )}
      {action != null && <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
