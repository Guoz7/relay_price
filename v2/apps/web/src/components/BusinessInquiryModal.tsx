import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  FileText,
  Handshake,
  KeyRound,
  Loader2,
  Mail,
  MessageCircle,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  fetchPublicShieldPolicy,
  redeemProActivationCode,
  submitBusinessInquiry,
  type InquiryKind,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

const BUDGET_OPTIONS = [
  "¥2千–1万/月（研发团队 / 工作室）",
  "¥1万–5万/月（成长型企业）",
  "¥5万–20万/月（中大型采购）",
  "¥20万+/月（定制高并发专线）",
  "暂不确定，先咨询方案与点位",
];

const INVOICE_OPTIONS = [
  "需要合作主体合规开票咨询（按方案核定类型）",
  "需要采购合同 + 对公结算对接咨询",
  "优先高稳多模型直采通道，暂不需开票",
];

const TAB_META: Record<
  InquiryKind,
  {
    shortLabel: string;
    title: string;
    desc: string;
    placeholderMsg: string;
    showDomain: boolean;
    showEnterpriseFields: boolean;
  }
> = {
  enterprise: {
    shortLabel: "企业采购对接",
    title: "企业与团队 API 采购对接 · 合规对公咨询",
    desc: "面向研发团队、AI 工作室与企业客户：对接高稳直采通道（Agentied / 合作资质主体），支持评估对公结算与合规开票方案，具体开票类型、主体与点位按实际采购方案与双方合同核定。",
    placeholderMsg: "例如：主要使用 Claude Sonnet / DeepSeek / GPT，团队每月消耗约 ¥2 万，希望咨询高稳直采报价与对公合作方案…",
    showDomain: false,
    showEnterpriseFields: true,
  },
  subscription: {
    shortLabel: "Pro 订阅 ¥29",
    title: "RelayPrice Pro 专业版 · ¥29/月",
    desc: "为真实高频 API 开发者打造：解锁全站完整未遮蔽行情（无每日次数限制）、Vault 收藏站点暗中涨价/掉线止损预警、一键客户端配置与月度价格异动报告。已有激活码可直接在下方核销秒生效。",
    placeholderMsg: "例如：希望开通 Pro 专业版（月付 ¥29 / 年付 ¥268），请告知付款与激活码获取方式…",
    showDomain: false,
    showEnterpriseFields: false,
  },
  business: {
    shortLabel: "广告 / 商务",
    title: "商务合作与首页黄金位排期",
    desc: "支持首页顶部精选位、主表原生赞助条、滚动高亮卡及品牌联合评测，仅合作高稳合规站点。",
    placeholderMsg: "例如：投放首页黄金位 / 品牌联合推广，预计排期与预算说明…",
    showDomain: true,
    showEnterpriseFields: false,
  },
  whitelist: {
    shortLabel: "品牌白名单",
    title: "申请品牌白名单或解除低价遮蔽",
    desc: "若贵站为正规高稳中转服务商，因特惠活动或体验套餐触发了市场稳定保护，可提交说明申请实测验真与白名单豁免。",
    placeholderMsg: "例如：说明贵站主营模型、上游稳定性证明与活动定价说明，申请实测验真与白名单…",
    showDomain: true,
    showEnterpriseFields: false,
  },
};

