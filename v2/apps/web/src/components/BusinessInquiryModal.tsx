import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Handshake,
  Loader2,
  Mail,
  MessageCircle,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { fetchPublicShieldPolicy, submitBusinessInquiry, type InquiryKind } from "../lib/api";
import { copyTextHonestly } from "../lib/gatewayClient";
import { appStore, useAppStore } from "../lib/store";

/** 仅保留三个 Tab；旧的本地状态或历史调用传入其他值时一律落到企业采购。 */
function normalizeTab(raw: string): InquiryKind {
  return raw === "business" || raw === "whitelist" ? raw : "enterprise";
}

const TAB_ORDER: readonly InquiryKind[] = ["enterprise", "business", "whitelist"];

const INTENT_MODEL_OPTIONS = [
  "DeepSeek",
  "Claude Code",
  "Codex / GPT",
  "GPT 图片与视频",
  "Gemini",
] as const;

const BUDGET_OPTIONS = [
  "暂不确定，先领一份采购方案与对账流程说明",
  "¥1千–1万/月（标准对公）",
  "¥1万–5万/月（季度协议）",
  "¥5万+/月（定制与主备）",
];

const INVOICE_OPTIONS = [
  "暂不确定，签约前书面确认票种与税点",
  "需要规范对公发票 + 月度明细对账单（具体票种以书面协议为准）",
  "需要采购合同 + 对公银行转账结算",
  "先小额按量试跑，暂不需开票",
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
    shortLabel: "企业采购 / 开票",
    title: "获取企业采购方案与规范对公对接",
    desc: "告诉我们团队意向模型、大致月用量与开票诉求，工作日内专人整理可落地的选型、报价与对账方案（合同、收款与开票三流一致，具体票种与税点以签约前书面确认为准）。",
    placeholderMsg:
      "补充说明：例如团队人数、主力客户端（Claude Code / Cursor / Codex）或是否需要按线路约定隐私范围…",
    showDomain: false,
    showEnterpriseFields: true,
  },
  business: {
    shortLabel: "认证 / 合作",
    title: "第三方站点免费认领、技术认证与透明合作",
    desc: "面向高稳第三方中转站：支持免费认领、票据/合同资质核验登记，以及与自然排序完全物理隔离的透明展示合作。",
    placeholderMsg:
      "例如：说明站点域名、拟核验的资质材料范围或透明展示合作咨询（请勿填写任何 API Key）…",
    showDomain: true,
    showEnterpriseFields: false,
  },
  whitelist: {
    shortLabel: "申诉 / 验真",
    title: "站点申诉、实测验真与规则复核",
    desc: "若贵站因计费分组口径差异被误标风险、已整改历史故障或希望申请中立实测复核，请提交域名与公开依据，我们将按治理宪章复核。",
    placeholderMsg:
      "例如：说明贵站域名、计费口径或稳定性整改记录，申请重新抓价与中立复核（请勿填写 API Key）…",
    showDomain: true,
    showEnterpriseFields: false,
  },
};

const BUDGET_TIER_MAP: Record<"standard" | "quarter" | "custom", string> = {
  standard: BUDGET_OPTIONS[1]!,
  quarter: BUDGET_OPTIONS[2]!,
  custom: BUDGET_OPTIONS[3]!,
};

