import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import { isSelfOperatedDomain, stationMonogram } from "@relay/shared";
import { isMaskedDomain } from "../lib/api";
import { appStore } from "../lib/store";

export interface UnifiedRating {
  stars: number; // 3.0 – 5.0
  label: string;
  tone: "verified" | "good" | "normal" | "caution" | "warn";
  tooltip: string;
}

/**
 * Unified 3.0–5.0 star recommendation score shared across `/`, `/stations`,
 * `/model/:slug`, `/trust`, and search so beginners see one consistent, plain-Chinese
 * rating everywhere (100-point details live in the tooltip).
 */
export function getUnifiedRating(score: number, verifLevel = "L0", grade?: string): UnifiedRating {
  const safeScore = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 55;
  const isVerified = verifLevel === "L2+" || verifLevel === "L4+";
  const isWarn = verifLevel === "L2!";
  const gText = grade ? `${grade.toUpperCase()} 级 ` : "";

  if (isWarn) {
    return {
      stars: 3.0,
      label: "谨慎 · 预警",
      tone: "warn",
      tooltip: `综合稳健分 ${gText}${safeScore.toFixed(1)} / 100 · 实测曾发现异常或疑似降智，请先核查避坑`,
    };
  }

  let rawStars: number;
  if (safeScore <= 74) {
    rawStars = 3.0 + ((Math.max(30, safeScore) - 30) / 44) * 1.7;
  } else {
    rawStars = 4.7 + ((Math.min(95, safeScore) - 74) / 21) * 0.3;
  }
  if (isVerified) rawStars += 0.1;
  const stars = Math.round(Math.max(3.0, Math.min(5.0, rawStars)) * 10) / 10;

  if (isVerified && stars >= 4.2) {
    return {
      stars,
      label: "已实测",
      tone: "verified",
      tooltip: `推荐度 ★ ${stars.toFixed(1)}（已通过真实对话实测 · 综合稳健分 ${gText}${safeScore.toFixed(1)} / 100）`,
    };
  }
  if (isVerified) {
    return {
      stars,
      label: "实测偏弱",
      tone: "caution",
      tooltip: `推荐度 ★ ${stars.toFixed(1)}（已实测但近期稳定性偏弱 · 综合稳健分 ${gText}${safeScore.toFixed(1)} / 100）`,
    };
  }
  if (stars >= 4.4) {
    return {
      stars,
      label: "靠谱",
      tone: "good",
      tooltip: `推荐度 ★ ${stars.toFixed(1)}（近 30 天公开巡检稳健 · 综合稳健分 ${gText}${safeScore.toFixed(1)} / 100，充值前建议先小额试跑）`,
    };
  }
  if (stars >= 3.8) {
    return {
      stars,
      label: "可备选",
      tone: "normal",
      tooltip: `推荐度 ★ ${stars.toFixed(1)}（公开巡检表现常规 · 综合稳健分 ${gText}${safeScore.toFixed(1)} / 100，建议先小额试跑）`,
    };
  }
  return {
    stars,
    label: "谨慎试",
    tone: "caution",
    tooltip: `推荐度 ★ ${stars.toFixed(1)}（历史稳定性或公开信息较弱 · 综合稳健分 ${gText}${safeScore.toFixed(1)} / 100，建议先 0 元或极小额试用）`,
  };
}

const RATING_BADGE_STYLE: Record<UnifiedRating["tone"], string> = {
  verified: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  good: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  normal: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  caution: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  warn: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/70 dark:text-rose-300 dark:ring-rose-900",
};

const AVATAR_STYLE: Record<UnifiedRating["tone"], string> = {
  verified: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  good: "bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  normal: "bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900",
  caution: "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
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
  supportsInvoice?: boolean;
  compact?: boolean;
  domainSuffix?: ReactNode;
}

