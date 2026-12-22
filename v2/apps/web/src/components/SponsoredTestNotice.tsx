import { Link } from "wouter";

export const SPONSORED_TEST_SUBMIT_HREF =
  "/submit?kind=%E4%BE%9BKey%E5%AE%9E%E6%B5%8B%E8%AE%A4%E8%AF%81";

export interface SponsoredTestNoticeProps {
  compact?: boolean;
  className?: string;
}

export function SponsoredTestNotice({ compact = false, className = "" }: SponsoredTestNoticeProps) {
  return (
    <aside
      aria-label="站长免费公开送测说明"
      className={`border-b border-slate-100 bg-white dark:border-slate-800 dark:bg-slate-900 ${
        compact ? "px-3.5 py-2.5 sm:px-4" : "px-4 py-3"
      } ${className}`}
    >
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div
            className={
              compact
                ? "text-[12px] font-semibold text-slate-900 dark:text-slate-100"
                : "text-[13px] font-semibold text-slate-900 dark:text-slate-100"
            }
          >
            站长免费公开送测（仅登记意向）
          </div>
          <p
            className={
              compact
                ? "mt-0.5 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400"
                : "mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400"
            }
          >
            请先提交域名与分组，表单内不要填写 API Key。报告明确标注「站长送测」，包含真实失败结果，不承诺评级、不参与排名加权。
          </p>
        </div>
        <Link
          href={SPONSORED_TEST_SUBMIT_HREF}
          className="inline-flex shrink-0 items-center whitespace-nowrap text-[12px] font-semibold text-blue-600 transition-colors hover:text-blue-700 hover:underline dark:text-blue-400 dark:hover:text-blue-300"
        >
          申请免费送测 →
        </Link>
      </div>
    </aside>
  );
}
