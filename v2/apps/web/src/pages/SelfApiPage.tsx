import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  KeyRound,
  Layers,
  Receipt,
  Scale,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { fmtSecZh } from "@relay/shared";
import { fetchSiteDetail } from "../lib/api";

const ONEKEY_AGENTIED_URL =
  "https://agentied.top/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop";
const ONEKEY_ODYS_URL =
  "https://api.odys.work/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop";

const UNIFIED_BENEFITS = [
  {
    icon: KeyRound,
    title: "免逐站注册折腾",
    desc: "告别为了测 5 个模型去 5 家陌生站过校验、注册登录、各压 ¥10–¥50 沉没余额的折腾；一个透明底座账号即可直接调通主流模型。",
  },
  {
    icon: Server,
    title: "主备双通道容灾",
    desc: "底层无缝复用 Agentied（agentied.top）主力透明通道 + Odys（api.odys.work）高稳备线，核心研发与 Coding Agent 赶工期不断线。",
  },
  {
    icon: FileText,
    title: "1:1 人民币统一账单",
    desc: "全站严格按 Price=1、USDExchangeRate=1（1 元 = 500,000 额度）运行，页表标价即人民币实付，彻底杜绝虚高汇差与隐藏倍率套娃。",
  },
  {
    icon: Receipt,
    title: "1–20 人团队子 Key 与专票",
    desc: "工作室与创业团队可按项目/成员拆分子 Key、统一汇总对账，并通过合作正规企业主体对接开具增值税专票或普票。",
  },
] as const;

interface PricingTransparencyRow {
  line: string;
  groupLabel: string;
  upstreamBasis: string;
  sitePrice: string;
  isolationNote: string;
  modelSlug?: string;
}

const PRICING_TRANSPARENCY_ROWS: PricingTransparencyRow[] = [
  {
    line: "DeepSeek V4.1 Flash（主推核心）",
    groupLabel: "默认 / DS 按量组",
    upstreamBasis: "同源官方及高稳聚合上游，区分空闲 / 高峰档位与未缓存输入、输出、缓存命中",
    sitePrice: "1:1 人民币按量直算（无汇差套娃，实时单价见公开价表与同源快照）",
    isolationNote: "全站主推产品；单价公开透明可逐笔核对账单，不以模糊站内系数替代实际单价",
    modelSlug: "deepseek-v4.1-flash",
  },
  {
    line: "GPT Pro 0.15x",
    groupLabel: "gpt pro 0.15倍率（GPT 满血 · 文本按量）",
    upstreamBasis: "覆盖 9 款已核价 GPT 文本主力型号，按同型号同上下文档基础价 × 0.15",
    sitePrice: "显式分组一口价 0.15 倍（1:1 人民币），输入 / 输出 / 缓存分档独立计费",
    isolationNote: "纯文本按量独立分组，已与图片模型物理分离，绝不混入高价媒体调用",
    modelSlug: "gpt-6-astra",
  },
  {
    line: "Claude 成本价通道",
    groupLabel: "独立成本渠道 / Claude Max 满血版",
    upstreamBasis: "「进货价多少就卖多少钱」：如独立 117 号渠道 claude-fable-5-2 按 0.8 倍率 1:1 人民币实付采购",
    sitePrice: "成本价直出（如 Fable 5.2 输入 ¥6.4 / 输出 ¥32 每百万 tok），0 加价、不叠加客户分组系数",
    isolationNote: "独立渠道避免旧折扣/倍率互相叠加；Sonnet 5.5 / Opus 5.5 公开价同源可查",
    modelSlug: "claude-sonnet-5-5",
  },
  {
    line: "图片 / 视频媒体组",
    groupLabel: "图片（3 款）· 图片通用（7 款）· 视频（35 款）",
    upstreamBasis: "按张数或分辨率 × 秒数核定上游人民币成本，区分端点能力独立路由",
    sitePrice: "「图片」组 ¥0.024 / 张；「图片通用」与「视频」复用公开透明直算价",
    isolationNote: "采用「预扣减退款」净额结算，失败任务同单退款净扣 ¥0；不与 GPT 文本组混算",
  },
];

