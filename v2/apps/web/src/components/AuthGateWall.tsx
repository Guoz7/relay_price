import { Lock } from "lucide-react";
import { appStore } from "../lib/store";

interface AuthGateWallProps {
  title?: string;
  subtitle?: string;
  compact?: boolean;
  previewCount?: number;
  totalAvailable?: number;
  reason?: string;
}

export function AuthGateWall({
  title = "登录后查看完整内容",
  subtitle = "登录或免费注册后即可查看完整列表、真实网址并同步你的站点与 Key。",
  compact = false,
  previewCount,
  totalAvailable,
  reason,
}: AuthGateWallProps) {
  const gateReason = reason || title;

  if (compact) {
    return (
      <div className="rounded-xl border border-slate-200/90 bg-white px-5 py-6 text-center shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        {previewCount != null && totalAvailable != null && (
          <div className="mx-auto mb-2 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <Lock className="h-3 w-3" />
            <span>
              当前预览前 {previewCount} 条 · 其余 {Math.max(0, totalAvailable - previewCount).toLocaleString()} 条需登录查看
            </span>
          </div>
        )}
        <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white">{title}</h3>
        <p className="mx-auto mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => appStore.openAuthGate(gateReason, "register")}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
          >
            注册
          </button>
          <button
            type="button"
            onClick={() => appStore.openAuthGate(gateReason, "login")}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            登录
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto my-8 max-w-md rounded-xl border border-slate-200/90 bg-white px-6 py-7 text-center shadow-2xs dark:border-slate-800 dark:bg-slate-900">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        <Lock className="h-5 w-5" />
      </div>
      <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">{title}</h2>
      <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{subtitle}</p>
      <div className="mt-5 flex items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => appStore.openAuthGate(gateReason, "register")}
          className="rounded-lg bg-blue-600 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
        >
          注册
        </button>
        <button
          type="button"
          onClick={() => appStore.openAuthGate(gateReason, "login")}
          className="rounded-lg border border-slate-200 bg-white px-5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          登录
        </button>
      </div>
    </div>
  );
}
