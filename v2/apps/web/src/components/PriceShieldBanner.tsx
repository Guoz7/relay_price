import { useState } from "react";
import { Link } from "wouter";
import { Building2, ChevronDown, Handshake, ShieldAlert, ShieldCheck } from "lucide-react";
import type { MaskedPreviewRow, PriceShieldMeta } from "@relay/shared";
import { appStore } from "../lib/store";

interface PriceShieldBannerProps {
  priceShield?: PriceShieldMeta | null;
  maskedPreviewRows?: MaskedPreviewRow[];
  compact?: boolean;
  contextLabel?: string;
}

function resolveShieldCounts(priceShield?: PriceShieldMeta | null) {
  const shielded = Math.max(0, priceShield?.shieldedCount ?? 0);
  const lowWatch = Math.max(0, priceShield?.lowPriceWatchCount ?? 0);
  return { shielded, lowWatch, hasAny: shielded > 0 || lowWatch > 0 };
}

function buildShieldHeadline(shielded: number, lowWatch: number): string {
  if (shielded > 0 && lowWatch > 0) {
    return `${shielded.toLocaleString()} 家安全/风控黑名单已折叠 · ${lowWatch.toLocaleString()} 家低价观察（仍在主列表）`;
  }
  if (shielded > 0) {
    return `${shielded.toLocaleString()} 家安全/风控黑名单已折叠`;
  }
  return `${lowWatch.toLocaleString()} 家低价观察（仍在主列表）`;
}

function buildShieldDescription(shielded: number, lowWatch: number): string {
  if (shielded > 0 && lowWatch > 0) {
    return `已折叠的 ${shielded.toLocaleString()} 家站点命中安全/风控黑名单，不进入默认主列表；另有 ${lowWatch.toLocaleString()} 家低价观察站点仍保留在主列表中供透明比价，仅标注提醒核实汇率与稳定性。`;
  }
  if (shielded > 0) {
    return `这 ${shielded.toLocaleString()} 家站点因命中安全/风控黑名单（如跑路、恶意劫持或确认违规）从默认主列表折叠，并非因低价被隐藏。`;
  }
  return `这 ${lowWatch.toLocaleString()} 家站点报价显著低于同模型市场中位数，仍在主列表中完整展示，仅作低价观察提示，建议核实充值汇率与稳定性。`;
}

