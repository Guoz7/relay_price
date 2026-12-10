import { useState } from "react";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Building2,
  Calculator,
  CheckCircle2,
  Crown,
  FileCheck2,
  FileText,
  Headset,
  KeyRound,
  Printer,
  Receipt,
  Scale,
  ShieldCheck,
  Users,
} from "lucide-react";
import { MEMBERSHIP_PLAN, SELF_OPERATED_PROFILES } from "@relay/shared";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";

type TeamSizeOption = {
  id: string;
  label: string;
  sub: string;
  avgDevs: number;
};

const TEAM_SIZE_OPTIONS: TeamSizeOption[] = [
  { id: "1-5", label: "1–5人工作室", sub: "初创小队 / 独立工作室", avgDevs: 3 },
  { id: "6-10", label: "6–10人研发团队", sub: "标准敏捷开发组", avgDevs: 8 },
  { id: "11-20", label: "11–20人外包/创业公司", sub: "多项目并行交付团队", avgDevs: 15 },
];

const BUDGET_PRESETS = [1000, 4000, 8000, 15000, 30000] as const;

const INVOICE_TYPES = ["增值税专用发票", "增值税普通发票"] as const;
type InvoiceType = (typeof INVOICE_TYPES)[number];

const MODEL_MIX_OPTIONS = [
  { id: "DeepSeek 1:1按量", hint: "主推 1:1 人民币透明计费，适合日常高频推理与补全" },
  { id: "GPT Pro 按量", hint: "复杂架构设计、多语言与常规通用推理主力" },
  { id: "Claude 编程主力", hint: "Claude Code / Cursor 重度长上下文重构与代码审查" },
  { id: "多模态图片/视频", hint: "设计出图、营销素材与视频生成按次/按量调用" },
] as const;

const CORE_NEEDS = [
  {
    icon: Receipt,
    title: "一张增值税专票 / 普票直接入账",
    desc: "告别程序员各自买卡、到处拼凑个人收据或无法报销的麻烦；通过合作正规企业主体统一对公签约并开具合规发票，财务一条线入账。",
  },
  {
    icon: FileText,
    title: "一个统一账单管住全队程序员用量",
    desc: "统一对公账户充值，按项目或成员拆分子 Key，月底出具结构化 PDF / Excel 对账单，账面单价直接对齐站内 1:1 人民币公开价表。",
  },
  {
    icon: Activity,
    title: "主备通道不断线，赶工期不卡壳",
    desc: "Agentied API 与 Odys API 双自营透明通道可互为主备，并支持在站内与头部第三方认证站横向对照，减少单通道抖动对研发进度的拖累。",
  },
  {
    icon: Headset,
    title: "专属人工排障与故障响应（按书面采购协议核定）",
    desc: "接口报错、协议兼容、缓存命中与账单核对等问题由专属联系人跟进；响应时效与覆盖边界仅以双方正式签署的协议为准，不做口头承诺。",
  },
];

const PROCUREMENT_STEPS = [
  {
    step: "01",
    title: "测算用量并小额试跑",
    desc: "先用上方测算器选好团队规模、主力模型与发票类型；支持先按小额流量在公开通道实测延迟、工具调用与计费口径，满意再走对公。",
  },
  {
    step: "02",
    title: "确认开票与对账方案",
    desc: "无冗长招投标流程：按月度预算与实际消耗核定合作正规企业主体、开票类目（专票 / 普票）、结算周期与月度 PDF/Excel 对账单格式。",
  },
  {
    step: "03",
    title: "对公签约并分配子 Key",
    desc: "双方签署书面采购协议并完成对公充值；团队管理员可按研发成员或外包项目分配子 Key，统一监控额度与异常波动。",
  },
  {
    step: "04",
    title: "按月对账与书面履约",
    desc: "月底交付明细对账单并按合同开票；具体开票税点、对公服务费与书面 SLA 边界均以双方正式签署的协议为准，不做口头夸大承诺。",
  },
];

const COMPLIANCE_POINTS = [
  {
    title: "专为 1–20 人敏捷团队，不搞大厂繁琐审批",
    detail: "月耗 ¥1,000 起即可发起开票与统一账单对接，沟通路径短、试跑成本低，适合外包交付团队、SaaS 创业公司与 AI 应用工作室。",
  },
  {
    title: "合作正规企业主体合规开票对接",
    detail: "可根据采购方案对接开具增值税专用发票或普通发票；开票主体、税点与对公服务费在签约前全部书面核定，绝无隐藏加价。",
  },
  {
    title: "100% 诚实披露 SLA 边界",
    detail: "我们不在公开网页虚构固定赔付比例或未经签署的 7×24 分钟级响应承诺；所有可用率目标、升级联系人与支持边界按双方书面合同执行。",
  },
  {
    title: "与第三方认证站并排客观对比",
    detail: "在「企业合规」场景中，平台自营站与所有已登记可开票的第三方认证站均按同一套同源探活指标公开展示，方便团队自主选型或搭配主备。",
  },
];