const ACTION_STEPS = [
  {
    step: "STEP 01",
    title: "复用 Agentied 底座开号 / 领 Key",
    desc: "直达底层 1:1 人民币透明底座，支持小额试跑（无强制 ¥50 起充锁死），注册后即可创建按量或指定分组 API Key。",
    ctaLabel: "前往 Agentied 开号领 Key ↗",
    href: ONEKEY_AGENTIED_URL,
    external: true,
    tone: "blue" as const,
  },
  {
    step: "STEP 02",
    title: "10 秒配好 Claude Code / Cherry / Cursor",
    desc: "带着你的 Key 进入永久免费的 10 秒配置中心，自动预填 Agentied 地址、主流模型与协议防坑提示，一键复制即跑通。",
    ctaLabel: "打开 10 秒配置中心 →",
    href: "/setup?mode=onekey",
    external: false,
    tone: "slate" as const,
  },
  {
    step: "STEP 03",
    title: "企业采购：统一账单与增值税专票",
    desc: "1–20 人研发团队、外包公司或工作室需要按成员分 Key、月底统一对账单及增值税专票，直接测算并预约对接。",
    ctaLabel: "进入企业采购 →",
    href: "/business",
    external: false,
    tone: "emerald" as const,
  },
];

const ROADMAP_TODAY = [
  {
    title: "Agentied 1:1 单账号全模型统一 Key",
    detail: "现已上线：全站 1:1 人民币直算，一把账号覆盖 DeepSeek、GPT Pro 0.15x、Claude 成本价通道及图片/视频媒体组。",
  },
  {
    title: "Odys（api.odys.work）高稳备线",
    detail: "现已上线：可与 Agentied 互为主备，在支持多 Provider 的客户端内一键切线抗波动。",
  },
  {
    title: "10 秒配置中心 + L1 免费实测沙盒",
    detail: "现已上线：对未注册用户永久 100% 免费开放，支持实时对比 TTFT、吞吐与一键复制 6 大客户端配置。",
  },
  {
    title: "1–20 人合规主体增值税专票 / 普票",
    detail: "现已上线：通过合作正规企业主体书面签约与对公开票，月底交付明细对账单。",
  },
] as const;

const ROADMAP_PHASE2 = [
  {
    title: "RelayPrice 站内单点登录钱包绑定",
    detail: "规划中（尚未上线）：未来支持在 RelayPrice 站内直接免跳转同步余额与子 Key，当前请先直接复用 Agentied 底座。",
  },
  {
    title: "Smart Failover 毫秒级自动切换",
    detail: "规划中（尚未上线）：服务端自动在主线抖动时毫秒级无缝切至 Odys 备线，当前通过客户端配置备线实现容灾。",
  },
  {
    title: "预算 80% / 100% 自动熔断保护",
    detail: "规划中（尚未上线）：防止 Agent 死循环一夜烧光余额的分级阈值告警与自动熔断开关。",
  },
  {
    title: "Bill X-Ray 账单体检",
    detail: "规划中（尚未上线）：自动比对每笔真实扣费与站内公开价表，第一时间标记隐藏倍率或计费漂移。",
  },
] as const;

