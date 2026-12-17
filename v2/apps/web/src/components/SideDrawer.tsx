import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export const DRAWER_SCROLL_AREA =
  "min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 [overflow-wrap:anywhere] [scrollbar-width:thin]";
export const DRAWER_CARD =
  "rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900";
export const DRAWER_MUTED = "text-slate-500 dark:text-slate-400";
export const DRAWER_INK = "font-semibold text-slate-900 dark:text-slate-100";
const DRAWER_ACTION =
  "inline-flex min-h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500";
export const DRAWER_SECONDARY = `${DRAWER_ACTION} border border-slate-200 bg-white font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-300 disabled:opacity-50`;
export const DRAWER_PRIMARY = `${DRAWER_ACTION} bg-blue-600 font-semibold text-white hover:bg-blue-700 disabled:opacity-55`;

export function SideDrawerTabs<T extends string>({
  items,
  active,
  onChange,
  ariaLabel,
  idPrefix = "drawer-tab",
}: {
  items: ReadonlyArray<readonly [T, string]>;
  active: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  idPrefix?: string;
}) {
  return (
    <div role="tablist" aria-label={ariaLabel} className="rp-no-scrollbar flex gap-5 overflow-x-auto px-4 sm:gap-8 sm:px-6">
      {items.map(([id, label], index) => (
        <button
          key={id}
          type="button"
          id={`${idPrefix}-${id}`}
          role="tab"
          aria-selected={active === id}
          tabIndex={active === id ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={(e) => {
            const next =
              e.key === "ArrowRight"
                ? index + 1
                : e.key === "ArrowLeft"
                  ? index - 1
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? items.length - 1
                      : null;
            if (next == null) return;
            e.preventDefault();
            const target = items[(next + items.length) % items.length];
            if (target) {
              onChange(target[0]);
              document.getElementById(`${idPrefix}-${target[0]}`)?.focus();
            }
          }}
          className={`relative shrink-0 whitespace-nowrap px-0.5 pt-1 pb-3 text-[13px] font-semibold transition-colors focus-visible:-outline-offset-2 ${
            active === id
              ? "text-blue-700 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-blue-600 dark:text-blue-300 dark:after:bg-blue-400"
              : `${DRAWER_MUTED} hover:text-blue-500`
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function SideDrawer({
  title,
  subtitle,
  close,
  tabs,
  footer,
  maxWidthClass = "max-w-[620px]",
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  close: () => void;
  tabs?: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const overflow = document.body.style.overflow;
    if (!dialog.open) {
      dialog.showModal();
    }
    document.body.style.overflow = "hidden";
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = overflow;
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className={`fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full ${maxWidthClass} overflow-hidden border-0 bg-white p-0 text-slate-700 shadow-2xl backdrop:bg-slate-950/30 backdrop:backdrop-blur-[2px] dark:bg-slate-900 dark:text-slate-200`}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 border-b border-slate-200/80 bg-linear-to-b from-blue-50/60 to-transparent dark:border-slate-800 dark:from-blue-950/35">
          <div className="flex items-start justify-between gap-3 px-4 py-4 sm:px-6 sm:py-5">
            <div className="min-w-0">
              <h2 id={titleId} className={`text-base tracking-tight [overflow-wrap:anywhere] sm:text-lg ${DRAWER_INK}`}>
                {title}
              </h2>
              {subtitle && (
                <div className={`mt-1.5 text-xs leading-5 [overflow-wrap:anywhere] ${DRAWER_MUTED}`}>{subtitle}</div>
              )}
            </div>
            <button
              type="button"
              aria-label="关闭抽屉"
              className="grid size-9 shrink-0 place-items-center rounded-full border border-slate-200/80 bg-white text-slate-500 shadow-2xs transition-colors hover:border-blue-200 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-blue-400"
              onClick={close}
            >
              <X className="size-4" />
            </button>
          </div>
          {tabs}
        </div>
        {children}
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 bg-white px-4 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-xs shadow-[0_-4px_16px_rgba(15,23,42,0.03)] sm:px-6 dark:border-slate-800 dark:bg-slate-900 [&>*]:min-h-9 sm:[&>*]:px-4">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
