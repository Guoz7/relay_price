import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "./ui/sheet";
import { cn } from "../lib/utils";

export const DRAWER_SCROLL_AREA =
  "min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 [overflow-wrap:anywhere] [scrollbar-width:thin]";
export const DRAWER_CARD =
  "rounded-lg border border-slate-200/90 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900";
export const DRAWER_MUTED = "text-slate-500 dark:text-slate-400";
export const DRAWER_INK = "font-semibold text-slate-900 dark:text-slate-100";
const DRAWER_ACTION =
  "inline-flex min-h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 shadow-2xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40";
export const DRAWER_SECONDARY = `${DRAWER_ACTION} border border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 disabled:opacity-50`;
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
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="rp-no-scrollbar flex gap-5 overflow-x-auto border-b border-slate-200/80 px-5 dark:border-slate-800"
    >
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
          className={cn(
            "relative shrink-0 whitespace-nowrap px-0.5 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none",
            active === id
              ? "font-semibold text-slate-900 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-blue-600 dark:text-slate-100 dark:after:bg-blue-400"
              : `${DRAWER_MUTED} hover:text-slate-900 dark:hover:text-slate-100`,
          )}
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
  return (
    <Sheet open onOpenChange={(open) => { if (!open) close(); }}>
      <SheetContent className={cn("p-0", maxWidthClass)}>
        <SheetHeader className={cn(tabs && "border-b-0 pb-3")}>
          <SheetTitle>{title}</SheetTitle>
          {subtitle && <SheetDescription asChild><div className="mt-1.5 text-xs">{subtitle}</div></SheetDescription>}
        </SheetHeader>
        {tabs}
        {children}
        {footer && <SheetFooter className="text-xs">{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  );
}
