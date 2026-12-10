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
  Server,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ChannelTagId, ModelGroupOffer, StationDossier } from "@relay/shared";
import { ChannelTagBadges } from "./ChannelTagBadges";

const PAY_METHOD_ZH: Record<string, string> = {
  alipay: "支付宝",
  wechat: "微信",
  wxpay: "微信",
  stripe: "Stripe",
  usdt: "USDT",
  crypto: "加密货币",
  epay: "易支付",
  card_shop: "发卡网",
  exchange_code: "兑换码",
  cdk: "兑换码",
  paypal: "PayPal",
  apple_pay: "Apple Pay",
};

export function formatPayMethods(methods?: readonly string[] | null, max = 3): string {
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
  return labels.slice(0, max).join("/") + (labels.length > max ? `+${labels.length - max}` : "");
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
  mode = "inline-strip",
  onTagClick,
  onOpenShots,
}: {
  dossier?: StationDossier | null;
  modelGroups?: readonly ModelGroupOffer[] | null;
  channelTags?: readonly ChannelTagId[] | null;
  mode?: "inline-strip" | "expanded-panel" | "full-card";
  onTagClick?: (tag: ChannelTagId) => void;
  onOpenShots?: () => void;
}) {
  const effectiveTags = channelTags && channelTags.length > 0 ? channelTags : dossier?.channelTags || [];
  const groups = (modelGroups && modelGroups.length > 0 ? modelGroups : dossier?.groupSummary) || [];

  if (!dossier && effectiveTags.length === 0 && groups.length === 0) {
    return null;
  }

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
        text: `起充¥${dossier.minTopupCny}`,
        cls: low
          ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          : "border-slate-200/85 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
        title: `探测到的最低起充门槛 ¥${dossier.minTopupCny}`,
      });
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
    if (dossier?.checkinEnabled) {
      pills.push({
        key: "checkin",
        text: "可签到",
        cls: "border-emerald-200/85 bg-emerald-50/75 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300",
        title: "/api/status 探测确认开启每日签到领额度功能",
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

  // 2) Full or Expanded 4-block Zero-Open Dossier
  const isFull = mode === "full-card";
  const payFull = formatPayMethods(dossier?.payMethods, 6);
  const gridCls = isFull ? "grid gap-3 md:grid-cols-2 xl:grid-cols-4" : "grid gap-2.5 md:grid-cols-2";

  return (
    <div
      className={
        isFull
          ? "rounded-2xl border border-slate-200/85 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-900"
          : "rounded-xl border border-slate-200/80 bg-slate-50/75 p-3 dark:border-slate-800 dark:bg-slate-950/60"
      }
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
            <Sparkles className="h-3 w-3" />
            <span>免开站全量档案（自动探测）</span>
          </span>
          {dossier?.systemLabel && (
            <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <Server className="h-2.5 w-2.5 text-slate-400" />
              {dossier.systemLabel}
            </span>
          )}
          {dossier?.lastAnnouncementAt && (
            <span className="inline-flex items-center gap-1 rounded border border-emerald-200/80 bg-emerald-50/70 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              <Bell className="h-2.5 w-2.5" />
              公告更新 {dossier.lastAnnouncementAt}
            </span>
          )}
        </div>
        {effectiveTags.length > 0 && (
          <ChannelTagBadges tags={effectiveTags} max={6} compact={!isFull} onTagClick={onTagClick} />
        )}
      </div>

      <div className={gridCls}>
        {/* Block 1: Channel Groups & Exact Descriptions */}
        <div className="rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900/80">
          <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3.5 w-3.5 text-blue-500" />
              <span>{modelGroups && modelGroups.length > 0 ? "当前模型可用分组与来源" : "站内主力渠道分组"}</span>
            </span>
            <span className="text-[10px] font-normal text-slate-400">站方公开原话</span>
          </div>
          {groups.length > 0 ? (
            <div className="space-y-1.5">
              {groups.map((g, idx) => (
                <div
                  key={`${g.group}-${idx}`}
                  className="rounded-md border border-slate-100 bg-slate-50/70 px-2 py-1 text-[11px] dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{g.group}</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {g.ratio != null && Number.isFinite(g.ratio) && (
                        <span className="rounded bg-slate-200/75 px-1 py-0.2 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          ×{Number(g.ratio.toFixed(3))}
                        </span>
                      )}
                      <ChannelTagBadges tags={g.channelTags} max={3} compact onTagClick={onTagClick} />
                    </div>
                  </div>
                  {g.desc && g.desc !== g.group && (
                    <div className="mt-0.5 truncate text-[10.5px] text-slate-500 dark:text-slate-400" title={g.desc}>
                      {g.desc}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-slate-400">仅探测到默认分组，站方未在公开定价页写明细分渠道说明。</p>
          )}
        </div>

        {/* Block 2: Registration, OAuth, Checkin & Payment Threshold */}
        <div className="rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900/80">
          <div className="mb-1.5 flex items-center gap-1 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
            <CreditCard className="h-3.5 w-3.5 text-emerald-500" />
            <span>注册门槛 · 登录 · 支付与能力</span>
          </div>
          <div className="space-y-1.5 text-[11px]">
            <div className="flex flex-wrap gap-1">
              {dossier?.registrationEnabled === true && (
                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" /> 开放注册
                </span>
              )}
              {dossier?.registrationEnabled === false && (
                <span className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                  <AlertTriangle className="h-3 w-3" /> 已关闭注册
                </span>
              )}
              {dossier?.emailVerify === true && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  需邮箱验证
                </span>
              )}
              {dossier?.emailVerify === false && (
                <span className="rounded bg-emerald-50/70 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                  免邮箱验证
                </span>
              )}
              {dossier?.turnstile === true && (
                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  CF人机验证
                </span>
              )}
              {dossier?.selfUseMode && (
                <span className="rounded bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                  站方标明自用模式
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <KeyRound className="h-3 w-3 shrink-0 text-indigo-500" />
              <span className="text-slate-400">快捷登录：</span>
              <span className="font-medium">
                {dossier?.oauthProviders && dossier.oauthProviders.length > 0
                  ? dossier.oauthProviders.join(" / ")
                  : "未探测到第三方 OAuth"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Gift className="h-3 w-3 shrink-0 text-emerald-500" />
              <span className="text-slate-400">起充/支付：</span>
              <span className="font-medium">
                {dossier?.minTopupCny != null ? `¥${dossier.minTopupCny} 起充` : "起充门槛未标明"}
                {payFull ? ` · ${payFull}` : ""}
              </span>
            </div>

            <div className="flex flex-wrap gap-1 pt-0.5 text-[10.5px]">
              {dossier?.checkinEnabled && (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
                  每日签到领额
                </span>
              )}
              {dossier?.subscriptionEnabled && (
                <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 font-medium text-violet-700 dark:border-violet-900 dark:bg-violet-950/50 dark:text-violet-300">
                  支持包月/周卡
                </span>
              )}
              {dossier?.webPlayground && (
                <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-medium text-blue-700 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300">
                  自带在线聊天
                </span>
              )}
              {dossier?.drawingEnabled && (
                <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  支持生图
                </span>
              )}
              {dossier?.videoTaskEnabled && (
                <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  支持异步视频
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Block 3: Support, Contacts, Status Page & Shots */}
        <div className="rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900/80">
          <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-indigo-500" />
              <span>售后联系 · 文档与状态页</span>
            </span>
            {dossier?.supportGrade && (
              <span className={`rounded border px-1.5 py-0.2 text-[10px] font-semibold ${supportTone(dossier.supportGrade)}`}>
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
          <div className="space-y-1.5 text-[11px]">
            {dossier?.contactBadges && dossier.contactBadges.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {dossier.contactBadges.map((badge, i) => (
                  <span
                    key={`${badge}-${i}`}
                    className="rounded border border-slate-200/90 bg-slate-50 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    {badge}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-slate-400">
                {dossier?.supportSummary || "暂未探测到公开 QQ 群、Telegram、文档或客服入口。"}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {dossier?.statusPageUrl && (
                <a
                  href={dossier.statusPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <span>打开外部状态页</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {dossier?.hasShot && onOpenShots && (
                <button
                  type="button"
                  onClick={onOpenShots}
                  className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                >
                  <Camera className="h-3 w-3" />
                  <span>查看站内脱敏截图</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Block 4: Station Official Announcement Excerpt */}
        <div className="rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900/80">
          <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3.5 w-3.5 text-amber-500" />
              <span>站方公开公告摘录</span>
            </span>
            {dossier?.lastAnnouncementAt && (
              <span className="text-[10px] font-normal text-slate-400">{dossier.lastAnnouncementAt}</span>
            )}
          </div>
          {dossier?.noticeExcerpt ? (
            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
              {dossier.noticeExcerpt}
            </p>
          ) : (
            <p className="text-[11px] text-slate-400">
              站方未在公开 `/api/status` 或首页公告栏公布有效文字说明。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
