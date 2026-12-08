import { Lock, LogIn, ShieldCheck, Sparkles, UserPlus } from "lucide-react";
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
  title = "登录后解锁完整比价与真实直达链接",
  subtitle = "为防止恶意爬虫与同行批量拖库，全库 22,320 家站点比价、17,754 款模型检索、站点详情、站内开窗与真实域名解锁仅对免费注册用户开放。",
  compact = false,
  previewCount,
  totalAvailable,
  reason,
}: AuthGateWallProps) {
  const gateReason = reason || title;

  if (compact) {
    return (
      <div className="relative overflow-hidden rounded-2xl border border-blue-200/80 bg-gradient-to-b from-white via-blue-50/40 to-slate-50/90 px-5 py-7 text-center shadow-xs dark:border-blue-900/60 dark:from-slate-900 dark:via-blue-950/25 dark:to-slate-950">
        <div className="mx-auto inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800">
          <Lock className="h-3 w-3" />
          <span>
            {previewCount != null && totalAvailable != null
              ? `当前为未登录预览（仅展示前 ${previewCount} 条示例 · 剩余 ${Math.max(0, totalAvailable - previewCount).toLocaleString()} 家已锁定）`
              : "未登录预览模式"}
          </span>
        </div>

        <h3 className="mt-3 text-[17px] font-bold tracking-tight text-slate-900 dark:text-white">{title}</h3>
        <p className="mx-auto mt-1.5 max-w-xl text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
          {subtitle}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => appStore.openAuthGate(gateReason, "register")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2.5 text-[13px] font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
          >
            <UserPlus className="h-4 w-4" />
            <span>10 秒免费注册解锁全库</span>
          </button>
          <button
            type="button"
            onClick={() => appStore.openAuthGate(gateReason, "login")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-[13px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <LogIn className="h-4 w-4" />
            <span>已有账号登录</span>
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            需常用真实邮箱 + Cloudflare 人机验证
          </span>
          <span className="inline-flex items-center gap-1">
            <Sparkles className="h-3.5 w-3.5 text-blue-500" />
            零知识加密同步你的站点与 API Key
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto my-8 max-w-2xl rounded-2xl border border-slate-200/90 bg-white p-8 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 ring-1 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-400 dark:ring-blue-900">
        <Lock className="h-6 w-6" />
      </div>

      <h2 className="mt-4 text-xl font-bold tracking-tight text-slate-900 dark:text-white">{title}</h2>
      <p className="mx-auto mt-2 max-w-lg text-[13.5px] leading-relaxed text-slate-500 dark:text-slate-400">
        {subtitle}
      </p>

      <div className="mt-5 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="text-[12px] font-bold text-slate-800 dark:text-slate-100">全库实时比价</div>
          <div className="mt-0.5 text-[11px] text-slate-500">22,320 家收录站点 · 17,754 款模型自由筛选排序</div>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="text-[12px] font-bold text-slate-800 dark:text-slate-100">真实地址与开窗</div>
          <div className="mt-0.5 text-[11px] text-slate-500">按需解锁真实域名、4 窗同屏试水与一键测 Key</div>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="text-[12px] font-bold text-slate-800 dark:text-slate-100">避坑与调价监控</div>
          <div className="mt-0.5 text-[11px] text-slate-500">完整实测红黑榜、降价捡漏与多站并排横评</div>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => appStore.openAuthGate(gateReason, "register")}
          className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-6 py-2.5 text-sm font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
        >
          <UserPlus className="h-4 w-4" />
          <span>免费注册并立即解锁</span>
        </button>
        <button
          type="button"
          onClick={() => appStore.openAuthGate(gateReason, "login")}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <LogIn className="h-4 w-4" />
          <span>登录已有账号</span>
        </button>
      </div>

      <p className="mt-4 text-[11px] text-slate-400">
        注册需常用真实邮箱（拦截临时邮箱）并完成 Cloudflare Turnstile 人机验证 · 同网络每日限注册 2 个账号
      </p>
    </div>
  );
}
