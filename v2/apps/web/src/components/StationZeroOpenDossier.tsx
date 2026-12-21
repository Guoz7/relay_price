import { useState } from "react";
import {
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Gift,
  KeyRound,
  Layers,
  MessageSquare,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ChannelTagId, ModelGroupOffer, StationDossier } from "@relay/shared";
import { requestSiteEnrich } from "../lib/api";
import { ChannelTagBadges } from "./ChannelTagBadges";

const queuedEnrichSites = new Map<string, { tier?: string; etaHint?: string }>();

function deriveMissingEnrichFields(
  dossier: StationDossier | null | undefined,
  groups: readonly ModelGroupOffer[],
): string[] {
  const missing: string[] = [];
  if (!dossier || dossier.minTopupCny == null || !dossier.payMethods || dossier.payMethods.length === 0) {
    missing.push("min_topup");
  }
  if (!dossier || !dossier.supportGrade || dossier.supportGrade === "NONE") {
    missing.push("support");
  }
  if (!dossier || !dossier.noticeExcerpt) {
    missing.push("notice");
  }
  if (groups.length === 0) {
    missing.push("groups");
  }
  return missing;
}

const PAY_METHOD_ZH: Record<string, string> = {
  alipay: "支付宝",
  wechat: "微信",
  wechat_pay: "微信",
  wxpay: "微信",
  stripe: "Stripe",
  usdt: "USDT",
  crypto: "加密货币",
  epay: "易支付",
  card_shop: "发卡网",
  exchange_code: "兑换码",
  cdk: "兑换码",
  redeem: "兑换码",
  paypal: "PayPal",
  apple_pay: "Apple Pay",
  bank_transfer: "银行转账",
  credit_card: "银行卡",
  card: "银行卡",
  online: "在线充值",
  topup: "在线充值",
};

const PAY_METHOD_PRIORITY: Record<string, number> = {
  支付宝: 1,
  微信: 2,
  Stripe: 3,
  USDT: 4,
  PayPal: 5,
  发卡网: 6,
  兑换码: 7,
  易支付: 8,
  银行卡: 9,
  银行转账: 10,
  在线充值: 20,
};

export function formatPayMethods(methods?: readonly string[] | null, max = 3, sep = "/"): string {
  if (!methods || methods.length === 0) return "";
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const raw of methods) {
    const k = String(raw || "").trim().toLowerCase();
    const label = PAY_METHOD_ZH[k] || raw;
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  if (labels.length === 0) return "";
  labels.sort((a, b) => (PAY_METHOD_PRIORITY[a] ?? 15) - (PAY_METHOD_PRIORITY[b] ?? 15));
  const extra = labels.length > max ? (sep === "/" ? `+${labels.length - max}` : `${sep}+${labels.length - max}种`) : "";
  return labels.slice(0, max).join(sep) + extra;
}

export const MAX_CREDIBLE_SITE_WEEK_TOKENS = 500_000_000_000;
export const SITE_WEEK_TOKENS_TIP =
  "站方公开榜自报近 7 天 Token 消耗量（未独立审计，不同站点口径可能含缓存或累计）";

export function fmtTokenShort(n?: number | null): string | null {
  if (n == null || !Number.isFinite(n) || n < 1) return null;
  if (n >= 1e12) return `${(n / 1e12).toFixed(1).replace(/\.0$/, "")}万亿`;
  if (n >= 1e8) return `${(n / 1e8).toFixed(1).replace(/\.0$/, "")}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1).replace(/\.0$/, "")}万`;
  return `${Math.round(n)}`;
}

export function fmtSiteWeekTokens(n?: number | null): { text: string; outlier: boolean } | null {
  if (n == null || !Number.isFinite(n) || n < 10_000) return null;
  const text = fmtTokenShort(n);
  if (!text) return null;
  return { text, outlier: n > MAX_CREDIBLE_SITE_WEEK_TOKENS };
}

const usdCredit = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, useGrouping: false });

