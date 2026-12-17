import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Building2,
  FileCheck2,
  FileText,
  Info,
  Layers,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { fmtMoney, fmtSecZh, SELF_OPERATED_PROFILES } from "@relay/shared";
import { fetchMarket, fetchSiteDetail, isMaskedDomain } from "../lib/api";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";

const CARD =
  "rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900";

const TEAM_SCENARIOS = [
  {
    icon: Users,
    title: "研发团队集体用车",
    desc: "按成员或项目拆分子 Key、模型白名单与额度上限，统一覆盖 Claude Code / Cursor / Codex / DeepSeek，告别分散报销。",
  },
  {
    icon: Layers,
    title: "高并发与多模态按量",
    desc: "DeepSeek 1:1 人民币按量、GPT Pro 按量及独立图片/视频通道统一结算，支持先小额公开通道实测再放量或配主备。",
  },
  {
    icon: Receipt,
    title: "对公转账与月度开票",
    desc: "统一对公账户充值、按月输出明细对账单并按书面协议规范开票（三流一致，具体税点与类目以签约前书面确认为准）。",
  },
] as const;

const PURCHASE_TIERS: readonly {
  id: "standard" | "quarter" | "custom";
  range: string;
  name: string;
  summary: string;
}[] = [
  {
    id: "standard",
    range: "¥1k–1w / 月",
    name: "标准对公",
    summary: "统一对公充值、成员/项目子 Key 分权与月度对账单，适用公开按量价或书面核定含税价。",
  },
  {
    id: "quarter",
    range: "¥1w–5w / 月",
    name: "季度协议",
    summary: "季度预付结算，优先覆盖 DeepSeek 等主力按量通道，部分非底价型号可按书面协议洽谈阶梯方案。",
  },
  {
    id: "custom",
    range: "¥5w+ / 月",
    name: "定制与代理",
    summary: "分组权限、对账周期、异构主备与代理合作模式一对一书面定制，工作日专人跟进。",
  },
];

const PROCUREMENT_STEPS = [
  {
    step: "01",
    title: "先在自营通道小额试跑",
    desc: "前往自营 API 查看实时公开价表并小额实测延迟、缓存命中与客户端兼容性。",
  },
  {
    step: "02",
    title: "确认模型清单与开票口径",
    desc: "提交团队主力模型与月均消耗，确认含税报价表、开票类目及对账单格式。",
  },
  {
    step: "03",
    title: "签约对公并分拆子 Key",
    desc: "完成书面协议与对公转账后开通主账号，按成员或项目分配子 Key 与额度阈值。",
  },
  {
    step: "04",
    title: "按月明细对账与开票",
    desc: "月底出具消耗明细对账单并按约开票，工作日专人响应账单核对与线路问题。",
  },
] as const;

const TRIAL_DOMAIN = "agentied.top";

