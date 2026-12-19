export function RouteLoadingFallback() {
  return (
    <div
      role="status"
      className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-600 transition-opacity delay-150 duration-150 starting:opacity-0 dark:text-slate-300 motion-reduce:duration-0"
    >
      <span
        aria-hidden="true"
        className="size-4 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin"
      />
      正在加载页面…
    </div>
  );
}
