import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { attemptChunkReloadOnce, isStaleChunkError } from "../lib/chunkRecovery";

interface ErrorBoundaryProps {
  children: ReactNode;
  scopeLabel?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Isolates render/runtime errors so a single modal or sub-view never collapses the entire app to a white screen.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep console telemetry for debugging without crashing the root tree
    console.error(`[ErrorBoundary:${this.props.scopeLabel || "app"}]`, error, info.componentStack);
    if (isStaleChunkError(error)) {
      attemptChunkReloadOnce();
    }
  }

  private handleReset = () => {
    if (isStaleChunkError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    const staleChunk = isStaleChunkError(this.state.error);
    const msg = staleChunk
      ? "站点刚发布了新版本，当前标签页仍指向旧版资源，刷新后即可恢复正常。"
      : this.state.error?.message || "页面渲染遇到意外错误";
    if (this.props.compact) {
      return (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-2xl border border-rose-200 bg-white p-4 shadow-2xl dark:border-rose-900 dark:bg-slate-900">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div className="min-w-0 flex-1 space-y-2 text-xs">
              <div className="font-bold text-slate-900 dark:text-white">
                {staleChunk
                  ? "发现新版本，请刷新页面"
                  : `${this.props.scopeLabel || "组件"} 已安全拦截异常（主页面未丢失）`}
              </div>
              <div
                className={
                  staleChunk
                    ? "text-slate-600 dark:text-slate-300"
                    : "break-all rounded bg-rose-50 px-2 py-1 font-mono text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                }
              >
                {msg}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={this.handleReset}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 font-semibold text-white hover:bg-blue-700"
                >
                  <RotateCcw className="h-3 w-3" /> {staleChunk ? "立即刷新" : "关闭并恢复"}
                </button>
                {!staleChunk && (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    刷新页面
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="mx-auto my-12 max-w-lg rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-slate-800 dark:bg-slate-900">
        <AlertTriangle className={`mx-auto h-8 w-8 ${staleChunk ? "text-amber-500" : "text-rose-600"}`} />
        <h2 className="mt-3 text-base font-bold text-slate-900 dark:text-white">
          {staleChunk ? "站点刚更新，请刷新获取最新版" : `${this.props.scopeLabel || "当前视图"} 加载遇到异常`}
        </h2>
        <p
          className={
            staleChunk
              ? "mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300"
              : "mt-1.5 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-rose-700 dark:bg-slate-950 dark:text-rose-300"
          }
        >
          {msg}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <RotateCcw className="h-3.5 w-3.5" /> {staleChunk ? "刷新页面" : "尝试恢复视图"}
          </button>
          <a
            href="/"
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            返回首页
          </a>
        </div>
      </div>
    );
  }
}
