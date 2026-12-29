import type { ReactNode } from "react";
import { Building2, ReceiptText, ShieldCheck, Sparkles } from "lucide-react";
import { Link } from "wouter";
import { stationMonogram } from "@relay/shared";
import { isMaskedDomain } from "../lib/api";
import { PARTNER_TIER_STYLE, resolvePartnerTier, type PartnerTier } from "../lib/partnerTier";
import { appStore } from "../lib/store";
import { PartnerTierBadge } from "./PartnerTierBadge";
import { StationBrandAvatar } from "./StationBrandMark";

export interface UnifiedRating {
  /**
   * @deprecated Legacy 3.0–5.0 mapping of `score`. It is NOT a user review rating
   * (review coverage in the snapshot is 0%), so new UI must show `badgeText` instead of stars.
   * Kept only so LeaderboardPage / CommandSearch keep compiling.
   */
  stars: number;
  /** Algorithmic 0–100 recommendation score (integer). */
  score: number;
  /** Honest badge copy: `推荐 73`, or `预警` when a probe found anomalies. */
  badgeText: string;
  label: string;
  tone: "verified" | "good" | "normal" | "caution" | "warn";
  tooltip: string;
}

/**
 * Unified recommendation score shared across `/`, `/stations`, `/model/:slug`, `/trust`, and search.
 * It is an algorithmic 0–100 composite (probe uptime, domain age, price transparency, …), never a user review.
 */
export function getUnifiedRating(score: number, verifLevel = "L0", grade?: string): UnifiedRating {
  const safeScore = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 55;
  const shownScore = Math.round(safeScore);
  const isVerified = verifLevel === "L2+" || verifLevel === "L4+";
  const isWarn = verifLevel === "L2!";
  const gText = grade ? `${grade.toUpperCase()} 级 ` : "";
  const scoreTip = `算法综合分 ${gText}${safeScore.toFixed(1)} / 100（非用户评价）`;

  let rawStars: number;
  if (safeScore <= 74) {
    rawStars = 3.0 + ((Math.max(30, safeScore) - 30) / 44) * 1.7;
  } else {
    rawStars = 4.7 + ((Math.min(95, safeScore) - 74) / 21) * 0.3;
  }
  if (isVerified) rawStars += 0.1;
  const stars = Math.round(Math.max(3.0, Math.min(5.0, rawStars)) * 10) / 10;
  const base = { stars, score: shownScore, badgeText: `推荐 ${shownScore}` };

  if (isWarn) {
    return {
      ...base,
      stars: 3.0,
      badgeText: "预警",
      label: "谨慎 · 预警",
      tone: "warn",
      tooltip: `${scoreTip} · 站级探测曾发现异常或疑似降智，请先核查避坑`,
    };
  }
  if (isVerified && stars >= 4.2) {
    return {
      ...base,
      label: "站级已验",
      tone: "verified",
      tooltip: `${scoreTip} · 该站通过站级真实对话验证（不代表当前模型已单独实测）`,
    };
  }
  if (isVerified) {
    return {
      ...base,
      label: "站级验证偏弱",
      tone: "caution",
      tooltip: `${scoreTip} · 站级验证通过但近期稳定性偏弱`,
    };
  }
  if (stars >= 4.4) {
    return {
      ...base,
      label: "靠谱",
      tone: "good",
      tooltip: `${scoreTip} · 近 30 天公开巡检稳健，充值前建议先小额试跑`,
    };
  }
  if (stars >= 3.8) {
    return {
      ...base,
      label: "可备选",
      tone: "normal",
      tooltip: `${scoreTip} · 公开巡检表现常规，建议先小额试跑`,
    };
  }
  return {
    ...base,
    label: "谨慎试",
    tone: "caution",
    tooltip: `${scoreTip} · 历史稳定性或公开信息较弱，建议先 0 元或极小额试用`,
  };
}

/** Colour is reserved for real risk: only the warning tone is tinted, everything else stays neutral. */
const RATING_BADGE_STYLE: Record<UnifiedRating["tone"], string> = {
  verified: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
  good: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
  normal: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  caution: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  warn: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/70 dark:text-rose-300 dark:ring-rose-900",
};

const AVATAR_NEUTRAL = "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";
const AVATAR_STYLE: Record<UnifiedRating["tone"], string> = {
  verified: AVATAR_NEUTRAL,
  good: AVATAR_NEUTRAL,
  normal: AVATAR_NEUTRAL,
  caution: AVATAR_NEUTRAL,
  warn: "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
};