export function BusinessPage() {
  const [teamSizeId, setTeamSizeId] = useState<string>("6-10");
  const [monthlyBudget, setMonthlyBudget] = useState<number>(4000);
  const [invoiceType, setInvoiceType] = useState<InvoiceType>("增值税专用发票");
  const [selectedModels, setSelectedModels] = useState<string[]>([
    "DeepSeek 1:1按量",
    "Claude 编程主力",
  ]);

  const activeTeam =
    TEAM_SIZE_OPTIONS.find((item) => item.id === teamSizeId) ?? TEAM_SIZE_OPTIONS[1]!;

  const toggleModel = (modelLabel: string) => {
    setSelectedModels((prev) =>
      prev.includes(modelLabel) ? prev.filter((item) => item !== modelLabel) : [...prev, modelLabel],
    );
  };

  const annualBudget = monthlyBudget * 12;
  const perDevMonthly = Math.round(monthlyBudget / activeTeam.avgDevs);
  const modelMixText =
    selectedModels.length > 0 ? selectedModels.join(" / ") : "按实际调用模型汇总";

  const summaryContextText = [
    `小团队测算`,
    `规模:${activeTeam.label}`,
    `月预算:¥${monthlyBudget.toLocaleString()}`,
    `发票:${invoiceType}`,
    `模型:${modelMixText}`,
  ].join(" · ");

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900 print:border-slate-300 print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <Building2 className="h-3.5 w-3.5" />
              企业采购 · 1–20 人敏捷团队专供 · 统一账单 + 合规开票 + 专属排障
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              企业采购 · 统一充值账单、增值税专票与专属排障
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              面向 1–20 人研发团队、外包公司与创业工作室，不做大厂冗长招投标，专门解决 4 个刚需：
              <strong className="font-semibold text-slate-900 dark:text-white">
                一张增值税专票/普票入账、一个统一账单管理所有程序员用量、主备通道不断线、专属人工排障与故障响应
              </strong>
              。所有数据与自营通道探活指标均公开可核验，响应时效与服务边界均按书面采购协议核定，绝不虚构固定赔付承诺。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", summaryContextText)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
            >
              <FileCheck2 className="h-4 w-4" />
              预约小团队开票对接
            </button>
            <a
              href="#studio-calc"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Calculator className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              测算并打印方案单 ↓
            </a>
          </div>
        </div>

        {/* 4 Core Enterprise Needs */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 md:grid-cols-2 lg:grid-cols-4 dark:border-slate-800">
          {CORE_NEEDS.map((need) => {
            const Icon = need.icon;
            return (
              <div
                key={need.title}
                className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-4 dark:border-slate-800 dark:bg-slate-950/50"
              >
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-100/85 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                    <Icon className="h-4 w-4" />
                  </span>
                  <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">
                    {need.title}
                  </h2>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {need.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Interactive 「小团队统一账单与开票方案测算器」 */}
      <section
        id="studio-calc"
        className="rounded-2xl border border-emerald-200/85 bg-white p-6 shadow-xs dark:border-emerald-900/60 dark:bg-slate-900 print:border-slate-300 print:shadow-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              小团队统一账单与开票方案测算器（支持打印给老板 / 财务审批）
            </h2>
          </div>
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400 print:hidden">
            实时生成结构化采购参考单 · 100% 诚实核定口径
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Interactive Controls (hidden when printing so printable summary shines) */}
          <div className="space-y-4 lg:col-span-6 print:hidden">
            {/* Team size selector */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Users className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                1. 选择研发团队规模
              </div>
              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {TEAM_SIZE_OPTIONS.map((opt) => {
                  const active = opt.id === teamSizeId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTeamSizeId(opt.id)}
                      className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                        active
                          ? "border-emerald-500 bg-emerald-50/85 text-emerald-950 shadow-xs dark:border-emerald-500 dark:bg-emerald-950/45 dark:text-emerald-100"
                          : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      }`}
                    >
                      <div className="text-xs font-bold">{opt.label}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {opt.sub}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Monthly API budget slider */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="sla-monthly-budget"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  2. 团队预计月均 API 采购预算
                </label>
                <span className="font-mono text-lg font-bold text-emerald-600 tnum dark:text-emerald-400">
                  ¥{monthlyBudget.toLocaleString()}
                  <span className="ml-0.5 text-xs font-medium text-slate-500">/月</span>
                </span>
              </div>
              <input
                id="sla-monthly-budget"
                type="range"
                min={1000}
                max={30000}
                step={500}
                value={monthlyBudget}
                onChange={(e) => setMonthlyBudget(Number(e.target.value))}
                className="mt-3 w-full accent-emerald-600 cursor-pointer"
              />
              <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400 tnum">
                <span>¥1,000</span>
                <span>¥10,000</span>
                <span>¥20,000</span>
                <span>¥30,000</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {BUDGET_PRESETS.map((amt) => {
                  const active = monthlyBudget === amt;
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setMonthlyBudget(amt)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11.5px] font-semibold tnum transition-colors ${
                        active
                          ? "bg-emerald-600 text-white shadow-xs"
                          : "border border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      }`}
                    >
                      ¥{amt.toLocaleString()}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Invoice type */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                3. 期望开具发票类型
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                {INVOICE_TYPES.map((inv) => {
                  const active = invoiceType === inv;
                  return (
                    <button
                      key={inv}
                      type="button"
                      onClick={() => setInvoiceType(inv)}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-all ${
                        active
                          ? "border-emerald-500 bg-emerald-600 text-white shadow-xs"
                          : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      }`}
                    >
                      <Receipt className="h-3.5 w-3.5" />
                      {inv}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Primary model mix checkboxes */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                4. 团队主力调用模型组合（可多选）
              </div>
              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {MODEL_MIX_OPTIONS.map((m) => {
                  const checked = selectedModels.includes(m.id);
                  return (
                    <label
                      key={m.id}
                      className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 transition-colors ${
                        checked
                          ? "border-emerald-400 bg-emerald-50/75 dark:border-emerald-700 dark:bg-emerald-950/40"
                          : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModel(m.id)}
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-emerald-600"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          {m.id}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {m.hint}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: 100% Honest Printable Procurement Plan Summary Card */}
          <div className="lg:col-span-6 print:col-span-12">
            <div className="flex h-full flex-col justify-between rounded-2xl border border-emerald-200/90 bg-gradient-to-br from-emerald-50/50 via-white to-slate-50/60 p-5 dark:border-emerald-900/70 dark:from-emerald-950/25 dark:via-slate-900 dark:to-slate-950/60 print:border-slate-400 print:bg-white">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200/70 pb-3 dark:border-emerald-900/60 print:border-slate-300">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                      RelayPrice · 小团队 API 采购与开票参考方案单
                    </div>
                    <h3 className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">
                      {activeTeam.label} · 统一账单与{invoiceType}方案
                    </h3>
                  </div>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                    100% 诚实核定口径
                  </span>
                </div>

                {/* Key Metrics Grid */}
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">月均用量预算</div>
                    <div className="mt-0.5 font-mono text-xl font-bold text-emerald-600 tnum dark:text-emerald-400">
                      ¥{monthlyBudget.toLocaleString()}
                      <span className="ml-0.5 text-xs font-normal text-slate-500">/月</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500 tnum dark:text-slate-400">
                      年化参考 ¥{annualBudget.toLocaleString()} · 人均约 ¥{perDevMonthly.toLocaleString()}/月
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">发票与结算方式</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white">
                      {invoiceType}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      统一对公账户充值 · 月度结算对账
                    </div>
                  </div>
                </div>

                {/* Selected Models */}
                <div className="mt-3 rounded-xl border border-slate-200/80 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    已选主力模型组合
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {selectedModels.length > 0 ? (
                      selectedModels.map((m) => (
                        <span
                          key={m}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-[11.5px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                        >
                          {m}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-slate-500">按实际调用模型全量汇总</span>
                    )}
                  </div>
                </div>

                {/* Deliverable Checklist */}
                <ul className="mt-4 space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      <strong className="font-semibold text-slate-900 dark:text-white">
                        统一对公账户充值 + 月度 PDF / Excel 对账单：
                      </strong>
                      按研发成员或项目归集消耗，单价直接对齐站内 1:1 人民币公开价表，财务无需收零散个人报销小票。
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      <strong className="font-semibold text-slate-900 dark:text-white">
                        合作正规企业主体合规开票对接：
                      </strong>
                      支持对接开具{invoiceType}并签订正规书面采购协议，满足企业报销、税务抵扣与外包成本核算需求。
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      <strong className="font-semibold text-slate-900 dark:text-white">
                        双自营透明通道互为主备：
                      </strong>
                      可同时配置 Agentied API 与 Odys API（并可搭配站内其他认证站），降低单一节点波动对团队交付的影响。
                    </span>
                  </li>
                </ul>

                {/* Mandatory 100% Honest Disclosure */}
                <div className="mt-4 rounded-xl border border-amber-200/85 bg-amber-50/75 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <strong>诚实边界声明：</strong>
                  具体开票税点、对公服务费与书面 SLA 条款按实际采购方案与双方合同核定，不在公开页面虚构固定赔付比例。
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-emerald-200/70 pt-4 dark:border-emerald-900/60 print:hidden">
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("enterprise", summaryContextText)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
                >
                  <FileCheck2 className="h-4 w-4" />
                  带当前测算预约开票对接
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Printer className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                  打印 / 另存为采购方案单
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Self-Operated Profiles (Verified Transparent Cards with UTM) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              一、平台自营主备通道档案（与第三方同源探活、零算法加权）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              小团队统一账单可直接复用以下两套自营透明通道互为主备；全部承诺可公开复核，不设自营算法加分。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 print:hidden">
            <Link
              href="/?scene=enterprise"
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              去企业合规场景横向比价 <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/governance"
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              中立宪章与同源监控
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {SELF_OPERATED_PROFILES.map((profile) => {
            const directUrl = buildSelfOpUrl(`https://${profile.canonicalDomain}/`, "sla_selfop", {
              content: profile.canonicalDomain,
            });
            return (
              <div
                key={profile.canonicalDomain}
                className="flex flex-col justify-between rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 print:border-slate-300 print:shadow-none"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        {profile.brand}
                      </h3>
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                        {profile.badge}
                      </span>
                    </div>
                    <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {profile.canonicalDomain}
                    </code>
                  </div>

                  <p className="mt-2 text-[13px] font-medium text-slate-800 dark:text-slate-200">
                    {profile.tagline}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {profile.pricingModelSummary}
                  </p>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {profile.supportsInvoice && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> 支持对公开票对接
                      </span>
                    )}
                    {profile.supportsContract && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        <FileText className="h-3 w-3" /> 支持书面合同
                      </span>
                    )}
                    {profile.supportsSlaDoc && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                        <Activity className="h-3 w-3" /> 可书面核定 SLA 边界
                      </span>
                    )}
                  </div>

                  <ul className="mt-4 space-y-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
                    {profile.verifiedCommitments.map((item) => (
                      <li key={item.title} className="text-xs leading-relaxed">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <span>{item.title}</span>
                        </div>
                        <p className="mt-0.5 pl-5 text-slate-600 dark:text-slate-300">
                          {item.detail}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800 print:hidden">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={directUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
                    >
                      访问 {profile.brand} <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                    <Link
                      href={`/site/${encodeURIComponent(profile.canonicalDomain)}`}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      公开档案与报价
                    </Link>
                  </div>
                  <Link
                    href="/governance"
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400"
                  >
                    同源探活证明 →
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Agile Compliance & Invoicing Process */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 print:border-slate-300">
        <div className="flex items-center gap-2">
          <FileCheck2 className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            二、敏捷团队对公开票与 SLA 诚实说明
          </h2>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {COMPLIANCE_POINTS.map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <h3 className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {item.detail}
              </p>
            </div>
          ))}
        </div>

        <h3 className="mt-6 text-[13.5px] font-bold text-slate-900 dark:text-white">
          4 步轻量对接流程（无冗长招投标）
        </h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PROCUREMENT_STEPS.map((st) => (
            <div
              key={st.step}
              className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/40"
            >
              <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400">
                STEP {st.step}
              </span>
              <div className="mt-1 text-xs font-bold text-slate-900 dark:text-white">
                {st.title}
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                {st.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Bottom CTA Strip (Team + Personal Membership Cross-Link) */}
      <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/45 p-6 dark:border-emerald-900/60 dark:bg-emerald-950/25 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Scale className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
              准备把团队分散报销收拢成一张对账单与增值税发票？
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              点击预约将自动附带您上方测算的团队规模、月预算与模型组合；如果您是 1 人独立重度开发者不需要开专票，可以看个人会员（{MEMBERSHIP_PLAN.price}）；只想要一把 Key 跑全模型，请看自营 API。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", summaryContextText)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700"
            >
              <Building2 className="h-4 w-4" />
              带测算预约开票对接
            </button>
            <Link
              href="/membership"
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
            >
              <Crown className="h-3.5 w-3.5" />
              个人会员（{MEMBERSHIP_PLAN.price}）→
            </Link>
            <Link
              href="/api"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <KeyRound className="h-3.5 w-3.5" />
              自营 API →
            </Link>
            <Link
              href="/governance"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              治理与透明度宪章 →
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