export function LowRiskWatchTrigger({
  priceShield,
  open,
  onToggle,
}: {
  priceShield?: PriceShieldMeta | null;
  open: boolean;
  onToggle: () => void;
}) {
  const { shielded, lowWatch, hasAny } = resolveShieldCounts(priceShield);
  if (!priceShield || !priceShield.enabled || !priceShield.showShieldedCount || !hasAny) {
    return null;
  }
  const label =
    shielded > 0 && lowWatch > 0
      ? `${shielded.toLocaleString()} 黑名单折叠 · ${lowWatch.toLocaleString()} 低价观察`
      : shielded > 0
        ? `${shielded.toLocaleString()} 黑名单已折叠`
        : `${lowWatch.toLocaleString()} 低价观察`;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      title={buildShieldHeadline(shielded, lowWatch)}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors tnum ${
        open
          ? "border-amber-500 bg-amber-600 text-white shadow-2xs"
          : "border-amber-200/90 bg-amber-50/75 text-amber-800 hover:border-amber-300 hover:bg-amber-100/80 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-300"
      }`}
    >
      <ShieldAlert className="h-3 w-3 shrink-0" />
      <span>{label}</span>
      <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

export function LowRiskWatchPanel({
  priceShield,
  maskedPreviewRows,
  onClose,
}: {
  priceShield?: PriceShieldMeta | null;
  maskedPreviewRows?: MaskedPreviewRow[];
  onClose?: () => void;
}) {
  const { shielded, lowWatch, hasAny } = resolveShieldCounts(priceShield);
  if (!priceShield || !priceShield.enabled || !priceShield.showShieldedCount || !hasAny) {
    return null;
  }
  const watchRows = maskedPreviewRows ?? [];
  return (
    <div className="overflow-hidden rounded-xl border border-amber-200/80 bg-amber-50/45 dark:border-amber-900/50 dark:bg-amber-950/15">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[11.5px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{buildShieldHeadline(shielded, lowWatch)}</span>
        </span>
        <div className="flex items-center gap-3">
          <Link href="/governance" className="font-semibold text-blue-700 hover:underline dark:text-blue-300">
            判定规则与审计 →
          </Link>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="font-medium text-amber-800/80 hover:text-amber-950 dark:text-amber-200"
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="border-t border-amber-200/70 dark:border-amber-900/50">
        <p className="px-3.5 py-1.5 text-[11.5px] leading-relaxed text-amber-900/85 dark:text-amber-100/85">
          {buildShieldDescription(shielded, lowWatch)}
        </p>
        {watchRows.length > 0 ? (
          <div className="divide-y divide-amber-200/50 dark:divide-amber-900/40">
            {watchRows.map((row, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{row.label}</span>
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    {row.grade}
                  </span>
                  <span className="rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                    {row.reason}
                  </span>
                </div>
                <span className="font-mono text-[11.5px] font-semibold text-amber-700 dark:text-amber-300">
                  {row.priceBand}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-3.5 pb-2.5 text-[11.5px] text-slate-500 dark:text-slate-400">
            当前视图未附带明细行，可在筛选中切换至「极客测试」或「全量原始榜」查看。
          </p>
        )}
      </div>
    </div>
  );
}

export function EnterpriseComplianceRow({
  priceShield,
  contextLabel,
}: {
  priceShield?: PriceShieldMeta | null;
  contextLabel?: string;
}) {
  if (!priceShield || !priceShield.enabled) return null;
  const bc = priceShield.businessContact;
  return (
    <div className="rp-no-print flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-3.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/45">
      <div className="flex items-center gap-2 min-w-0">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate font-semibold text-slate-800 dark:text-slate-200">{bc.headline}</span>
        <span className="hidden lg:inline truncate text-slate-500 dark:text-slate-400" title={bc.subline}>
          · {bc.subline}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => appStore.openInquiryModal("enterprise", contextLabel)}
          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-emerald-700"
        >
          <Building2 className="h-3 w-3 shrink-0" />
          <span>{bc.enterpriseLabel || "企业采购 / 对公开票"}</span>
        </button>
        <button
          type="button"
          onClick={() => appStore.openInquiryModal("business", contextLabel)}
          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <Handshake className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{bc.businessLabel}</span>
        </button>
      </div>
    </div>
  );
}

export function PriceShieldBanner({
  priceShield,
  maskedPreviewRows,
  compact = false,
  contextLabel,
}: PriceShieldBannerProps) {
  const [watchOpen, setWatchOpen] = useState(false);

  if (!priceShield || !priceShield.enabled) return null;

  const bc = priceShield.businessContact;
  const { shielded, lowWatch, hasAny } = resolveShieldCounts(priceShield);
  const showWatch = priceShield.showShieldedCount && hasAny;
  const watchRows = maskedPreviewRows ?? [];

  return (
    <div className="space-y-2.5">
      {/* 安全黑名单折叠与低价观察分离区：对所有人可见、可展开；不因付费而显示或隐藏 */}
      {showWatch && (
        <div className="overflow-hidden rounded-xl border border-amber-200/80 bg-amber-50/40 dark:border-amber-900/50 dark:bg-amber-950/15">
          <button
            type="button"
            aria-expanded={watchOpen}
            onClick={() => setWatchOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[11.5px] font-semibold text-amber-800 dark:text-amber-200"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5" />
              {buildShieldHeadline(shielded, lowWatch)}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-normal opacity-80">
              {watchOpen ? "收起" : "点击展开"}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${watchOpen ? "rotate-180" : ""}`} />
            </span>
          </button>

          {watchOpen && (
            <div className="border-t border-amber-200/70 dark:border-amber-900/50">
              <p className="px-3.5 py-2 text-[11.5px] leading-relaxed text-amber-900/90 dark:text-amber-100/90">
                {buildShieldDescription(shielded, lowWatch)} 判定规则与审计记录公开可查：
                <Link href="/governance" className="ml-1 font-semibold text-blue-700 hover:underline dark:text-blue-300">
                  治理与透明度 →
                </Link>
              </p>
              {watchRows.length > 0 ? (
                <div className="divide-y divide-amber-200/50 dark:divide-amber-900/40">
                  {watchRows.map((row, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{row.label}</span>
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          {row.grade}
                        </span>
                        <span className="rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                          {row.reason}
                        </span>
                      </div>
                      <span className="font-mono text-[12px] font-semibold text-amber-700 dark:text-amber-300">
                        {row.priceBand}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="px-3.5 pb-2.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                  当前视图未附带明细行，可在筛选中调整价格区间后查看。
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Main market stability & commercial guidance banner */}
      <div
        className={`relative overflow-hidden rounded-xl border border-emerald-200/80 bg-gradient-to-r from-emerald-50/80 via-white to-blue-50/65 dark:border-emerald-900/60 dark:from-emerald-950/25 dark:via-slate-900 dark:to-blue-950/20 ${
          compact ? "px-3 py-2" : "px-3.5 py-2.5"
        }`}
      >
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="mt-0.5 inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">{bc.headline}</span>
              {!compact && (
                <p className="mt-0.5 text-[11.5px] leading-snug text-slate-600 dark:text-slate-300">{bc.subline}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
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
              onClick={() => appStore.openInquiryModal("business", contextLabel)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 transition hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700"
            >
              <Handshake className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              {bc.businessLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
