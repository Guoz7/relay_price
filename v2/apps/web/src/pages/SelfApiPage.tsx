import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Activity, ArrowRight, ArrowUpRight, CheckCircle2, FileText, Info, Layers, Terminal } from "lucide-react";
import { fmtMoney, fmtSecZh } from "@relay/shared";
import { fetchSiteDetail } from "../lib/api";

const AGENTIED_DOMAIN = "agentied.top";
const AGENTIED_SIGNUP_URL = `https://${AGENTIED_DOMAIN}/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop`;

/** 现状边界：只写今天就能核对的三条，不写规划项。 */
const BOUNDARIES = [
  {
    title: "同源可核对",
    detail: "下方价表直接读取本站公开报价档案，与扣费配置同源，页面不写死任何价格。",
  },
  {
    title: "调价公开可查",
    detail: "每次调价都会进入公开报价档案与调价监控，可回溯历史价格。",
  },
  {
    title: "与第三方同标尺零特权",
    detail: "与所有收录站共用同一套抓价、探活与排序规则；身份只做标识，自然排序零加权。",
  },
] as const;

function useSiteDetailQuery(domain: string) {
  return useQuery({
    queryKey: ["site-detail", domain],
    queryFn: () => fetchSiteDetail(domain),
    staleTime: 120_000,
    retry: 1,
  });
}

type SiteDetailQuery = ReturnType<typeof useSiteDetailQuery>;

function LiveQuoteTable({ query }: { query: SiteDetailQuery }) {
  const quotes = query.data?.flagshipQuotes ?? [];
  const archiveLink = (
    <Link href={`/site/${AGENTIED_DOMAIN}`} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
      查看公开报价档案 →
    </Link>
  );

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950">
        <span className="font-bold text-slate-900 dark:text-white">
          官方试运行通道 <code className="ml-1 font-mono font-medium text-slate-500">{AGENTIED_DOMAIN}</code>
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

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-12">
      {/* Hero */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <span className="inline-flex items-center rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
          官方试运行通道 · 仅保留已跑通线路
        </span>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          官方试运行通道：{AGENTIED_DOMAIN}
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          当前只保留实际跑通的一条线路：<code className="font-mono text-[13px]">{AGENTIED_DOMAIN}</code>
          ，DeepSeek 为主，人民币 1:1 透明按量计费。它和所有第三方站一样在本站有公开报价档案。
        </p>

        <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/60 px-3.5 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/25 dark:text-amber-100">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            坦诚说明：完整的高质量、高性价比、多档位自营体系尚未达到我们自己的验收标准，因此暂不对外包装为成熟的自营平台。没跑通的线路一律不上架；需要更多选择，请直接使用全市场比价。
          </span>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-[11.5px] tnum dark:border-slate-800">
          <ReachabilityLine query={agentiedQ} />
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={AGENTIED_SIGNUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              开号领 Key <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <Link
              href="/setup?mode=onekey"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Terminal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              10 秒配置
            </Link>
            <Link
              href={`/site/${AGENTIED_DOMAIN}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <FileText className="h-3.5 w-3.5 text-slate-500" />
              公开报价档案
            </Link>
          </div>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          可达率来自网站抓价，不代表模型实测；模型调用效果请以免费实测沙盒结果为准。
        </p>
      </section>

      {/* Live price table */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
          <Layers className="h-4 w-4" />
          实时公开价表 · 与公开报价档案同源
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          保留输入、输出、缓存命中的区分；缓存价未公开的模型显示「未公开」，不做估算。
        </p>
        <div className="mt-4">
          <LiveQuoteTable query={agentiedQ} />
        </div>
      </section>

      {/* Boundaries */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">现状边界</h2>
        <ul className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {BOUNDARIES.map((b) => (
            <li
              key={b.title}
              className="rounded-xl border border-slate-200/85 bg-slate-50/60 px-3.5 py-3 text-xs dark:border-slate-800 dark:bg-slate-950/45"
            >
              <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                {b.title}
              </div>
              <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">{b.detail}</p>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
          <Link href="/" className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline dark:text-blue-400">
            返回全市场比价 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link href="/governance" className="font-semibold text-slate-600 hover:underline dark:text-slate-300">
            治理与透明度
          </Link>
        </div>
      </section>
    </div>
  );
}