export function BusinessPage() {
  const agentiedQ = useQuery({
    queryKey: ["site-detail", TRIAL_DOMAIN],
    queryFn: () => fetchSiteDetail(TRIAL_DOMAIN),
    staleTime: 120_000,
    retry: 1,
  });

  const enterpriseMarketQ = useQuery({
    queryKey: ["business-enterprise-market"],
    queryFn: () =>
      fetchMarket({
        model: "deepseek-v4.1-flash",
        sort: "value",
        scene: "enterprise",
        pageSize: 6,
      }),
    staleTime: 120_000,
    retry: 1,
  });

  const trialProfile = SELF_OPERATED_PROFILES[0];
  const trialDirectUrl = trialProfile
    ? buildSelfOpUrl(`https://${trialProfile.canonicalDomain}/`, "sla_selfop", {
        content: trialProfile.canonicalDomain,
      })
    : `https://${TRIAL_DOMAIN}/`;
  const trialQuotes = agentiedQ.data?.flagshipQuotes ?? [];
  const trialStation = agentiedQ.data?.station;
  const marketRows = enterpriseMarketQ.data?.rows ?? [];

  return (
    <div className="min-w-0 space-y-2 pb-10 text-slate-700 dark:text-slate-200">
      {/* Ultra-Compact Top Command Bar (aligned with MarketPage / SelfApiPage) */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="whitespace-nowrap text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white">
            团队采购与对公开票
          </h1>
          <span className="text-[11.5px] leading-tight text-slate-500 dark:text-slate-400">
            统一团队子 Key、对公转账与月度对账单 · 先在自营通道小额试跑再按书面协议签约
          </span>
        </div>

        <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 text-[11.5px] sm:w-auto">
          <Link
            href="/api"
            className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-3 py-1 font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:px-2.5 sm:py-0.5 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            查看自营实时报价 <ArrowRight className="h-3 w-3 text-slate-400" />
          </Link>
          <Link
            href="/?scene=enterprise"
            className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-3 py-1 font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:px-2.5 sm:py-0.5 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            全市场合规选站
          </Link>
          <button
            type="button"
            onClick={() => appStore.openInquiryModal("enterprise", "团队采购与开票说明页")}
            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 sm:min-h-0 sm:w-auto sm:rounded-full sm:px-2.5 sm:py-0.5 sm:text-[11.5px]"
          >
            <FileCheck2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
            对接团队采购 / 开票
          </button>
        </div>
      </div>

      {/* Unified Overview Card: Scenarios + Clickable Monthly Tiers */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-3 md:divide-x md:divide-y-0 dark:divide-slate-800">
          {TEAM_SCENARIOS.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="flex items-start gap-2.5 px-4 py-3">
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">{item.title}</div>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-2.5 border-t border-slate-100 bg-slate-50/55 p-3 md:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/35">
          {PURCHASE_TIERS.map((tier) => (
            <button
              key={tier.id}
              type="button"
              onClick={() =>
                appStore.openInquiryModal("enterprise", `档位:${tier.name}(${tier.range})`, tier.id)
              }
              className="flex w-full min-h-[40px] flex-col justify-between rounded-lg border border-slate-200/85 bg-white p-3.5 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/30 sm:px-3.5 sm:py-2.5 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-blue-600"
            >
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 sm:text-[12.5px] dark:text-white">
                    {tier.name}
                  </span>
                  <span className="font-mono text-[11.5px] font-semibold text-blue-700 tnum dark:text-blue-300">
                    {tier.range}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {tier.summary}
                </p>
              </div>
              <span className="mt-2.5 inline-flex min-h-[40px] w-full items-center justify-center gap-1 rounded-lg bg-blue-50 px-3 text-[12px] font-semibold text-blue-700 sm:hidden dark:bg-blue-950/60 dark:text-blue-300">
                对接{tier.name}方案 <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Dual Live Procurement Data Grid */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Self-Op Live Quotes */}
        <div className={`${CARD} flex flex-col justify-between overflow-hidden lg:col-span-6`}>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-linear-to-r from-blue-50/50 via-transparent to-transparent px-4 py-2.5 dark:border-slate-800 dark:from-blue-950/30">
              <div className="flex items-center gap-2">
                <Building2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-semibold text-slate-900 dark:text-white">自营直采通道实时价</span>
                <code className="font-mono text-[11.5px] text-slate-500 dark:text-slate-400">
                  {TRIAL_DOMAIN}
                </code>
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 tnum dark:text-slate-400">
                <Activity className="h-3 w-3 text-slate-400" />
                {trialStation
                  ? `抓价可达 ${trialStation.uptime30d != null ? `${trialStation.uptime30d.toFixed(1)}%` : "统计中"}${
                      trialStation.medianMs != null ? ` · ${fmtSecZh(trialStation.medianMs)}` : ""
                    }`
                  : agentiedQ.isLoading
                    ? "读取中…"
                    : "公开档案"}
              </span>
            </div>

            <div className="min-w-0">
              {agentiedQ.isLoading ? (
                <p className="px-4 py-6 text-xs text-slate-400">正在读取 {TRIAL_DOMAIN} 实时报价…</p>
              ) : agentiedQ.isError ? (
                <div className="flex items-center justify-between gap-2 px-4 py-5 text-xs text-amber-700 dark:text-amber-300">
                  <span>实时报价加载失败，请重试或前往自营 API 页查看。</span>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void agentiedQ.refetch()}
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      重试
                    </button>
                    <Link
                      href="/api"
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      去自营 API →
                    </Link>
                  </div>
                </div>
              ) : trialQuotes.length === 0 ? (
                <div className="flex items-center justify-between px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
                  <span>暂无公开旗舰报价摘要，可直接前往自营 API 查看完整模型表。</span>
                  <Link
                    href="/api"
                    className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    去自营 API →
                  </Link>
                </div>
              ) : (
                <>
                  {/* Mobile Stacked Self-Op Quote Cards (< md) */}
                  <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                    {trialQuotes.slice(0, 6).map((q) => (
                      <div key={`m-sq-${q.modelSlug}-${q.groupName}`} className="space-y-1.5 px-3.5 py-2.5 text-xs tnum">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-semibold text-slate-900 dark:text-white">
                            {q.displayName}
                          </span>
                          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            {q.groupName}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-slate-50/80 p-2 text-center dark:bg-slate-800/50">
                          <div>
                            <div className="text-[10px] text-slate-400">输入 ¥/M</div>
                            <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                              {fmtMoney(q.inputCny)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">输出 ¥/M</div>
                            <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                              {fmtMoney(q.outputCny)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">缓存命中</div>
                            <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                              {q.cacheCny != null ? fmtMoney(q.cacheCny) : "未公开"}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Desktop Self-Op Quotes Table (>= md) */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full min-w-[460px] border-collapse text-left text-xs tnum">
                      <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                        <tr>
                          <th className="px-4 py-2 font-semibold">模型 / 分组</th>
                          <th className="px-3 py-2 text-right font-semibold">输入 ¥/M</th>
                          <th className="px-3 py-2 text-right font-semibold">输出 ¥/M</th>
                          <th className="px-4 py-2 text-right font-semibold">缓存命中 ¥/M</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
                        {trialQuotes.slice(0, 6).map((q) => (
                          <tr
                            key={`${q.modelSlug}-${q.groupName}`}
                            className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                          >
                            <td className="px-4 py-2">
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {q.displayName}
                              </div>
                              <div className="font-mono text-[10.5px] text-slate-400">{q.groupName}</div>
                            </td>
                            <td className="px-3 py-2 text-right">{fmtMoney(q.inputCny)}</td>
                            <td className="px-3 py-2 text-right">{fmtMoney(q.outputCny)}</td>
                            <td className="px-4 py-2 text-right">
                              {q.cacheCny != null ? fmtMoney(q.cacheCny) : "未公开"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-3.5 py-2.5 text-[11.5px] sm:px-4 dark:border-slate-800 dark:bg-slate-950/30">
            <div className="flex w-full flex-wrap gap-2 sm:w-auto">
              <a
                href={trialDirectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 py-1 font-semibold text-white hover:bg-blue-700 sm:min-h-0 sm:flex-none sm:px-2.5"
              >
                访问 {TRIAL_DOMAIN} <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
              <Link
                href={`/site/${TRIAL_DOMAIN}`}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:flex-none sm:px-2.5 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                公开报价档案
              </Link>
            </div>
            <Link
              href="/api"
              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              全部自营模型与分组 →
            </Link>
          </div>
        </div>

        {/* Live Enterprise-Compliant Market Comparison */}
        <div className={`${CARD} flex flex-col justify-between overflow-hidden lg:col-span-6`}>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/50 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950/35">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                全市场「企业合规」在售对比（DeepSeek-V4.1-Flash）
              </span>
              <Link
                href="/?scene=enterprise"
                className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                全部合规站 →
              </Link>
            </div>

            <div className="min-w-0">
              {enterpriseMarketQ.isLoading ? (
                <p className="px-4 py-6 text-xs text-slate-400">正在同步全市场企业合规候选…</p>
              ) : enterpriseMarketQ.isError ? (
                <div className="flex items-center justify-between gap-2 px-4 py-5 text-xs text-amber-700 dark:text-amber-300">
                  <span>全市场企业合规候选加载失败，请重试或前往首页查看。</span>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void enterpriseMarketQ.refetch()}
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      重试
                    </button>
                    <Link
                      href="/?scene=enterprise"
                      className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      进入合规选站 →
                    </Link>
                  </div>
                </div>
              ) : marketRows.length === 0 ? (
                <div className="flex items-center justify-between px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
                  <span>当前筛选暂无匹配候选，可前往首页企业合规场景浏览完整比价池。</span>
                  <Link
                    href="/?scene=enterprise"
                    className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    进入合规选站 →
                  </Link>
                </div>
              ) : (
                <>
                  {/* Mobile Stacked Enterprise Market Cards (< md) */}
                  <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                    {marketRows.slice(0, 6).map((row) => {
                      const targetKey = isMaskedDomain(row.domain)
                        ? row.siteToken || row.domain
                        : row.domain;
                      return (
                        <div key={`m-em-${row.siteToken || row.domain}`} className="space-y-1.5 px-3.5 py-2.5 text-xs tnum">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <Link
                                href={`/site/${encodeURIComponent(targetKey)}`}
                                className="block truncate font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                              >
                                {row.name || row.domain}
                              </Link>
                              <div className="truncate font-mono text-[10.5px] text-slate-400">
                                {row.quote.groupName} · {row.passport?.rateGrade ?? "L-C"}
                              </div>
                            </div>
                            <div className="shrink-0">
                              {row.supportsInvoice ? (
                                <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  可开票
                                </span>
                              ) : row.supportsContract ? (
                                <span className="inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                  书面合同
                                </span>
                              ) : (
                                <span className="text-[10.5px] text-slate-400">公开透明</span>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-slate-50/80 p-2 text-center dark:bg-slate-800/50">
                            <div>
                              <div className="text-[10px] text-slate-400">输入 ¥/M</div>
                              <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                                {fmtMoney(row.quote.inputCny)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-400">输出 ¥/M</div>
                              <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                                {fmtMoney(row.quote.outputCny)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-400">30天可达</div>
                              <div className="mt-0.5 font-semibold text-emerald-700 dark:text-emerald-400">
                                {row.uptime30d != null ? `${row.uptime30d.toFixed(1)}%` : "—"}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Enterprise Market Table (>= md) */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full min-w-[480px] border-collapse text-left text-xs tnum">
                      <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                        <tr>
                          <th className="px-4 py-2 font-semibold">站点 / 口径</th>
                          <th className="px-3 py-2 text-right font-semibold">输入 ¥/M</th>
                          <th className="px-3 py-2 text-right font-semibold">输出 ¥/M</th>
                          <th className="px-3 py-2 text-right font-semibold">30天可达</th>
                          <th className="px-4 py-2 text-right font-semibold">合规标签</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
                        {marketRows.slice(0, 6).map((row) => {
                          const targetKey = isMaskedDomain(row.domain)
                            ? row.siteToken || row.domain
                            : row.domain;
                          return (
                            <tr
                              key={row.siteToken || row.domain}
                              className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                            >
                              <td className="px-4 py-2">
                                <Link
                                  href={`/site/${encodeURIComponent(targetKey)}`}
                                  className="font-semibold text-slate-900 hover:text-blue-600 hover:underline dark:text-white dark:hover:text-blue-400"
                                >
                                  {row.name || row.domain}
                                </Link>
                                <div className="font-mono text-[10.5px] text-slate-400">
                                  {row.quote.groupName} · {row.passport?.rateGrade ?? "L-C"}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right">{fmtMoney(row.quote.inputCny)}</td>
                              <td className="px-3 py-2 text-right">{fmtMoney(row.quote.outputCny)}</td>
                              <td className="px-3 py-2 text-right">
                                {row.uptime30d != null ? `${row.uptime30d.toFixed(1)}%` : "—"}
                              </td>
                              <td className="px-4 py-2 text-right">
                                {row.supportsInvoice ? (
                                  <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                    可开票
                                  </span>
                                ) : row.supportsContract ? (
                                  <span className="inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                    书面合同
                                  </span>
                                ) : (
                                  <span className="text-[10.5px] text-slate-400">公开透明</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/30">
            <span className="text-slate-500 dark:text-slate-400">
              内部运营或供应商核价，请进入运维采购工作台
            </span>
            <Link
              href="/admin?tab=procurement"
              className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              内部进货采购台 →
            </Link>
          </div>
        </div>
      </section>

      {/* Compact Onboarding Process */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
          <div className="flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-xs font-semibold text-slate-900 dark:text-white">对接流程与开票口径</h2>
          </div>
          <div className="flex items-center gap-3 text-[11.5px]">
            <Link href="/governance" className="font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400">
              治理与透明度
            </Link>
            <Link href="/playground" className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
              实测沙盒 →
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
          {PROCUREMENT_STEPS.map((st) => (
            <div key={st.step} className="px-4 py-3">
              <span className="font-mono text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                STEP {st.step}
              </span>
              <div className="mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">{st.title}</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                {st.desc}
              </p>
            </div>
          ))}
        </div>

        <div className="flex items-start gap-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-[11.5px] leading-relaxed text-slate-500 dark:border-slate-800 dark:bg-slate-950/35 dark:text-slate-400">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
          <span>
            合同主体、收款主体与开票主体保持三流一致；公开按量价、含税报价表、开票类目及工作日响应细则均以双方正式签署的书面合同为准。
          </span>
        </div>
      </section>
    </div>
  );
}
