import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Handshake,
  Loader2,
  Mail,
  MessageCircle,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { fetchPublicShieldPolicy, submitBusinessInquiry } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

type InquiryTab = "subscription" | "business" | "whitelist";

const TAB_META: Record<
  InquiryTab,
  {
    label: string;
    title: string;
    desc: string;
    placeholderMsg: string;
    showDomain: boolean;
  }
> = {
  subscription: {
    label: "开通专业订阅",
    title: "开通 RelayPrice 专业版 / 企业行情订阅",
    desc: "面向重度开发者、团队采购与量化比价需求：解锁完整未遮蔽行情、异常低价异动监控与定制数据支持。",
    placeholderMsg: "例如：希望了解专业订阅方案，主要用于团队采购 Claude / DeepSeek 供应商比价与稳定性监控…",
    showDomain: false,
  },
  business: {
    label: "商务合作 / 广告投放",
    title: "商务合作与首页黄金位排期",
    desc: "支持首页顶部精选位、主表原生赞助条、滚动高亮卡及品牌联合评测，仅合作高稳合规站点。",
    placeholderMsg: "例如：投放首页黄金位 / 品牌联合推广，预计排期与预算说明…",
    showDomain: true,
  },
  whitelist: {
    label: "品牌白名单 / 渠道收录",
    title: "申请品牌白名单或解除低价遮蔽",
    desc: "若贵站为正规高稳中转服务商，因特惠活动触发了市场稳定保护，可提交核验信息申请加入合作白名单。",
    placeholderMsg: "例如：说明贵站主营模型、上游稳定性证明与活动定价说明，申请实测验真与白名单…",
    showDomain: true,
  },
};

export function BusinessInquiryModal() {
  const { inquiryModalOpen, inquiryModalTab, inquiryModalContext, authUser } = useAppStore();
  const [tab, setTab] = useState<InquiryTab>(inquiryModalTab);
  const [contact, setContact] = useState("");
  const [organization, setOrganization] = useState("");
  const [domain, setDomain] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const policyQ = useQuery({
    queryKey: ["public-shield-policy"],
    queryFn: fetchPublicShieldPolicy,
    enabled: inquiryModalOpen,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (inquiryModalOpen) {
      setTab(inquiryModalTab);
      setErr(null);
      setDoneId(null);
      if (authUser?.username && !contact) {
        setContact(authUser.username);
      }
    }
  }, [inquiryModalOpen, inquiryModalTab, authUser?.username]);

  if (!inquiryModalOpen) return null;

  const bc = policyQ.data?.businessContact;
  const email = bc?.email || "submit@agentied.work";
  const qqGroup = bc?.qqGroup || "132871458";
  const wechat = bc?.wechat || "";
  const telegram = bc?.telegram || "";
  const meta = TAB_META[tab];

  const copyVal = (key: string, value: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await submitBusinessInquiry({
        kind: tab,
        contact: contact.trim(),
        organization: organization.trim(),
        domain: domain.trim(),
        message: (inquiryModalContext ? `[来源: ${inquiryModalContext}] ` : "") + message.trim(),
      });
      setDoneId(res.id);
      setMessage("");
    } catch (e2: unknown) {
      setErr(e2 instanceof Error ? e2.message : "提交失败，请直接通过邮箱或 QQ 群联系商务");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="专业订阅与商务合作"
      onClick={() => appStore.closeInquiryModal()}
    >
      <div
        className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 bg-gradient-to-r from-blue-50/80 via-white to-emerald-50/70 px-5 py-4 dark:border-slate-800 dark:from-blue-950/30 dark:via-slate-900 dark:to-emerald-950/20">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              {tab === "subscription" ? <Crown className="h-4.5 w-4.5" /> : <Handshake className="h-4.5 w-4.5" />}
            </span>
            <div>
              <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">{meta.title}</h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400">
                维护稳定透明的 AI 中转市场秩序 · 专属通道对接
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => appStore.closeInquiryModal()}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="关闭弹窗"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="max-h-[78vh] overflow-y-auto px-5 py-4">
          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80">
            {(["subscription", "business", "whitelist"] as const).map((k) => {
              const active = tab === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setTab(k);
                    setErr(null);
                    setDoneId(null);
                  }}
                  className={`rounded-lg px-2.5 py-2 text-[12.5px] font-semibold transition-all ${
                    active
                      ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  }`}
                >
                  {TAB_META[k].label}
                </button>
              );
            })}
          </div>

          <p className="mt-3 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">{meta.desc}</p>

          {/* Direct Business Contact Channels */}
          <div className="mt-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                官方直连方式（点击复制）
              </span>
              <Link
                href="/advertise"
                onClick={() => appStore.closeInquiryModal()}
                className="text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                查看广告位与合作介绍 →
              </Link>
            </div>
            <div className="flex flex-wrap gap-2">
              {email && (
                <button
                  type="button"
                  onClick={() => copyVal("email", email)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Mail className="h-3.5 w-3.5 text-blue-500" />
                  <span className="font-mono">{email}</span>
                  {copiedKey === "email" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-60" />
                  )}
                </button>
              )}
              {qqGroup && (
                <button
                  type="button"
                  onClick={() => copyVal("qq", qqGroup)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-indigo-500" />
                  <span>QQ 群：{qqGroup}</span>
                  {copiedKey === "qq" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-60" />
                  )}
                </button>
              )}
              {wechat && (
                <button
                  type="button"
                  onClick={() => copyVal("wx", wechat)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[12px] font-medium text-emerald-800 hover:border-emerald-300 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                >
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                  <span>微信：{wechat}</span>
                  {copiedKey === "wx" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-60" />
                  )}
                </button>
              )}
              {telegram && (
                <button
                  type="button"
                  onClick={() => copyVal("tg", telegram)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50/70 px-2.5 py-1.5 text-[12px] font-medium text-sky-800 hover:border-sky-300 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                >
                  <Send className="h-3.5 w-3.5 text-sky-500" />
                  <span>Telegram：{telegram}</span>
                  {copiedKey === "tg" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-60" />
                  )}
                </button>
              )}
            </div>
          </div>

          {doneId ? (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-center dark:border-emerald-800/60 dark:bg-emerald-950/30">
              <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-600 dark:text-emerald-400" />
              <div className="mt-2 text-[14px] font-bold text-emerald-900 dark:text-emerald-100">
                提交成功！我们已收到你的对接请求
              </div>
              <p className="mt-1 text-[12px] text-emerald-700 dark:text-emerald-300">
                工单编号：<span className="font-mono font-semibold">{doneId}</span> · 商务团队将在 24 小时内通过你留下的联系方式回复。
              </p>
              <button
                type="button"
                onClick={() => appStore.closeInquiryModal()}
                className="mt-3 rounded-lg bg-emerald-600 px-4 py-1.5 text-[12.5px] font-semibold text-white hover:bg-emerald-700"
              >
                返回页面
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    您的联系方式 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder="邮箱 / 微信 / QQ / Telegram"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    品牌 / 团队名称
                  </label>
                  <input
                    type="text"
                    value={organization}
                    onChange={(e) => setOrganization(e.target.value)}
                    placeholder="选填（个人可留空）"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              </div>

              {meta.showDomain && (
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    站点域名
                  </label>
                  <input
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="例如 api.example.com"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  需求说明 <span className="text-rose-500">*</span>
                </label>
                <textarea
                  required
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={meta.placeholderMsg}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              {err && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  {err}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-400">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  信息仅用于对接审核，绝不对外公开
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  提交意向
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
