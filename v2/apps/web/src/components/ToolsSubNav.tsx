import { Link, useLocation } from "wouter";
import { TOOLS_TABS } from "../lib/nav";

/**
 * 「实测与配置」页内分段导航：共用全局 shadcn/ui 分段轨道令牌（bg-muted + bg-card 激活态）。
 */
export function ToolsSubNav({ className = "" }: { className?: string }) {
  const [location] = useLocation();
  return (
    <nav aria-label="实测与配置视图" className={`rp-no-print min-w-0 max-w-full ${className}`}>
      <div className="rp-no-scrollbar inline-flex min-w-0 max-w-full flex-nowrap items-center overflow-x-auto rounded-lg border border-border bg-muted p-0.5 text-[12px]">
        {TOOLS_TABS.map((tab) => {
          const active = tab.isActive(location);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-2.5 py-1.5 sm:py-1 transition-colors ${
                active
                  ? "bg-card font-semibold text-primary shadow-2xs ring-1 ring-border dark:text-blue-400"
                  : "font-medium text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