/** Keep both sources for the dossier, but show only one amount in compact slots. */
export function signupBonusFacts(bonus: StationDossier["signupBonus"], legacyDeclaredUsd?: number) {
  const observedUsd = bonus?.observedUsd;
  const declaredUsd = bonus?.declaredUsd ?? legacyDeclaredUsd;
  const obsDate = bonus?.observedAt?.slice(0, 10);
  const obsAmt = observedUsd != null && Number.isFinite(observedUsd) && observedUsd > 0 ? usdCredit.format(observedUsd) : null;
  const decAmt = declaredUsd != null && Number.isFinite(declaredUsd) && declaredUsd > 0 ? usdCredit.format(declaredUsd) : null;
  const observed = obsAmt ? {
    label: `注册送 $${obsAmt}`,
    title: obsDate
      ? `平台实测新注册即送 $${obsAmt} 试用额度，无需先充值（样本 ${obsDate}）`
      : `平台实测新注册即送 $${obsAmt} 试用额度，无需先充值`,
    textCls: "text-emerald-700 dark:text-emerald-300",
    chipCls: "bg-emerald-50 text-emerald-700 border-emerald-200/80 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/75 dark:ring-emerald-800/75",
  } : null;
  const declared = decAmt ? {
    label: `标称送 $${decAmt}`,
    title: `站方接口标称新用户送 $${decAmt} 试用额度，未单独实测`,
    textCls: "text-amber-700 dark:text-amber-300",
    chipCls: "bg-amber-50 text-amber-800 border-amber-200/85 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/75 dark:ring-amber-800/75",
  } : null;
  return { observed, declared, primary: observed ?? declared };
}

export const CHECKIN_TIP = "支持每日签到领额度（站方接口标注，具体额度以站内为准）";

export function hasDailyCheckin(dossier?: StationDossier | null): boolean {
  return Boolean(dossier?.checkinEnabled || dossier?.signupBonus?.checkinEnabled);
}

function supportTone(grade: StationDossier["supportGrade"]): string {
  if (grade === "FULL") {
    return "border-emerald-200/85 bg-emerald-50/75 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300";
  }
  if (grade === "BASIC") {
    return "border-blue-200/80 bg-blue-50/70 text-blue-700 dark:border-blue-900/70 dark:bg-blue-950/45 dark:text-blue-300";
  }
  if (grade === "DOCS_ONLY") {
    return "border-amber-200/80 bg-amber-50/70 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/45 dark:text-amber-300";
  }
  return "border-rose-200/80 bg-rose-50/70 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/45 dark:text-rose-300";
}