const MASKED_SHIELD_TITLE = "域名已防搬运脱敏，点站内开窗或复制接口地址时自动解锁完整地址";
const SELF_OPERATED_TITLE = "RelayPrice 平台自营服务 · 自然排序与第三方完全同权，零算法加权";
const AFFILIATE_PARTNER_TITLE = "该站与平台存在返佣或认证合作，不影响基础排名算法";
const SUPPORTS_INVOICE_TITLE = "已登记支持企业对公采购与增值税发票开具";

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
  supportsInvoice = false,
  compact = false,
  domainSuffix,
}: Props) {
  const rating = getUnifiedRating(score, verifLevel, grade);
  const detailHref = siteToken
    ? `/s/${encodeURIComponent(siteToken)}`
    : `/site/${encodeURIComponent(domain)}`;
  const masked = isMaskedDomain(domain);
  const selfOperated = Boolean(isSelfOperated || isSelfOperatedDomain(domain));
  const affiliate = !selfOperated && Boolean(isAffiliatePartner);
  const invoice = Boolean(supportsInvoice);

  const metaTipParts = [domain];
  if (masked) metaTipParts.push(MASKED_SHIELD_TITLE);
  if (selfOperated) metaTipParts.push(SELF_OPERATED_TITLE);
  else if (affiliate) metaTipParts.push(AFFILIATE_PARTNER_TITLE);
  if (invoice) metaTipParts.push(SUPPORTS_INVOICE_TITLE);
  if (groupCount != null && groupCount > 0) metaTipParts.push(`共 ${groupCount} 个渠道分组`);
  if (hasCaveatGroups) metaTipParts.push("含低价特惠或非常规渠道，下单前建议核对所选分组");

  if (compact) {
    return (
      <div className="flex items-center gap-2 min-w-0">
        <div
          className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg text-[11.5px] font-semibold ring-1 select-none ${AVATAR_STYLE[rating.tone]}`}
        >
          {stationMonogram(name, domain)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 flex-nowrap min-w-0">
            {!siteToken && masked ? (
              <button
                type="button"
                onClick={() => appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")}
                className="min-w-0 truncate text-left text-[13.5px] font-semibold leading-[18px] text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                title={`${name || domain}（登录后查看完整档案）`}
              >
                {name || domain}
              </button>
            ) : (
              <Link
                href={detailHref}
                className="min-w-0 truncate text-[13.5px] font-semibold leading-[18px] text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                title={name || domain}
              >
                {name || domain}
              </Link>
            )}
            {selfOperated && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-blue-50 px-1.5 py-[2px] text-[10px] font-semibold leading-none text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800/80"
                title={SELF_OPERATED_TITLE}
              >
                平台自营
              </span>
            )}
            {affiliate && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-amber-50/90 px-1 py-[2px] text-[10px] font-medium leading-none text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
                title={AFFILIATE_PARTNER_TITLE}
              >
                合作
              </span>
            )}
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-medium leading-none tnum ${RATING_BADGE_STYLE[rating.tone]}`}
              title={rating.tooltip}
            >
              {rating.tone === "warn"
                ? "预警"
                : rating.tone === "verified"
                  ? `★${rating.stars.toFixed(1)} 实测`
                  : `★${rating.stars.toFixed(1)}`}
            </span>
            {hasFree && !selfOperated && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-emerald-50 px-1 py-[2px] text-[10px] font-semibold leading-none text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                title="支持 0 元免费模型或注册体验金，建议先免费试跑"
              >
                免
              </span>
            )}
          </div>
          <div
            className="mt-0.5 flex items-center gap-1 text-[11px] leading-[15px] text-slate-400 dark:text-slate-500 min-w-0"
            title={metaTipParts.join(" · ")}
          >
            <span className="font-mono truncate">{domain}</span>
            {masked && (
              <span
                className="inline-flex shrink-0 items-center text-slate-400/90 hover:text-blue-500 dark:text-slate-500 dark:hover:text-blue-400"
                title={MASKED_SHIELD_TITLE}
                aria-label={MASKED_SHIELD_TITLE}
              >
                <ShieldCheck className="h-3 w-3" />
              </span>
            )}
            {invoice && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-teal-50 px-1 py-[1px] text-[9.5px] font-medium leading-tight text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
                title={SUPPORTS_INVOICE_TITLE}
              >
                可开票
              </span>
            )}
            {hasFree && selfOperated && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-emerald-50 px-1 py-[1px] text-[9.5px] font-semibold leading-tight text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                title="支持 0 元免费模型或注册体验金，建议先免费试跑"
              >
                免
              </span>
            )}
            {domainSuffix}
          </div>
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
          {!siteToken && masked ? (
            <button
              type="button"
              onClick={() => appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")}
              className="truncate text-left text-[15px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
            >
              {name || domain}
            </button>
          ) : (
            <Link
              href={detailHref}
              className="truncate text-[15px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
            >
              {name || domain}
            </Link>
          )}
          {selfOperated && (
            <span
              className="inline-flex items-center whitespace-nowrap rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800/80"
              title={SELF_OPERATED_TITLE}
            >
              平台自营
            </span>
          )}
          {affiliate && (
            <span
              className="inline-flex items-center whitespace-nowrap rounded-md bg-amber-50/90 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
              title={AFFILIATE_PARTNER_TITLE}
            >
              合作
            </span>
          )}
          {invoice && (
            <span
              className="inline-flex items-center whitespace-nowrap rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
              title={SUPPORTS_INVOICE_TITLE}
            >
              可开票
            </span>
          )}
          <span
            className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11.5px] font-medium tnum ${RATING_BADGE_STYLE[rating.tone]}`}
            title={rating.tooltip}
          >
            {rating.tone === "warn" ? rating.label : `★ ${rating.stars.toFixed(1)} ${rating.label}`}
          </span>
          {hasFree && (
            <span
              className="inline-flex items-center whitespace-nowrap rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title="支持 0 元免费模型或注册体验金，建议先免费试跑"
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
          {masked && (
            <span
              className="inline-flex shrink-0 items-center text-slate-400/90 hover:text-blue-500 dark:text-slate-500 dark:hover:text-blue-400"
              title={MASKED_SHIELD_TITLE}
              aria-label={MASKED_SHIELD_TITLE}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
          )}
          {domainSuffix}
        </div>
      </div>
    </div>
  );
}
