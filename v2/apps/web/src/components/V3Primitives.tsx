import type { ReactNode } from "react";

/**
 * Unified V3 Workspace Frame — binds directly to global shadcn/ui Card & Border tokens.
 * Internal sections divide via crisp 1px hairlines (`border-b border-border`)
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
      className={`${overflowVisible ? "overflow-visible" : "overflow-hidden"} rounded-xl border border-border bg-card text-card-foreground shadow-xs ${className}`}
    >
      {children}
    </section>
  );
}

/**
 * Compact V3 Page Header Bar — shared across all workspace pages.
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
      className={`flex flex-col gap-2.5 border-b border-border bg-card px-3.5 py-3 sm:px-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          {leading}
          {title != null && (
            <div className="min-w-0">
              <h1 className="text-[16px] sm:text-[17.5px] font-semibold tracking-tight text-foreground leading-snug">
                {title}
              </h1>
              {subtitle != null && (
                <p className="mt-0.5 text-[12px] text-muted-foreground leading-snug">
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-muted-foreground tnum">
          {meta}
        </div>
      )}
    </header>
  );
}

/**
 * Layer-1 V3 Control Toolbar — unified `bg-muted/55` recessed surface across all pages.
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
      className={`rp-no-print flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/55 px-3 sm:px-4 py-2 ${className}`}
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
 * Unified V3 Segmented Control — binds directly to global `bg-muted` track + `bg-card` active pill.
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
      className={`rp-no-scrollbar inline-flex max-w-full shrink-0 items-center overflow-x-auto rounded-lg border border-border/75 bg-muted p-0.5 text-[11.5px] ${className}`}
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
                ? "bg-card font-semibold text-primary shadow-2xs ring-1 ring-border dark:text-blue-300"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {opt.icon}
            <span>{opt.label}</span>
            {showCount && (
              <span
                className={`rounded px-1 text-[10px] leading-tight ${
                  active
                    ? "bg-blue-50 text-primary dark:bg-blue-950/60 dark:text-blue-300"
                    : "bg-background/80 text-muted-foreground"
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
  hidden?: boolean;
}

const KPI_TONE_CLS: Record<NonNullable<V3KpiItem["tone"]>, string> = {
  neutral: "text-foreground",
  blue: "text-primary dark:text-blue-400",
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
      className={`grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border border-b border-border bg-card ${className}`}
    >
      {visible.map((item) => (
        <div key={item.label} className="px-3.5 py-2.5 min-w-0" title={item.hint}>
          <div className="text-[11px] font-medium text-muted-foreground truncate">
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
      className={`flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/60 px-3.5 sm:px-4 py-2 ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <h2 className="text-[13px] font-semibold text-foreground truncate">
          {title}
        </h2>
        {typeof count === "number" && count > 0 && (
          <span className="rounded bg-secondary px-1.5 py-[1px] font-mono text-[10.5px] font-semibold text-secondary-foreground tnum">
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
        : "text-foreground";
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {icon != null && <div className="text-muted-foreground">{icon}</div>}
      <p className={`text-[13.5px] font-semibold ${titleCls}`}>{title}</p>
      {description != null && (
        <p className="max-w-md text-[12px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      )}
      {action != null && <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}

/**
 * Quiet hairline footer strip inside a V3WorkspaceFrame (shared across primary pillars).
 */
export function V3WorkspaceFooter({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <footer
      className={`flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/35 px-3.5 py-2.5 text-[12px] text-muted-foreground sm:px-4 ${className}`}
    >
      {children}
    </footer>
  );
}