export function StationZeroOpenDossier({
  dossier,
  modelGroups,
  channelTags,
  siteId,
  missingFields,
  mode = "inline-strip",
  onTagClick,
  onOpenShots,
}: {
  dossier?: StationDossier | null;
  modelGroups?: readonly ModelGroupOffer[] | null;
  channelTags?: readonly ChannelTagId[] | null;
  siteId?: string;
  missingFields?: string[];
  mode?: "inline-strip" | "expanded-panel" | "full-card";
  onTagClick?: (tag: ChannelTagId) => void;
  onOpenShots?: () => void;
}) {
  const [queuedBySite, setQueuedBySite] = useState<Record<string, { tier?: string; etaHint?: string }>>({});
  const [submittingSite, setSubmittingSite] = useState<string | null>(null);
  const [enrichError, setEnrichError] = useState<string | null>(null);

  const effectiveTags = channelTags && channelTags.length > 0 ? channelTags : dossier?.channelTags || [];
  const groups = (modelGroups && modelGroups.length > 0 ? modelGroups : dossier?.groupSummary) || [];
  const effectiveMissing =
    missingFields !== undefined ? missingFields : deriveMissingEnrichFields(dossier, groups);

  const cleanSiteId = (siteId || "").trim();
  const queuedInfo = cleanSiteId ? queuedBySite[cleanSiteId] || queuedEnrichSites.get(cleanSiteId) : undefined;
  const isQueued = Boolean(queuedInfo);
  const isSubmitting = Boolean(cleanSiteId && submittingSite === cleanSiteId);

  const handleRequestEnrich = async () => {
    if (!cleanSiteId || isSubmitting || isQueued || effectiveMissing.length === 0) return;
    setSubmittingSite(cleanSiteId);
    setEnrichError(null);
    try {
      const res = await requestSiteEnrich(cleanSiteId, effectiveMissing);
      const info = { tier: res.tier, etaHint: res.etaHint };
      queuedEnrichSites.set(cleanSiteId, info);
      setQueuedBySite((prev) => ({ ...prev, [cleanSiteId]: info }));
    } catch (err) {
      setEnrichError(err instanceof Error ? err.message : "提交失败，请稍后重试");
    } finally {
      setSubmittingSite((cur) => (cur === cleanSiteId ? null : cur));
    }
  };

  if (!dossier && effectiveTags.length === 0 && groups.length === 0) {
    return null;
  }

  const gift = signupBonusFacts(dossier?.signupBonus).primary;
  const checkin = hasDailyCheckin(dossier);

  // 1) Compact single-line inline strip inside table rows (zero clutter, zero clicks needed)
  if (mode === "inline-strip") {
    const payText = formatPayMethods(dossier?.payMethods, 2);
    const oauthText =
      dossier?.oauthProviders && dossier.oauthProviders.length > 0
        ? dossier.oauthProviders.slice(0, 2).join("/")
        : "";
    const pills: Array<{ key: string; text: string; cls: string; title: string }> = [];

    if (dossier?.selfUseMode) {
      pills.push({
        key: "selfuse",
        text: "自用站",
        cls: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
        title: "/api/status 标明处于自用模式，可能限制公开注册或充值",
      });
    }
    if (dossier?.registrationEnabled === false) {
      pills.push({
        key: "regclosed",
        text: "暂停注册",
        cls: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
        title: "探测显示当前已关闭新用户注册",
      });
    }
    if (dossier?.minTopupCny != null && dossier.minTopupCny > 0) {
      const low = dossier.minTopupCny <= 10;
      pills.push({
        key: "mintop",
        text: `¥${dossier.minTopupCny}起充`,
        cls: low
          ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          : "border-slate-200/85 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
        title: `探测到的最低起充门槛 ¥${dossier.minTopupCny}`,
      });
    }
    if (gift) {
      pills.push({ key: "gift", text: gift.label, title: gift.title, cls: `max-w-full truncate font-mono tnum ${gift.chipCls}` });
    }
    if (payText) {
      pills.push({
        key: "pay",
        text: payText,
        cls: "border-slate-200/85 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
        title: `已探测支付方式：${formatPayMethods(dossier?.payMethods, 6)}`,
      });
    }
    if (oauthText) {
      pills.push({
        key: "oauth",
        text: `${oauthText}登录`,
        cls: "border-indigo-200/80 bg-indigo-50/65 text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300",
        title: `支持免填表快捷登录：${dossier?.oauthProviders.join(" / ")}`,
      });
    }
    if (checkin) {
      pills.push({
        key: "checkin",
        text: "每日签到",
        cls: "border-slate-200/85 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
        title: CHECKIN_TIP,
      });
    }
    if (dossier?.supportSummary && dossier.supportGrade && dossier.supportGrade !== "NONE") {
      pills.push({
        key: "sup",
        text: dossier.supportSummary.slice(0, 14),
        cls: supportTone(dossier.supportGrade),
        title: `已探测售后与资料：${dossier.contactBadges?.join(" · ") || dossier.supportSummary}`,
      });
    } else if (dossier?.supportGrade === "NONE") {
      pills.push({
        key: "nosup",
        text: "无客服",
        cls: "border-rose-200/75 bg-rose-50/60 text-rose-600 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-400",
        title: "未探测到 QQ 群、Telegram、微信客服或帮助文档",
      });
    }
    if (dossier?.hasShot) {
      pills.push({
        key: "shot",
        text: "有实拍",
        cls: "border-sky-200/80 bg-sky-50/70 text-sky-700 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300",
        title: "站内已留存脱敏价目表截图，免开站可直览",
      });
    }

    if (pills.length === 0) return null;
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] leading-none">
        {pills.slice(0, 5).map((p) => (
          <span
            key={p.key}
            title={p.title}
            className={`inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-medium ${p.cls}`}
          >
            {p.text}
          </span>
        ))}
        {groups.length > 1 && (
          <span
            title={`该模型/站点探测到 ${groups.length} 个分组渠道，展开行可免开站直看全部分组原话与倍率`}
            className="inline-flex items-center whitespace-nowrap rounded border border-slate-200/80 bg-white px-1.5 py-0.5 font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
          >
            {groups.length}组渠道
          </span>
        )}
      </div>
    );
  }

  // 2) Full or Expanded High-Density 12-Col Zero-Open Dossier (zero bloated whitespace)
  const isFull = mode === "full-card";
  const payFull = formatPayMethods(dossier?.payMethods, 6);

  return (
    <div
      className={
        isFull
          ? "min-w-0 overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900"
          : "min-w-0 overflow-hidden rounded-lg border border-slate-200/85 bg-white dark:border-slate-800 dark:bg-slate-950/75"
      }
    >
      {/* Ultra-Compact Single-Line Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/80 px-2.5 py-1.5 dark:border-slate-800/80 dark:bg-slate-900/60">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
            <Sparkles className="h-3 w-3" />
            <span>免开站全量档案</span>
          </span>
          {dossier?.systemLabel && (
            <span className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.2 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <Server className="h-2.5 w-2.5 text-slate-400" />
              {dossier.systemLabel}
            </span>
          )}
          {dossier?.lastAnnouncementAt && (
            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50/80 px-1.5 py-0.2 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
              <Bell className="h-2.5 w-2.5" />
              公告 {dossier.lastAnnouncementAt}
            </span>
          )}
          {dossier?.hasShot && onOpenShots && (
            <button
              type="button"
              onClick={onOpenShots}
              className="inline-flex items-center gap-0.5 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-700 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
            >
              <Camera className="h-2.5 w-2.5" />
              <span>看实拍图</span>
            </button>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {effectiveTags.length > 0 && (
            <ChannelTagBadges tags={effectiveTags} max={6} compact onTagClick={onTagClick} />
          )}
          {cleanSiteId && effectiveMissing.length > 0 && (
            isQueued ? (
              <span
                title={queuedInfo?.etaHint || "已加入下一轮优先核验队列"}
                className="inline-flex items-center whitespace-nowrap rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
              >
                ✓ 已入优先队列
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestEnrich()}
                disabled={isSubmitting}
                title={
                  enrichError ||
                  `该站仍有待补采字段（${effectiveMissing.join(", ")}），点击加入下一轮优先核验队列`
                }
                className="inline-flex items-center gap-0.5 whitespace-nowrap rounded border border-amber-200/90 bg-amber-50 px-1.5 py-0.2 text-[10px] font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-60 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/80"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${isSubmitting ? "animate-spin" : ""}`} />
                <span>{isSubmitting ? "提交中..." : "请求补采"}</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* High-Density 12-Col Single Row Strip */}
      <div className="grid grid-cols-1 divide-y divide-slate-100 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800/80">
        {/* Col 1-5: Channel Groups & Exact Descriptions (wraps cleanly on mobile, tight 1-line on sm+) */}
        <div className="min-w-0 p-2.5 sm:p-2 lg:col-span-5">
          <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
            <span className="inline-flex min-w-0 items-center gap-1">
              <Layers className="h-3 w-3 shrink-0 text-blue-500" />
              <span className="truncate">{modelGroups && modelGroups.length > 0 ? "模型可用分组与来源" : "站内主力渠道分组"}</span>
            </span>
            <span className="shrink-0 text-[10px] font-normal text-slate-400">站方公开原话</span>
          </div>
          {groups.length > 0 ? (
            <div className="space-y-1">
              {groups.map((g, idx) => (
                <div
                  key={`${g.group}-${idx}`}
                  className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 rounded border border-slate-100 bg-slate-50/70 px-2 py-1 text-[10.5px] sm:flex-nowrap sm:px-1.5 sm:py-0.5 dark:border-slate-800 dark:bg-slate-900/60"
                >
                  <span className="max-w-full break-all font-mono font-semibold text-slate-800 sm:shrink-0 sm:break-normal dark:text-slate-100">
                    {g.group}
                  </span>
                  {g.ratio != null && Number.isFinite(g.ratio) && (
                    <span className="shrink-0 rounded bg-slate-200/75 px-1 font-mono text-[9.5px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      ×{Number(g.ratio.toFixed(3))}
                    </span>
                  )}
                  <ChannelTagBadges tags={g.channelTags} max={2} compact onTagClick={onTagClick} />
                  {g.desc && g.desc !== g.group && (
                    <span
                      className="w-full min-w-0 break-words text-[10px] leading-snug text-slate-500 sm:w-auto sm:flex-1 sm:truncate dark:text-slate-400"
                      title={g.desc}
                    >
                      {g.desc}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[10.5px] text-slate-400">仅默认分组（站方未公开细分渠道说明）</p>
          )}
        </div>

        {/* Col 6-8: Registration, OAuth, Checkin & Payment Threshold */}
        <div className="min-w-0 p-2.5 sm:p-2 lg:col-span-3 space-y-1 text-[10.5px]">
          <div className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
            <CreditCard className="h-3 w-3 text-emerald-500" />
            <span>门槛 · 登录 · 支付</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {dossier?.registrationEnabled === true && (
              <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.2 font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <CheckCircle2 className="h-2.5 w-2.5" /> 开放注册
              </span>
            )}
            {dossier?.registrationEnabled === false && (
              <span className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.2 font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                <AlertTriangle className="h-2.5 w-2.5" /> 关闭注册
              </span>
            )}
            {dossier?.emailVerify === true && (
              <span className="rounded bg-slate-100 px-1.5 py-0.2 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                需邮箱
              </span>
            )}
            {dossier?.emailVerify === false && (
              <span className="rounded bg-emerald-50/70 px-1.5 py-0.2 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                免邮箱
              </span>
            )}
            {dossier?.turnstile === true && (
              <span className="rounded bg-amber-50 px-1.5 py-0.2 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                CF人机
              </span>
            )}
            {dossier?.selfUseMode && (
              <span className="rounded bg-rose-100 px-1.5 py-0.2 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                自用站
              </span>
            )}
            {gift && mode === "expanded-panel" && (
              <span className={`max-w-full truncate rounded px-1.5 py-0.2 font-mono font-semibold tnum ${gift.chipCls}`} title={gift.title}>
                {gift.label}
              </span>
            )}
            {checkin && (
              <span title={CHECKIN_TIP} className="rounded bg-slate-100 px-1.5 py-0.2 font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                每日签到
              </span>
            )}
            {dossier?.subscriptionEnabled && (
              <span className="rounded bg-violet-50 px-1.5 py-0.2 font-medium text-violet-700 dark:bg-violet-950/50 dark:text-violet-300">
                包月/周卡
              </span>
            )}
            {dossier?.webPlayground && (
              <span className="rounded bg-blue-50 px-1.5 py-0.2 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                在线聊天
              </span>
            )}
            {dossier?.drawingEnabled && (
              <span className="rounded bg-slate-100 px-1.5 py-0.2 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                生图
              </span>
            )}
            {dossier?.videoTaskEnabled && (
              <span className="rounded bg-slate-100 px-1.5 py-0.2 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                视频
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1">
              <KeyRound className="h-2.5 w-2.5 text-indigo-500" />
              <span className="text-slate-400">登录:</span>
              <span className="font-medium">
                {dossier?.oauthProviders && dossier.oauthProviders.length > 0
                  ? dossier.oauthProviders.join("/")
                  : "账号密码"}
              </span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Gift className="h-2.5 w-2.5 text-emerald-500" />
              <span className="font-medium">
                {dossier?.minTopupCny != null ? `¥${dossier.minTopupCny}起` : "起充未标"}
                {payFull ? `·${payFull}` : ""}
              </span>
            </span>
          </div>
        </div>

        {/* Col 9-10: Support & Status */}
        <div className="min-w-0 p-2.5 sm:p-2 lg:col-span-2 space-y-1 text-[10.5px]">
          <div className="flex items-center justify-between gap-2 font-semibold text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 shrink-0 text-indigo-500" />
              <span>售后与文档</span>
            </span>
            {dossier?.supportGrade && (
              <span className={`shrink-0 rounded border px-1 py-0 text-[9.5px] font-semibold ${supportTone(dossier.supportGrade)}`}>
                {dossier.supportGrade === "FULL"
                  ? "完备"
                  : dossier.supportGrade === "BASIC"
                    ? "有客服"
                    : dossier.supportGrade === "DOCS_ONLY"
                      ? "仅文档"
                      : "三无"}
              </span>
            )}
          </div>
          {dossier?.contactBadges && dossier.contactBadges.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {dossier.contactBadges.map((badge, i) => (
                <span
                  key={`${badge}-${i}`}
                  className="max-w-full break-all rounded border border-slate-200/85 bg-slate-50 px-1.5 py-0.2 font-mono text-[10px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {badge}
                </span>
              ))}
            </div>
          ) : (
            <p className="break-words text-[10px] text-slate-400">{dossier?.supportSummary || "未探测到客服/文档"}</p>
          )}
          {dossier?.statusPageUrl && (
            <a
              href={dossier.statusPageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[10px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              <span>打开状态页</span>
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
        </div>

        {/* Col 11-12: Station Announcement Excerpt */}
        <div className="min-w-0 p-2.5 sm:p-2 lg:col-span-2 space-y-1 text-[10.5px]">
          <div className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
            <MessageSquare className="h-3 w-3 shrink-0 text-amber-500" />
            <span>站方公告摘录</span>
          </div>
          {dossier?.noticeExcerpt ? (
            <p className="line-clamp-4 break-words leading-snug text-slate-600 dark:text-slate-300" title={dossier.noticeExcerpt}>
              {dossier.noticeExcerpt}
            </p>
          ) : (
            <p className="text-[10px] text-slate-400">未公布公开文字公告</p>
          )}
        </div>
      </div>
    </div>
  );
}
