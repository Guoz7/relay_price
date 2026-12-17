import { Link, useLocation } from "wouter";
import { SELECTION_TABS } from "../lib/nav";

/**
 * 选站页内分段导航：按模型选站 / 三旗舰横评 / 全模型库 / 避坑红黑榜 / 调价监控。
 * 数据来自 lib/nav.ts 的 SELECTION_TABS，当前高亮由路由推导；窄屏横向滚动。
 */
export function SelectionSubNav({ className = "" }: { className?: string }) {
  const [location] = useLocation();
  return (
    <nav aria-label="选站视图" className={`rp-no-print min-w-0 max-w-full ${className}`}>
      <div className="rp-no-scrollbar inline-flex min-w-0 max-w-full flex-nowrap items-center overflow-x-auto rounded-lg border border-slate-200/90 bg-slate-100/85 p-0.5 text-[12px] dark:border-slate-800 dark:bg-slate-900">
        {SELECTION_TABS.map((tab) => {
          const active = tab.isActive(location);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-2.5 py-1.5 sm:py-1 transition-colors ${
                active
                  ? "bg-white font-semibold text-blue-600 shadow-2xs dark:bg-slate-800 dark:text-blue-400"
                  : "font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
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
