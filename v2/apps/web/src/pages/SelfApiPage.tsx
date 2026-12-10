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
import { fmtMoney, fmtSecZh } from "@relay/shared";
import { fetchSiteDetail } from "../lib/api";

const AGENTIED_DOMAIN = "agentied.top";
const ODYS_DOMAIN = "api.odys.work";
const ONEKEY_AGENTIED_URL = `https://${AGENTIED_DOMAIN}/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop`;
const ONEKEY_ODYS_URL = `https://${ODYS_DOMAIN}/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop`;

const UNIFIED_BENEFITS = [
  {
    icon: KeyRound,
    title: "免逐站注册折腾",
    desc: "不必为了测几个模型去多家陌生站过校验、注册登录、各压一笔沉没余额；一个账号即可调通主流模型。",
  },
  {
    icon: Server,
    title: "主备双端点",
    desc: "主力透明端点 agentied.top + 备线端点 api.odys.work。当前容灾靠客户端配置双线切换，服务端自动切换仍在规划中。",
  },
  {
    icon: FileText,
    title: "1:1 人民币账单",
    desc: "全站按人民币 1:1 口径运行，价表标价即人民币实付；价表与扣费同源配置，可逐笔核对。",
  },
  {
    icon: Receipt,
    title: "团队子 Key 与对公开票",
    desc: "团队可按项目 / 成员拆分子 Key；月度采购量较大时可走对公签约，开票主体与含税报价以正式书面协议为准。",
  },
] as const;

const PLEDGES = [
  "计费与公开价表同源配置，可逐笔核对；有疑问可提交工单。",
  "媒体（图片 / 视频）失败任务预扣自动退款，净扣 ¥0。",
  "调价记录在「调价监控」中公开可查。",
  "与第三方共享同一套排序标尺，不设身份特权，也不隐藏基准。",
] as const;

const ACTION_STEPS = [
  {
    step: "STEP 01",
    title: "开号 / 领 Key",
    desc: "进入主力透明端点开号，支持小额试跑，注册后即可创建按量或指定分组 API Key。",
    ctaLabel: "前往 agentied.top 开号领 Key ↗",
    href: ONEKEY_AGENTIED_URL,
    external: true,
    tone: "blue" as const,
  },
  {
    step: "STEP 02",
    title: "10 秒配好 Claude Code / Cherry / Cursor",
    desc: "带着你的 Key 进入永久免费的 10 秒配置中心，预填端点地址、主流模型与协议防坑提示，一键复制。",
    ctaLabel: "打开 10 秒配置中心 →",
    href: "/setup?mode=onekey",
    external: false,
    tone: "slate" as const,
  },
  {
    step: "STEP 03",
    title: "企业采购：对公签约与开票",
    desc: "按月采购量分三档洽谈；规范对公签约，收款与开票三流一致，具体以正式书面协议为准。",
    ctaLabel: "进入企业采购 →",
    href: "/business",
    external: false,
    tone: "emerald" as const,
  },
];

const ROADMAP_TODAY = [
  {
    title: "统一账号与多模型分组",
    detail: "现已上线：一个账号覆盖 DeepSeek、GPT、Claude 及图片 / 视频媒体分组，各分组价格见上方实时价表。",
  },
  {
    title: "备线端点 api.odys.work",
    detail: "现已上线：可与主端点互为主备，在支持多 Provider 的客户端内手动切线。",
  },
  {
    title: "10 秒配置中心 + 免费实测沙盒",
    detail: "现已上线：对未注册用户免费开放，支持对比首字耗时、吞吐并一键复制客户端配置。",
  },
  {
    title: "对公签约与开票洽谈",
    detail: "现已开放洽谈：开票主体与含税报价表以正式书面协议为准。",
  },
] as const;

const ROADMAP_PHASE2 = [
  {
    title: "RelayPrice 站内单点登录钱包绑定",
    detail: "规划中（尚未上线）：未来支持在 RelayPrice 站内免跳转同步余额与子 Key，当前请直接使用主端点账号。",
  },
  {
    title: "Smart Failover 服务端自动切换",
    detail: "规划中（尚未上线）：服务端在主线抖动时自动切至备线，当前通过客户端配置备线实现容灾。",
  },
  {
    title: "预算 80% / 100% 自动熔断保护",
    detail: "规划中（尚未上线）：防止 Agent 死循环一夜烧光余额的分级阈值告警与自动熔断开关。",
  },
  {
    title: "Bill X-Ray 账单体检",
    detail: "规划中（尚未上线）：自动比对每笔真实扣费与站内公开价表，标记计费漂移。",
  },
] as const;

type SiteDetailQuery = ReturnType<typeof useSiteDetailQuery>;

function useSiteDetailQuery(domain: string) {
  return useQuery({
    queryKey: ["site-detail", domain],
    queryFn: () => fetchSiteDetail(domain),
    staleTime: 120_000,
    retry: 1,
  });
}