export function BusinessInquiryModal() {
  const { inquiryModalOpen, inquiryModalTab, inquiryModalContext, inquiryModalBudgetTier, authUser } = useAppStore();
  const [tab, setTab] = useState<InquiryKind>(normalizeTab(inquiryModalTab));
  const [contact, setContact] = useState("");
  const [organization, setOrganization] = useState("");
  const [domain, setDomain] = useState("");
  const [selectedModels, setSelectedModels] = useState<string[]>(["DeepSeek", "Claude Code"]);
  const [expectedUsage, setExpectedUsage] = useState("");
  const [budget, setBudget] = useState(BUDGET_OPTIONS[0]!);
  const [invoiceType, setInvoiceType] = useState(INVOICE_OPTIONS[0]!);
  const [draftsByTab, setDraftsByTab] = useState<Record<InquiryKind, string>>({
    enterprise: "",
    business: "",
    whitelist: "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const message = draftsByTab[tab];
  const setMessage = (next: string) =>
    setDraftsByTab((prev) => ({ ...prev, [tab]: next }));

  const toggleIntentModel = (name: string) =>
    setSelectedModels((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name],
    );

  const policyQ = useQuery({
    queryKey: ["public-shield-policy"],
    queryFn: fetchPublicShieldPolicy,
    enabled: inquiryModalOpen,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (inquiryModalOpen) {
      const nextTab = normalizeTab(inquiryModalTab);
      setTab(nextTab);
      setBudget(inquiryModalBudgetTier ? BUDGET_TIER_MAP[inquiryModalBudgetTier] : BUDGET_OPTIONS[0]!);
      setErr(null);
      setDoneId(null);
      if (authUser?.username && !contact) {
        setContact(authUser.username);
      }
    }
  }, [inquiryModalOpen, inquiryModalTab, inquiryModalBudgetTier, authUser?.username]);

  if (!inquiryModalOpen) return null;

  const bc = policyQ.data?.businessContact;
  const email = bc?.email || "submit@agentied.work";
  const ownerQq = "547366488";
  const qqGroup = bc?.qqGroup || "132871458";
  const wechat = bc?.wechat || "";
  const telegram = bc?.telegram || "";
  const isSupplierRecruit =
    tab === "business" && Boolean(inquiryModalContext && inquiryModalContext.includes("源头供货"));
  const meta = isSupplierRecruit
    ? {
        ...TAB_META.business,
        title: "上游源头供货自荐 · 高并发一手直连对接",
        desc: "面向拥有官方企业折扣、云厂商直签或高稳一手号池的源头供应商（拒收二道混池）。先提交渠道来源与报价口径，获邀后通过受控凭据通道验真，请勿在普通表单填写 API Key。",
        placeholderMsg:
          "请说明：1. 供货模型与渠道来源（如云厂商直签 / 官方企业直连）；2. 可供并发 RPM/TPM 与人民币底价（每 1M）；3. 发票与对公结算条件（请勿在此粘贴任何 API Key）…",
      }
    : TAB_META[tab];

  const copyVal = async (key: string, value: string) => {
    if (!value) return;
    const ok = await copyTextHonestly(value);
    if (!ok) return;
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedMessage = message.trim();
    const enterpriseSummaryParts = meta.showEnterpriseFields
      ? [
          selectedModels.length > 0 ? `意向模型：${selectedModels.join(" / ")}` : "",
          expectedUsage.trim() ? `预期用量：${expectedUsage.trim()}` : "",
        ].filter(Boolean)
      : [];
    const composedBody = [...enterpriseSummaryParts, trimmedMessage].filter(Boolean).join("\n");
    if (composedBody.length < 4) {
      setErr("请勾选意向模型或填写至少 4 个字的需求说明，方便对接专员准确回复。");
      return;
    }
    if (/\b(?:sk|rk|pk|ak)-[A-Za-z0-9._-]{16,}/.test(composedBody)) {
      setErr("检测到疑似 API 密钥，请先移除密钥再提交；如需实测验真将在获邀后走受控通道。");
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const res = await submitBusinessInquiry({
        kind: tab,
        contact: contact.trim(),
        organization: organization.trim(),
        domain: meta.showDomain ? domain.trim() : undefined,
        budget: meta.showEnterpriseFields ? budget : undefined,
        invoiceType: meta.showEnterpriseFields ? invoiceType : undefined,
        sourcePage: typeof window !== "undefined" ? window.location.pathname : undefined,
        message: (inquiryModalContext ? `[来源: ${inquiryModalContext}] ` : "") + composedBody,
      });
      setDoneId(res.id);
      setMessage("");
      setExpectedUsage("");
    } catch (e2: unknown) {
      setErr(e2 instanceof Error ? e2.message : "提交失败，请直接通过邮箱或 QQ 群联系对接");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="企业采购、认证入驻与申诉复核"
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
              ) : (
                <Handshake className="h-4.5 w-4.5" />
              )}
            </span>
            <div>
              <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">{meta.title}</h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400">
                企业采购开票 · 认证入驻 · 申诉复核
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
          {/* 3-Mode Tabs */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80">
            {TAB_ORDER.map((k) => {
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

          <p className="mt-3 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
            {meta.desc}
          </p>

          {/* Context carry-over notice */}
          {inquiryModalContext && (
            <div className="mt-2.5 rounded-lg border border-slate-200/85 bg-slate-50/90 px-3 py-1.5 text-[11.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-100">已自动附带方案信息：</span>
              <span className="font-mono text-[11px]">{inquiryModalContext}</span>
            </div>
          )}

          {/* Enterprise Value Proposition Pills + Calculator Link */}
          {meta.showEnterpriseFields && (
            <div className="mt-2.5 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  "三档按月采购量洽谈",
                  "统一账单告别分散报销",
                  "规范对公、三流一致",
                  "已跑通线路按量试运行",
                  "合同书面核定细则",
                  "工作日内专人响应",
                ].map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
                  >
                    <FileText className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    {tag}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/api"
                  onClick={() => appStore.closeInquiryModal()}
                  className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  <Calculator className="h-3.5 w-3.5" />
                  去自营 API 查看实时报价并小额试跑 →
                </Link>
                <Link
                  href="/business"
                  onClick={() => appStore.closeInquiryModal()}
                  className="text-[12px] font-medium text-slate-500 hover:text-blue-600 hover:underline dark:text-slate-400"
                >
                  查看对公与开票说明 →
                </Link>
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
                href={tab === "whitelist" ? "/governance" : "/advertise"}
                onClick={() => appStore.closeInquiryModal()}
                className="text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                {tab === "whitelist" ? "查看平台治理与申诉宪章 →" : "查看团队开票与认证合作说明 →"}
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
              {ownerQq && (
                <button
                  type="button"
                  onClick={() => copyVal("ownerQq", ownerQq)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-[12px] font-medium text-blue-800 hover:border-blue-300 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>站长 QQ：<span className="font-mono font-semibold">{ownerQq}</span></span>
                  {copiedKey === "ownerQq" ? (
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
                工单编号：<span className="font-mono font-semibold">{doneId}</span> · 我们将在工作日内通过你留下的联系方式核对细则并回复。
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
                    {meta.showEnterpriseFields ? "研发团队 / 工作室 / 公司名称" : "品牌 / 团队名称"}
                  </label>
                  <input
                    type="text"
                    value={organization}
                    onChange={(e) => setOrganization(e.target.value)}
                    placeholder={
                      meta.showEnterpriseFields ? "例如：XX 研发工作室 / XX 科技有限公司" : "选填（个人可留空）"
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              </div>

              {meta.showEnterpriseFields && (
                <>
                  <div>
                    <label className="mb-1.5 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                      意向模型与使用场景（可多选）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {INTENT_MODEL_OPTIONS.map((modelName) => {
                        const checked = selectedModels.includes(modelName);
                        return (
                          <button
                            key={modelName}
                            type="button"
                            onClick={() => toggleIntentModel(modelName)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                              checked
                                ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:border-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-200"
                                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                            }`}
                          >
                            <span
                              className={`grid h-3.5 w-3.5 place-items-center rounded border text-[10px] ${
                                checked
                                  ? "border-emerald-600 bg-emerald-600 text-white"
                                  : "border-slate-300 dark:border-slate-600"
                              }`}
                            >
                              {checked ? "✓" : ""}
                            </span>
                            {modelName}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                      预期月用量（选填）
                    </label>
                    <input
                      type="text"
                      value={expectedUsage}
                      onChange={(e) => setExpectedUsage(e.target.value)}
                      placeholder="例如：月预算 ¥5,000 或月耗 1 亿 Token（可先填待评估）"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                        预计月消耗档位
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
                        开票与对账需求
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
                </>
              )}

              {meta.showDomain && (
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    {isSupplierRecruit ? "测试网关地址 / 源头站点域名（选填）" : "站点域名"}
                  </label>
                  <input
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder={isSupplierRecruit ? "例如 https://api.supplier.example/v1" : "例如 api.example.com"}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  {meta.showEnterpriseFields ? "补充说明（选填）" : "需求说明"} {!meta.showEnterpriseFields && <span className="text-rose-500">*</span>}
                </label>
                <textarea
                  required={!meta.showEnterpriseFields}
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
                  信息仅用于采购、认证或申诉核验，严格保密
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition disabled:opacity-60 ${
                    tab === "enterprise" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-blue-600 hover:bg-blue-700"
                  }`}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  {tab === "enterprise"
                    ? "预约对公采购洽谈"
                    : tab === "whitelist"
                      ? "提交申诉与复核"
                      : isSupplierRecruit
                        ? "提交源头供货自荐"
                        : "提交认证 / 合作咨询"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