interface Props {
  domain: string;
  siteToken?: string;
  name: string;
  grade: string;
  score: number;
  verifLevel?: string;
  groupCount?: number;
  hasCaveatGroups?: boolean;
  hasFree?: boolean;
  isSelfOperated?: boolean;
  isAffiliatePartner?: boolean;
  /** Backend identity tier; falls back to `isSelfOperated` / whitelist / `isAffiliatePartner`. Visual only. */
  partnerTier?: PartnerTier;
  supportsInvoice?: boolean;
  /** Short verified entity label (e.g. "企业") displayed cleanly on Line 1 next to the score chip. */
  entityLabel?: string;
  compact?: boolean;
  /** Rendered at the end of the second line (e.g. mirror button). */
  domainSuffix?: ReactNode;
  /** Optional dedicated third line inside compact mode for model group + ratio + switch state. */
  groupSlot?: ReactNode;
  /** Optional query string (e.g. `?model=claude-sonnet-5-5&group=default`) appended to site detail links. */
  detailQuery?: string;
  /** Only for lists with an inline dossier. Other callers keep their normal detail link/auth gate. */
  inlineAction?: { expanded: boolean; controls: string; onToggle: () => void };
  /** Hide the numeric score ring in dense comparison lists so the row keeps a single calm focal anchor. */
  hideScoreBadge?: boolean;
}

const MASKED_SHIELD_TITLE = "域名已防搬运脱敏，点站内开窗或复制接口地址时自动解锁完整地址";
const SUPPORTS_INVOICE_TITLE = "已登记支持企业对公采购与增值税发票开具";
const FREE_TRIAL_TITLE = "支持 0 元免费模型或注册体验金，建议先免费试跑";