export function BusinessInquiryModal() {
  const qc = useQueryClient();
  const { inquiryModalOpen, inquiryModalTab, inquiryModalContext, authUser } = useAppStore();
  const [tab, setTab] = useState<InquiryKind>(inquiryModalTab);
  const [contact, setContact] = useState("");
  const [organization, setOrganization] = useState("");
  const [domain, setDomain] = useState("");
  const [budget, setBudget] = useState(BUDGET_OPTIONS[0]!);
  const [invoiceType, setInvoiceType] = useState(INVOICE_OPTIONS[0]!);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [redeemInput, setRedeemInput] = useState("");
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [redeemErr, setRedeemErr] = useState<string | null>(null);
  const [redeemOk, setRedeemOk] = useState<string | null>(null);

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
        budget: meta.showEnterpriseFields ? budget : undefined,
        invoiceType: meta.showEnterpriseFields ? invoiceType : undefined,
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

  const handleRedeemCode = async () => {
    if (!authUser) {
      appStore.openAuthGate("请先登录账号后再兑换 Pro 激活码", "login");
      return;
    }
    const clean = redeemInput.trim().toUpperCase();
    if (!clean) return;
    setRedeemErr(null);
    setRedeemOk(null);
    setRedeemBusy(true);
    try {
      const res = await redeemProActivationCode(clean);
      const expDate = new Date(res.subscription.expiresAt).toLocaleDateString();
      setRedeemOk(`激活成功！已为 ${res.subscription.username} 开通 Pro 专业版（+${res.durationDays} 天，有效期至 ${expDate}）`);
      setRedeemInput("");
      void qc.invalidateQueries({ queryKey: ["public-shield-policy"] });
      void qc.invalidateQueries({ queryKey: ["vault-alerts"] });
      void qc.invalidateQueries({ queryKey: ["market"] });
    } catch (e2: unknown) {
      setRedeemErr(e2 instanceof Error ? e2.message : "兑换失败，请检查激活码");
    } finally {
      setRedeemBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="企业采购、专业订阅与商务合作"
      onClick={() => appStore.closeInquiryModal()}
    >
      <div
        className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 bg-gradient-to-r from-emerald-50/75 via-white to-blue-50/75 px-5 py-4 dark:border-slate-800 dark:from-emerald-950/30 dark:via-slate-900 dark:to-blue-950/25">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-xs ${
                tab === "enterprise" ? "bg-emerald-600" : "bg-blue-600"
              }`}
            >
              {tab === "enterprise" ? (
                <Building2 className="h-4.5 w-4.5" />
              ) : tab === "subscription" ? (
                <Crown className="h-4.5 w-4.5" />
              ) : (
                <Handshake className="h-4.5 w-4.5" />
              )}
            </span>
            <div>
              <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">{meta.title}</h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400">
                合规采购对接 · 稳定市场秩序 · 一对一专属通道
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
          {/* 4-Mode Tabs */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-4 dark:bg-slate-800/80">
            {(["enterprise", "subscription", "business", "whitelist"] as const).map((k) => {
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
                  className={`rounded-lg px-2 py-2 text-[12px] font-semibold transition-all ${
                    active
                      ? k === "enterprise"
                        ? "bg-emerald-600 text-white shadow-xs"
                        : "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  }`}
                >
                  {TAB_META[k].shortLabel}
                </button>
              );
            })}
          </div>

          <p className="mt-3 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">{meta.desc}</p>

          {/* Enterprise Value Proposition Pills */}
          {meta.showEnterpriseFields && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {["合作资质主体评估", "对公采购对接", "高稳多模型聚合", "团队 ¥2k/月起接", "独立合同核定细则"].map(
                (tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
                  >
                    <FileText className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    {tag}
                  </span>
                ),
              )}
            </div>
          )}

          {/* Pro ¥29/mo Feature Highlights + Self-Serve One-Time Code Redemption */}
          {tab === "subscription" && (
            <div className="mt-3 space-y-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { t: "无限完整行情", d: "不限次解锁被遮蔽低价区，无抠门次数上限" },
                  { t: "Vault 涨价止损预警", d: "收藏站暗中涨价/掉线自动雷达预警" },
                  { t: "月度异动 + 配置工具", d: "优先享客户端一键配置与全网降价月报" },
                ].map((f) => (
                  <div
                    key={f.t}
                    className="rounded-xl border border-blue-200/75 bg-blue-50/55 px-3 py-2 dark:border-blue-900/60 dark:bg-blue-950/25"
                  >
                    <div className="text-[12px] font-bold text-blue-900 dark:text-blue-200">{f.t}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-blue-800/80 dark:text-blue-300/80">{f.d}</div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-3 dark:border-indigo-900/60 dark:bg-indigo-950/25">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-indigo-950 dark:text-indigo-200">
                    <KeyRound className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                    已有 Pro 激活码？立即自助核销生效
                  </span>
                  {policyQ.data?.isSubscriber && (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                      当前已是 Pro{policyQ.data.subscriptionExpiresAt ? ` · 至 ${new Date(policyQ.data.subscriptionExpiresAt).toLocaleDateString()}` : ""}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={redeemInput}
                    onChange={(e) => setRedeemInput(e.target.value)}
                    placeholder="输入一次性激活码，如 RP-PRO-XXXX-XXXX-XXXX"
                    className="flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-mono text-[12.5px] uppercase text-slate-900 outline-none focus:border-indigo-500 dark:border-indigo-800 dark:bg-slate-950 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={redeemBusy || !redeemInput.trim()}
                    onClick={() => void handleRedeemCode()}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-55"
                  >
                    {redeemBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crown className="h-3.5 w-3.5" />}
                    立即兑换
                  </button>
                </div>
                {redeemErr && <div className="mt-1.5 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">{redeemErr}</div>}
                {redeemOk && <div className="mt-1.5 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">{redeemOk}</div>}
              </div>
            </div>
          )}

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
                查看采购、订阅与广告说明 →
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
                工单编号：<span className="font-mono font-semibold">{doneId}</span> · 商务与采购对接专员将在 24 小时内通过你留下的方式联系报价与开票细则。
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
                    placeholder="微信 / 手机号 / 邮箱 / QQ"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    {meta.showEnterpriseFields ? "公司 / 团队名称" : "品牌 / 团队名称"}
                  </label>
                  <input
                    type="text"
                    value={organization}
                    onChange={(e) => setOrganization(e.target.value)}
                    placeholder={meta.showEnterpriseFields ? "例如：XX 科技有限公司 / XX 工作室" : "选填（个人可留空）"}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              </div>

              {meta.showEnterpriseFields && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                      预计月采购预算
                    </label>
                    <select
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    >
                      {BUDGET_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                      开票与对公结算需求
                    </label>
                    <select
                      value={invoiceType}
                      onChange={(e) => setInvoiceType(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    >
                      {INVOICE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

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
                  信息仅用于采购与商务对接，严格保密
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition disabled:opacity-60 ${
                    tab === "enterprise" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-blue-600 hover:bg-blue-700"
                  }`}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  {tab === "enterprise" ? "提交采购对接咨询" : tab === "subscription" ? "咨询开通并获取激活码" : "提交意向"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
