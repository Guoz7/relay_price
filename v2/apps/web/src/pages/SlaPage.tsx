import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  Building2,
  CheckCircle2,
  FileCheck2,
  FileText,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { SELF_OPERATED_PROFILES } from "@relay/shared";
import { appStore } from "../lib/store";

const PROCUREMENT_STEPS = [
  {
    step: "01",
    title: "需求与用量评估",
    desc: "提交团队主要调用模型（如 DeepSeek、Claude、GPT 等）、预计月消耗量与对公结算需求，支持月消耗 ¥2,000 起评估对接。",
  },
  {
    step: "02",
    title: "测试验证与账单对账",
    desc: "可先按实际业务流量小额试跑，对照公开价格表与站内明细核验计费口径、延迟与协议兼容性。",
  },
  {
    step: "03",
    title: "书面合同与开票核定",
    desc: "由正规合作资质主体完成对公签约，增值税专用发票 / 普通发票类型、开票明细及结算周期按采购方案书面核定。",
  },
  {
    step: "04",
    title: "按书面协议持续履约",
    desc: "具体服务指标、可用率边界、故障升级路径与响应时限均以双方正式签署的书面协议为准，不做口头夸大承诺。",
  },
];

const COMPLIANCE_POINTS = [
  {
    title: "正规合作主体对公签约",
    detail: "支持企业及研发团队通过正规合作资质主体签订采购合同与对公银行转账结算，便于财务入账与内审留痕。",
  },
  {
    title: "增值税专票 / 普票按方案核定",
    detail: "可根据采购规模与结算方案对接开具增值税专用发票或普通发票；开票主体、类目与税费口径在签约前书面确认，无隐形费用。",
  },
  {
    title: "SLA 与故障响应以书面协议为准",
    detail: "我们坚持 100% 诚实披露：不在公开网页虚构赔付比例或未经核验的 7×24 分钟级响应承诺；所有 SLA 与支持等级按双方签署协议执行。",
  },
  {
    title: "可与第三方认证站并排对比",
    detail: "在「企业合规」场景中，所有已登记支持开票的平台自营站与第三方认证站均按同一套客观指标公开展示，供采购团队自由选型。",
  },
];

export function SlaPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <Building2 className="h-3.5 w-3.5" />
              自营服务说明与企业合规采购指南
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              透明自营通道 · 企业对公签约与增值税开票说明
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              本页完整说明 RelayPrice 团队自营服务（<strong>Agentied API</strong> 与 <strong>Odys API</strong>）的计费口径、同源监控依据以及企业合规采购流程。我们只写可核验的真实事实，不虚构未签署的赔付比例或响应时限。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", "sla")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
            >
              <FileCheck2 className="h-4 w-4" />
              预约企业采购与开票评估
            </button>
            <Link
              href="/governance"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              查看同源监控与中立宪章
            </Link>
          </div>
        </div>
      </section>

      {/* Self-Operated Profiles */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              一、平台自营服务档案（与第三方同源探活、零算法加权）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              下方承诺均来自站内可公开复核配置与同源探活体系，点击即可查看实时公开站点详情页。
            </p>
          </div>
          <Link
            href="/?scene=enterprise"
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            去企业合规场景横向比价 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {SELF_OPERATED_PROFILES.map((profile) => (
            <div
              key={profile.canonicalDomain}
              className="flex flex-col justify-between rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">{profile.brand}</h3>
                    <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                      {profile.badge}
                    </span>
                  </div>
                  <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {profile.canonicalDomain}
                  </code>
                </div>

                <p className="mt-2 text-[13px] font-medium text-slate-800 dark:text-slate-200">{profile.tagline}</p>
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
                      <p className="mt-0.5 pl-5 text-slate-600 dark:text-slate-300">{item.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
                <Link
                  href={`/site/${encodeURIComponent(profile.canonicalDomain)}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  查看实时公开档案与报价 <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href="/governance"
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300"
                >
                  同源探活证明 →
                </Link>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Enterprise Compliance & Invoicing */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <FileCheck2 className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            二、企业合规采购、对公开票与 SLA 诚实说明
          </h2>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {COMPLIANCE_POINTS.map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <h3 className="text-[13.5px] font-bold text-slate-900 dark:text-white">{item.title}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{item.detail}</p>
            </div>
          ))}
        </div>

        {/* Procurement Flow */}
        <h3 className="mt-6 text-[13.5px] font-bold text-slate-900 dark:text-white">标准企业对接流程</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PROCUREMENT_STEPS.map((st) => (
            <div
              key={st.step}
              className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/40"
            >
              <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400">
                STEP {st.step}
              </span>
              <div className="mt-1 text-xs font-bold text-slate-900 dark:text-white">{st.title}</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">{st.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Same-Source Neutrality & CTA */}
      <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/45 p-6 dark:border-emerald-900/60 dark:bg-emerald-950/25">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Scale className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
              需要评估企业对公采购、开票方案或定制接入？
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              提交团队常用模型、月度预算范围与开票需求，我们将在核对后提供书面采购方案说明；您也可以直接进入「生产主力」或「企业合规」场景，将自营通道与全网第三方站点放在同一张表里客观对比。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", "sla")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700"
            >
              <Building2 className="h-4 w-4" />
              提交企业采购与开票咨询
            </button>
            <Link
              href="/?scene=production"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              查看生产主力榜 →
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
