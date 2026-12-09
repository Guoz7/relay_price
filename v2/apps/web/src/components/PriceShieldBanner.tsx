import { useQueryClient } from "@tanstack/react-query";
import { Building2, Crown, Eye, EyeOff, Handshake, Lock, ShieldCheck } from "lucide-react";
import type { MaskedPreviewRow, PriceShieldMeta } from "@relay/shared";
import { appStore } from "../lib/store";

interface PriceShieldBannerProps {
  priceShield?: PriceShieldMeta | null;
  maskedPreviewRows?: MaskedPreviewRow[];
  compact?: boolean;
  contextLabel?: string;
}

export function PriceShieldBanner({
  priceShield,
  maskedPreviewRows,
  compact = false,
  contextLabel,
}: PriceShieldBannerProps) {
  const qc = useQueryClient();

  if (!priceShield || !priceShield.enabled) return null;
  if (priceShield.mode === "silent" && !priceShield.isSubscriber) return null;

  const bc = priceShield.businessContact;
  const showCount = priceShield.showShieldedCount && priceShield.shieldedCount > 0;
  const canToggleUnfiltered = priceShield.isSubscriber;

  const toggleUnfiltered = () => {
    appStore.setUnfilteredMode(!priceShield.unfilteredActive);
    void qc.invalidateQueries();
  };

  return (
    <div className="space-y-2.5">
      {/* Optional anonymized masked placeholder rows when admin selects `masked_rows` mode */}
      {priceShield.active && priceShield.mode === "masked_rows" && maskedPreviewRows && maskedPreviewRows.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-amber-200/80 bg-amber-50/40 dark:border-amber-900/50 dark:bg-amber-950/15">
          <div className="flex items-center justify-between border-b border-amber-200/70 px-3.5 py-2 text-[11.5px] font-semibold text-amber-800 dark:border-amber-900/50 dark:text-amber-200">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5" />
              以下超低价渠道已按市场稳定策略匿名遮蔽（隐藏域名与直达入口）
            </span>
            <span className="text-[11px] font-normal opacity-80">防低价扰乱市场 · 仅展示匿名区间</span>
          </div>
          <div className="divide-y divide-amber-200/50 dark:divide-amber-900/40">
            {maskedPreviewRows.map((row, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px]"
              >
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-amber-100 text-[11px] font-bold text-amber-700 dark:bg-amber-900/60 dark:text-amber-300">
                    <Lock className="h-3 w-3" />
                  </span>
                  <div>
                    <span className="font-semibold text-slate-800 dark:text-slate-100">{row.label}</span>
                    <span className="ml-2 rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      ***.***.***
                    </span>
                    <span className="ml-2 rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                      {row.reason}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[12px] font-semibold text-amber-700 dark:text-amber-300">
                    {row.priceBand}
                  </span>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("subscription", contextLabel)}
                    className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                  >
                    {bc.subscriptionLabel}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Market Stability & Commercial / Subscription Guidance Banner */}
      <div
        className={`relative overflow-hidden rounded-xl border ${
          priceShield.unfilteredActive
            ? "border-indigo-200/90 bg-indigo-50/70 dark:border-indigo-800/70 dark:bg-indigo-950/30"
            : "border-emerald-200/80 bg-gradient-to-r from-emerald-50/80 via-white to-blue-50/65 dark:border-emerald-900/60 dark:from-emerald-950/25 dark:via-slate-900 dark:to-blue-950/20"
        } ${compact ? "px-3 py-2" : "px-3.5 py-2.5"}`}
      >
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className={`mt-0.5 inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-lg ${
                priceShield.unfilteredActive
                  ? "bg-indigo-600 text-white"
                  : "bg-emerald-600 text-white"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">
                  {priceShield.unfilteredActive ? "专业订阅特权视图 · 已展示完整未遮蔽行情" : bc.headline}
                </span>
                {showCount && !priceShield.unfilteredActive && (
                  <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                    已保护性屏蔽 {priceShield.shieldedCount.toLocaleString()} 家超低价/受保护渠道
                  </span>
                )}
              </div>
              {!compact && (
                <p className="mt-0.5 text-[11.5px] leading-snug text-slate-600 dark:text-slate-300">
                  {priceShield.unfilteredActive
                    ? "你当前以专业订阅/管理员身份查看完整原始行情（包含被市场稳定策略遮蔽的低价与敏感域名）。公开普通访客仍受保护策略隔离。"
                    : bc.subline}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {canToggleUnfiltered && (
              <button
                type="button"
                onClick={toggleUnfiltered}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold transition ${
                  priceShield.unfilteredActive
                    ? "border-indigo-300 bg-indigo-600 text-white hover:bg-indigo-700 dark:border-indigo-700"
                    : "border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300"
                }`}
              >
                {priceShield.unfilteredActive ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" />
                    切回市场保护视图
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    查看完整行情（订阅特权）
                  </>
                )}
              </button>
            )}

            {!priceShield.unfilteredActive && (
              <>
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("enterprise", contextLabel)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs transition hover:bg-emerald-700"
                >
                  <Building2 className="h-3.5 w-3.5" />
                  {bc.enterpriseLabel || "企业采购 / 对公开票"}
                </button>
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("subscription", contextLabel)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs transition hover:bg-blue-700"
                >
                  <Crown className="h-3.5 w-3.5" />
                  {bc.subscriptionLabel}
                </button>
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("business", contextLabel)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 transition hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700"
                >
                  <Handshake className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  {bc.businessLabel}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