export function SelfApiPage() {
  const agentiedQ = useQuery({
    queryKey: ["site-detail", "agentied.top"],
    queryFn: () => fetchSiteDetail("agentied.top"),
    staleTime: 120_000,
    retry: 1,
  });

  const odysQ = useQuery({
    queryKey: ["site-detail", "api.odys.work"],
    queryFn: () => fetchSiteDetail("api.odys.work"),
    staleTime: 120_000,
    retry: 1,
  });

  const agentiedSt = agentiedQ.data?.station;
  const odysSt = odysQ.data?.station;

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero Section: Fused Architecture Explanation */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Sparkles className="h-3.5 w-3.5" />
                RelayPrice 自营 API · 一把 Key 跑全模型 · 底层复用 Agentied 透明底座
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                1:1 人民币直算 · 零隐藏倍率 · 零强制 ¥50 起充
              </span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              RelayPrice 自营 API：一把 Key 跑全模型，不用去 5 家陌生站逐一注册、各充 ¥10
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice 自营 API 并非另起炉灶的黑盒加价代理，而是
              <strong className="font-semibold text-slate-900 dark:text-white">
                底层无缝复用自营 Agentied（<code className="font-mono text-[13px]">agentied.top</code>）1:1 人民币透明底座 + Odys（<code className="font-mono text-[13px]">api.odys.work</code>）高稳备线
              </strong>
              。把“比价 → 实测 → 拿 Key → 10 秒配进客户端”压缩为同一套透明链路，同时保留全站 100% 免费去第三方自购的自由。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={ONEKEY_AGENTIED_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              复用 Agentied 底座领 Key <ArrowUpRight className="h-4 w-4" />
            </a>
            <Link
              href="/setup?mode=onekey"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Terminal className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              10 秒配置客户端
            </Link>
            <Link
              href="/playground"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Zap className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              先免费实测对比
            </Link>
          </div>
        </div>

        {/* Live Neutral-Probe Architecture Cards (Agentied Primary + Odys Backup) */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 md:grid-cols-2 dark:border-slate-800">
          <div className="rounded-xl border border-blue-200/80 bg-blue-50/40 p-4 dark:border-blue-900/60 dark:bg-blue-950/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-blue-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                  主力透明底座
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  Agentied API
                </span>
                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  平台自营
                </span>
              </div>
              <code className="font-mono text-xs text-slate-500 dark:text-slate-400">
                agentied.top
              </code>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              1:1 人民币直算全模型主站：DeepSeek 按量主推、GPT Pro 0.15x 文本组、Claude 成本价通道、图片与视频媒体组分离计费。
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-blue-200/60 pt-2.5 text-[11.5px] tnum dark:border-blue-900/50">
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <Activity className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                {agentiedSt ? (
                  <>
                    同源探活：30天在线{" "}
                    <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                      {agentiedSt.uptime30d != null ? `${agentiedSt.uptime30d.toFixed(1)}%` : "同步中"}
                    </strong>
                    {agentiedSt.medianMs != null && (
                      <> · 中位响应 {fmtSecZh(agentiedSt.medianMs)}</>
                    )}
                  </>
                ) : (
                  "同源探活数据与全站第三方完全一致"
                )}
              </span>
              <Link
                href="/site/agentied.top"
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                公开探活档案 →
              </Link>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/85 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                  高稳备线通道
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  Odys API
                </span>
                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  平台自营
                </span>
              </div>
              <code className="font-mono text-xs text-slate-500 dark:text-slate-400">
                api.odys.work
              </code>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              低延迟高稳备线，覆盖 DeepSeek / GPT 等主力模型并已默认启用 Responses 工具调用防吞策略，适合作为主备容灾切换线。
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/75 pt-2.5 text-[11.5px] tnum dark:border-slate-800">
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <Activity className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                {odysSt ? (
                  <>
                    同源探活：30天在线{" "}
                    <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                      {odysSt.uptime30d != null ? `${odysSt.uptime30d.toFixed(1)}%` : "同步中"}
                    </strong>
                    {odysSt.medianMs != null && (
                      <> · 中位响应 {fmtSecZh(odysSt.medianMs)}</>
                    )}
                  </>
                ) : (
                  "同源探活数据与全站第三方完全一致"
                )}
              </span>
              <div className="flex items-center gap-3">
                <Link
                  href="/site/api.odys.work"
                  className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  公开探活档案 →
                </Link>
                <a
                  href={ONEKEY_ODYS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-slate-500 hover:text-blue-600 dark:text-slate-400"
                >
                  访问 Odys ↗
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* What Unified Fulfillment Actually Gives You (4 Honest Value Cards) */}
      <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {UNIFIED_BENEFITS.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.title}
              className="rounded-2xl border border-slate-200/85 bg-white p-4.5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-300">
                <Icon className="h-4 w-4" />
              </span>
              <h2 className="mt-3 text-sm font-bold text-slate-900 dark:text-white">
                {item.title}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {item.desc}
              </p>
            </div>
          );
        })}
      </section>

      {/* Transparent Pricing Comparison Table: Upstream Naked Price -> Transparent Site Price */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
              <Layers className="h-4 w-4" />
              Costco 式透明定价哲学 · 「上游裸价 → 站内一口价」
            </div>
            <h2 className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              一、当前已核实 Agentied 1:1 透明通道价格表（零隐藏倍率 · 无强制 ¥50 起充）
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              全站按 1:1 人民币口径运行（1 元 = 500,000 额度），价格表里的数字直接是人民币；保留输入、输出、缓存与上下文档位区分，所有单价均可与实时公开价页及逐笔账单交叉复核。
            </p>
          </div>
          <Link
            href="/site/agentied.top"
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            查看 Agentied 全量实时报价 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-3 font-semibold whitespace-nowrap">主力模型 / 业务线</th>
                <th className="px-3.5 py-3 font-semibold whitespace-nowrap">显式计费分组</th>
                <th className="px-3.5 py-3 font-semibold">上游采购 / 定价基准</th>
                <th className="px-3.5 py-3 font-semibold">站内一口价（1:1 人民币）</th>
                <th className="px-3.5 py-3 font-semibold">分组隔离与防坑说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {PRICING_TRANSPARENCY_ROWS.map((row) => (
                <tr key={row.line} className="align-top hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                  <td className="px-3.5 py-3 font-bold text-slate-900 dark:text-white">
                    <div>{row.line}</div>
                    {row.modelSlug && (
                      <Link
                        href={`/playground?model=${encodeURIComponent(row.modelSlug)}`}
                        className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        去实测对比 →
                      </Link>
                    )}
                  </td>
                  <td className="px-3.5 py-3">
                    <code className="inline-block rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                      {row.groupLabel}
                    </code>
                  </td>
                  <td className="px-3.5 py-3 leading-relaxed">{row.upstreamBasis}</td>
                  <td className="px-3.5 py-3 font-semibold leading-relaxed text-emerald-700 dark:text-emerald-300">
                    {row.sitePrice}
                  </td>
                  <td className="px-3.5 py-3 leading-relaxed text-slate-600 dark:text-slate-400">
                    {row.isolationNote}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Zero-Trap Guarantees Strip */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/55 px-3.5 py-2.5 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>零隐藏倍率：</strong>拒绝“1 美元标低价、充值按 7.3 算”或分组系数偷偷叠乘。
            </span>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/55 px-3.5 py-2.5 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>无强制 ¥50 起充锁死：</strong>支持小额充值验证实扣与延迟，跑顺了再加大额度。
            </span>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/55 px-3.5 py-2.5 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>透明价值边界：</strong>不靠信息差割韭菜，靠免折腾、主备稳态与团队合规开票赚合理服务价值。
            </span>
          </div>
        </div>
      </section>

      {/* Instant Action Flow (3 Steps) */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              二、3 步立即落地（从开号领 Key 到客户端跑通或团队开票）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              每一步都是现成可用链路，无排队等待、无人工繁琐审核。
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {ACTION_STEPS.map((st) => (
            <div
              key={st.step}
              className="flex flex-col justify-between rounded-xl border border-slate-200/85 bg-slate-50/60 p-4.5 dark:border-slate-800 dark:bg-slate-950/45"
            >
              <div>
                <span className="font-mono text-[11px] font-bold text-blue-600 dark:text-blue-400">
                  {st.step}
                </span>
                <h3 className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {st.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {st.desc}
                </p>
              </div>
              <div className="mt-4 pt-2">
                {st.external ? (
                  <a
                    href={st.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
                  >
                    {st.ctaLabel}
                  </a>
                ) : (
                  <Link
                    href={st.href}
                    className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-colors ${
                      st.tone === "emerald"
                        ? "bg-emerald-600 text-white shadow-xs hover:bg-emerald-700"
                        : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    }`}
                  >
                    {st.ctaLabel}
                  </Link>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Honest Roadmap Strip: TODAY vs Phase 2 Upcoming */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              三、诚实能力边界：今天就能用 vs Phase 2 演进规划（绝不把规划吹成现货）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              严格区分已交付能力与下一阶段研发项，不虚构尚未上线的自动化功能。
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* TODAY */}
          <div className="rounded-xl border border-emerald-200/85 bg-emerald-50/45 p-5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                <CheckCircle2 className="h-3.5 w-3.5" /> TODAY · 现已上线可用
              </span>
            </div>
            <ul className="mt-3.5 space-y-3">
              {ROADMAP_TODAY.map((item) => (
                <li key={item.title} className="text-xs leading-relaxed">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>{item.title}</span>
                  </div>
                  <p className="mt-0.5 pl-5 text-slate-600 dark:text-slate-300">{item.detail}</p>
                </li>
              ))}
            </ul>
          </div>

          {/* Phase 2 Upcoming */}
          <div className="rounded-xl border border-slate-200/90 bg-slate-50/75 p-5 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-700 px-2.5 py-0.5 text-[11px] font-bold text-white dark:bg-slate-700">
                <Clock className="h-3.5 w-3.5" /> Phase 2 · 演进规划中（尚未上线）
              </span>
            </div>
            <ul className="mt-3.5 space-y-3">
              {ROADMAP_PHASE2.map((item) => (
                <li key={item.title} className="text-xs leading-relaxed">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                    <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>{item.title}</span>
                  </div>
                  <p className="mt-0.5 pl-5 text-slate-500 dark:text-slate-400">{item.detail}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Strict Fairness Pledge Box */}
      <section className="rounded-2xl border border-indigo-200/85 bg-gradient-to-br from-indigo-50/50 via-white to-slate-50/70 p-6 shadow-xs dark:border-indigo-900/60 dark:from-indigo-950/25 dark:via-slate-900 dark:to-slate-950/60">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100/80 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">
              <Scale className="h-3.5 w-3.5" />
              全站永久中立与公平承诺
            </div>
            <h2 className="mt-2 text-base font-bold text-slate-900 dark:text-white">
              自营供给在全站榜单与第三方同尺排名、0% 身份加权；拿完免费实测数据去任何第三方自购零阻拦。
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice 自营 API 永远只是“不想逐站折腾时”的一个透明选项。全站自然排序公式严禁读取自营身份字段，所有 L1 实测沙盒、10 秒配置中心与全市场 200+ 站点实时报价均对未注册开发者永久免费开放。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/governance"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <ShieldCheck className="h-4 w-4" />
              阅读平台治理宪章
            </Link>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              返回全市场 200+ 站点比价 <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/business"
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <Building2 className="h-3.5 w-3.5" />
              企业采购
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