export function StationIdentity({
  domain,
  siteToken,
  name,
  grade,
  score,
  verifLevel = "L0",
  groupCount,
  hasCaveatGroups,
  hasFree = false,
  isSelfOperated = false,
  isAffiliatePartner = false,
  partnerTier,
  supportsInvoice = false,
  entityLabel,
  compact = false,
  domainSuffix,
  groupSlot,
  detailQuery = "",
  inlineAction,
  hideScoreBadge = false,
}: Props) {
  const rating = getUnifiedRating(score, verifLevel, grade);
  const detailHref = `/s/${encodeURIComponent(siteToken || domain)}${detailQuery}`;
  const masked = isMaskedDomain(domain);
  const tier = resolvePartnerTier({ domain, partnerTier, isSelfOperated, isAffiliatePartner });
  const invoice = Boolean(supportsInvoice);

  const metaTipParts = [domain];
  if (masked) metaTipParts.push(MASKED_SHIELD_TITLE);
  if (tier !== "standard") metaTipParts.push(`${PARTNER_TIER_STYLE[tier].label}：${PARTNER_TIER_STYLE[tier].title}`);
  if (invoice) metaTipParts.push(SUPPORTS_INVOICE_TITLE);
  if (groupCount != null && groupCount > 0) metaTipParts.push(`共 ${groupCount} 个渠道分组`);
  if (hasCaveatGroups) metaTipParts.push("含低价特惠或非常规渠道，下单前建议核对所选分组");

  const nameNode =
    inlineAction ? (
      <button
        type="button"
        aria-expanded={inlineAction.expanded}
        aria-controls={inlineAction.controls}
        onClick={inlineAction.onToggle}
        className="min-w-0 truncate text-left text-[13px] font-semibold leading-[18px] text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
        title={`${inlineAction.expanded ? "收起" : "展开"}${name || domain}详情`}
      >
        {name || domain}
      </button>
    ) : !siteToken && masked ? (
      <button
        type="button"
        onClick={() => appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")}
        className={`min-w-0 truncate text-left font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400 ${
          compact ? (hideScoreBadge ? "text-[13.5px] leading-[19px]" : "text-[13px] leading-[18px]") : "text-[15px] leading-snug"
        }`}
        title={`${name || domain}（登录后查看完整档案）`}
      >
        {name || domain}
      </button>
    ) : (
      <Link
        href={detailHref}
        className={`min-w-0 truncate font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400 ${
          compact ? (hideScoreBadge ? "text-[13.5px] leading-[19px]" : "text-[13px] leading-[18px]") : "text-[15px] leading-snug"
        }`}
        title={name || domain}
      >
        {name || domain}
      </Link>
    );

  const maskShield = masked ? (
    <span
      className="inline-flex shrink-0 items-center text-slate-400/90 hover:text-blue-500 dark:text-slate-500 dark:hover:text-blue-400"
      title={MASKED_SHIELD_TITLE}
      aria-label={MASKED_SHIELD_TITLE}
    >
      <ShieldCheck className={compact ? "h-3 w-3" : "h-3.5 w-3.5"} />
    </span>
  ) : null;

  if (compact) {
    const scoreDotCls =
      rating.tone === "warn"
        ? "bg-rose-500"
        : rating.score >= 70
          ? "bg-emerald-500"
          : rating.score >= 58
            ? "bg-blue-500"
            : "bg-amber-400";
    const isVerifiedStation = verifLevel === "L2+" || verifLevel === "L4+";

    return (
      <div className="grid grid-cols-[34px_minmax(0,1fr)] items-center gap-2.5 min-w-0">
        <StationBrandAvatar
          name={name}
          domain={domain}
          isSelfOperated={tier === "self"}
          isWarn={rating.tone === "warn"}
          isVerified={isVerifiedStation}
          size={34}
          title={rating.tooltip}
        />
        <div className="min-w-0 space-y-1">
          <div className="flex h-[20px] items-center gap-1.5 flex-nowrap min-w-0 leading-[20px]">
            {nameNode}
            {!hideScoreBadge && rating.tone !== "warn" && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-100/90 px-1.5 py-[1px] font-mono text-[10px] font-semibold leading-tight text-slate-700 ring-1 ring-slate-200/70 tnum dark:bg-slate-800/90 dark:text-slate-200 dark:ring-slate-700/70"
                title={rating.tooltip}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${scoreDotCls}`} aria-hidden="true" />
                {rating.score}
              </span>
            )}
            <PartnerTierBadge tier={tier} compact />
            {rating.tone === "warn" && (
              <span
                className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] font-semibold leading-tight ${RATING_BADGE_STYLE.warn}`}
                title={rating.tooltip}
              >
                预警
              </span>
            )}
            {hasFree && (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-emerald-50 px-1 py-[1px] text-[10px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                title={FREE_TRIAL_TITLE}
              >
                <Sparkles className="h-2.5 w-2.5 shrink-0" />
                免费试
              </span>
            )}
            {entityLabel && (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                title={`主体类型：${entityLabel}`}
              >
                <Building2 className="h-[10px] w-[10px] shrink-0" />
                {entityLabel}
              </span>
            )}
            {invoice && (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10px] font-medium text-teal-700 dark:text-teal-400"
                title={SUPPORTS_INVOICE_TITLE}
              >
                <ReceiptText className="h-2.5 w-2.5 shrink-0" />
                可开票
              </span>
            )}
          </div>
          <div
            className="flex h-[18px] items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] leading-[18px] text-slate-500 dark:text-slate-400 min-w-0"
            title={metaTipParts.join(" · ")}
          >
            <span className="min-w-[68px] truncate font-mono">{domain}</span>
            {maskShield}
            {domainSuffix}
          </div>
          {groupSlot && <div className="mt-1 min-w-0">{groupSlot}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3.5 min-w-0">
      <div
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[14px] font-semibold ring-1 select-none ${AVATAR_STYLE[rating.tone]}`}
      >
        {stationMonogram(name, domain)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          {nameNode}
          <PartnerTierBadge tier={tier} />
          {invoice && (
            <span className="whitespace-nowrap text-[11px] text-slate-500 dark:text-slate-400" title={SUPPORTS_INVOICE_TITLE}>
              可开票
            </span>
          )}
          <span
            className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11.5px] font-medium tnum ${RATING_BADGE_STYLE[rating.tone]}`}
            title={rating.tooltip}
          >
            {rating.tone === "warn" ? rating.label : `${rating.badgeText} · ${rating.label}`}
          </span>
          {hasFree && (
            <span
              className="inline-flex items-center whitespace-nowrap rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title={FREE_TRIAL_TITLE}
            >
              可免费试
            </span>
          )}
        </div>
        <div
          className="mt-1 flex items-center gap-1.5 text-[12.5px] leading-snug text-slate-500 dark:text-slate-400 truncate"
          title={metaTipParts.join(" · ")}
        >
          <span className="font-mono truncate">{domain}</span>
          {maskShield}
          {domainSuffix}
        </div>
      </div>
    </div>
  );
}