function LiveQuoteTable({ domain, label, query }: { domain: string; label: string; query: SiteDetailQuery }) {
  const quotes = query.data?.flagshipQuotes ?? [];
  const archiveLink = (
    <Link href={`/site/${domain}`} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
      查看公开报价档案 →
    </Link>
  );

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950">
        <span className="font-bold text-slate-900 dark:text-white">
          {label} <code className="ml-1 font-mono font-medium text-slate-500">{domain}</code>
        </span>
        {archiveLink}
      </div>
      {query.isLoading ? (
        <p className="px-3.5 py-4 text-xs text-slate-400">实时报价加载中…</p>
      ) : query.isError || quotes.length === 0 ? (
        <p className="px-3.5 py-4 text-xs text-slate-500 dark:text-slate-400">
          {query.isError ? "实时报价暂时无法读取（未登录或服务暂不可用）。" : "暂无旗舰模型报价数据。"}
          {archiveLink}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs tnum">
            <thead className="text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">模型</th>
                <th className="px-3.5 py-2.5 font-semibold">计费分组</th>
                <th className="px-3.5 py-2.5 text-right font-semibold">输入 ¥/M</th>
                <th className="px-3.5 py-2.5 text-right font-semibold">输出 ¥/M</th>
                <th className="px-3.5 py-2.5 text-right font-semibold">缓存命中 ¥/M</th>
                <th className="px-3.5 py-2.5 text-right font-semibold">实测</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {quotes.map((q) => (
                <tr key={`${q.modelSlug}-${q.groupName}`} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                  <td className="px-3.5 py-2.5 font-semibold text-slate-900 dark:text-white">{q.displayName}</td>
                  <td className="px-3.5 py-2.5">
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">
                      {q.groupName}
                    </code>
                  </td>
                  <td className="px-3.5 py-2.5 text-right">{fmtMoney(q.inputCny)}</td>
                  <td className="px-3.5 py-2.5 text-right">{fmtMoney(q.outputCny)}</td>
                  <td className="px-3.5 py-2.5 text-right">{q.cacheCny != null ? fmtMoney(q.cacheCny) : "未公开"}</td>
                  <td className="px-3.5 py-2.5 text-right">
                    <Link
                      href={`/playground?model=${encodeURIComponent(q.modelSlug)}`}
                      className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      去实测 →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ReachabilityLine({ query }: { query: SiteDetailQuery }) {
  const st = query.data?.station;
  return (
    <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
      <Activity className="h-3.5 w-3.5 text-slate-400" />
      {st ? (
        <>
          网站抓价可达率（非模型实测）{" "}
          <strong className="font-mono text-slate-800 dark:text-slate-100">
            {st.uptime30d != null ? `${st.uptime30d.toFixed(1)}%` : "统计中"}
          </strong>
          {st.medianMs != null && <> · 抓价响应 {fmtSecZh(st.medianMs)}</>}
        </>
      ) : query.isLoading ? (
        "网站抓价可达率读取中…"
      ) : (
        "网站抓价可达率暂不可读"
      )}
    </span>
  );
}

export function SelfApiPage() {
  const agentiedQ = useSiteDetailQuery(AGENTIED_DOMAIN);
  const odysQ = useSiteDetailQuery(ODYS_DOMAIN);

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Sparkles className="h-3.5 w-3.5" />
                RelayPrice 自营 API · 一个账号跑多模型
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                1:1 人民币直算 · 价表公开可查
              </span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              RelayPrice 自营 API：不想逐站折腾时，一个透明选项
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice 自营 API 由两个公开端点供货：
              <strong className="font-semibold text-slate-900 dark:text-white">
                主力透明端点 <code className="font-mono text-[13px]">{AGENTIED_DOMAIN}</code>
              </strong>
              与
              <strong className="font-semibold text-slate-900 dark:text-white">
                备线端点 <code className="font-mono text-[13px]">{ODYS_DOMAIN}</code>
              </strong>
              。两者都和第三方站一样在本站有公开报价档案，价格、分组与调价记录均可核对；你也可以拿免费实测数据去任何第三方站自购。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={ONEKEY_AGENTIED_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              前往主力端点领 Key <ArrowUpRight className="h-4 w-4" />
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

        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 md:grid-cols-2 dark:border-slate-800">
          <div className="rounded-xl border border-blue-200/80 bg-blue-50/40 p-4 dark:border-blue-900/60 dark:bg-blue-950/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-blue-600 px-2 py-0.5 text-[10.5px] font-bold text-white">主力透明端点</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">RelayPrice 自营 API</span>
              </div>
              <code className="font-mono text-xs text-slate-500 dark:text-slate-400">{AGENTIED_DOMAIN}</code>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-blue-200/60 pt-2.5 text-[11.5px] tnum dark:border-blue-900/50">
              <ReachabilityLine query={agentiedQ} />
              <Link
                href={`/site/${AGENTIED_DOMAIN}`}
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                公开报价档案 →
              </Link>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/85 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white">备线端点</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">RelayPrice 自营 API</span>
              </div>
              <code className="font-mono text-xs text-slate-500 dark:text-slate-400">{ODYS_DOMAIN}</code>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/75 pt-2.5 text-[11.5px] tnum dark:border-slate-800">
              <ReachabilityLine query={odysQ} />
              <div className="flex items-center gap-3">
                <Link
                  href={`/site/${ODYS_DOMAIN}`}
                  className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  公开报价档案 →
                </Link>
                <a
                  href={ONEKEY_ODYS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-slate-500 hover:text-blue-600 dark:text-slate-400"
                >
                  访问备线 ↗
                </a>
              </div>
            </div>
          </div>
        </div>

        <p className="mt-3 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
          说明：上面的可达率来自网站抓价，不代表模型实测。模型级定时探活上线后将使用与第三方一致的公开脚本；第三方站长可经{" "}
          <Link href="/merchant" className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
            /merchant
          </Link>{" "}
          申请提交探活 Key，接入同频探活。
        </p>
      </section>

      {/* Benefits */}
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
              <h2 className="mt-3 text-sm font-bold text-slate-900 dark:text-white">{item.title}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{item.desc}</p>
            </div>
          );
        })}
      </section>

      {/* Live price table */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
          <Layers className="h-4 w-4" />
          实时价表 · 与公开报价同源
        </div>
        <h2 className="mt-1 text-base font-bold text-slate-900 dark:text-white">一、两个端点的旗舰模型实时报价</h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          下表直接读取本站公开报价档案，页面不写死任何价格；保留输入、输出、缓存命中的区分。缓存价未公开的模型显示「未公开」，不做估算。
        </p>
        <div className="mt-4 space-y-4">
          <LiveQuoteTable domain={AGENTIED_DOMAIN} label="主力透明端点" query={agentiedQ} />
          <LiveQuoteTable domain={ODYS_DOMAIN} label="备线端点" query={odysQ} />
        </div>
        <p className="mt-3 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
          图片 / 视频等媒体分组与文本分组独立计费；媒体任务失败时预扣自动退款，净扣 ¥0。完整分组与全部模型见各端点的公开报价档案。
        </p>
      </section>

      {/* Pledges */}
      <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-6 shadow-xs dark:border-emerald-900/60 dark:bg-emerald-950/20">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">二、兜底条款（只写今天就能兑现的）</h2>
        <ul className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {PLEDGES.map((text) => (
            <li
              key={text}
              className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-white/80 px-3.5 py-2.5 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Action steps */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">三、3 步落地</h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">从开号领 Key，到客户端跑通，再到团队对公采购。</p>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {ACTION_STEPS.map((st) => (
            <div
              key={st.step}
              className="flex flex-col justify-between rounded-xl border border-slate-200/85 bg-slate-50/60 p-4.5 dark:border-slate-800 dark:bg-slate-950/45"
            >
              <div>
                <span className="font-mono text-[11px] font-bold text-blue-600 dark:text-blue-400">{st.step}</span>
                <h3 className="mt-1 text-sm font-bold text-slate-900 dark:text-white">{st.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{st.desc}</p>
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

      {/* Roadmap */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">四、能力边界：今天能用 vs 规划中</h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">严格区分已交付能力与规划项，不把规划写成现货。</p>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-emerald-200/85 bg-emerald-50/45 p-5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
              <CheckCircle2 className="h-3.5 w-3.5" /> TODAY · 现已可用
            </span>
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

          <div className="rounded-xl border border-slate-200/90 bg-slate-50/75 p-5 dark:border-slate-800 dark:bg-slate-950/50">
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-700 px-2.5 py-0.5 text-[11px] font-bold text-white">
              <Clock className="h-3.5 w-3.5" /> 规划中（尚未上线）
            </span>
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

      {/* Fairness pledge */}
      <section className="rounded-2xl border border-indigo-200/85 bg-gradient-to-br from-indigo-50/50 via-white to-slate-50/70 p-6 shadow-xs dark:border-indigo-900/60 dark:from-indigo-950/25 dark:via-slate-900 dark:to-slate-950/60">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100/80 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">
              <Scale className="h-3.5 w-3.5" />
              中立与公平承诺
            </div>
            <h2 className="mt-2 text-base font-bold text-slate-900 dark:text-white">
              自营端点与第三方使用同一套排序标尺，不设身份特权；免费实测数据可带去任何第三方自购。
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice 自营 API 只是「不想逐站折腾时」的一个透明选项。实测沙盒、10 秒配置中心与全市场报价对未注册用户免费开放。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/governance"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <ShieldCheck className="h-4 w-4" />
              阅读治理与透明度
            </Link>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              返回全市场比价 <ArrowRight className="h-3.5 w-3.5" />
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
