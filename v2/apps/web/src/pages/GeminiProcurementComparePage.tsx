import { GeminiSourcing } from './GeminiSourcing';
import { useState } from "react";
import { GeminiPilot } from './GeminiPilot';
import evidence from './gemini-evidence.json';
import { ArrowUpRight } from "lucide-react";

type Quote = {
  supplier: string;
  domain: string;
  group: string;
  input: number;
  output: number;
  state: "logged-in" | "trap";
  note: string;
};

type Model = {
  id: string;
  title: string;
  officialInput: number;
  officialOutput: number;
  quotes: Quote[];
};

const MODELS: Model[] = [
  {
    id: "gemini-4-carbon",
    title: "Gemini 4 Carbon",
    officialInput: 13.34,
    officialOutput: 66.7,
    quotes: [
      { supplier: "Xcode", domain: "api.xcode.best", group: "Gemini-Ultra", input: 3.2, output: 16, state: "logged-in", note: "登录后报价已核" },
      { supplier: "快跑", domain: "kuaipao.pro", group: "gemini", input: 3.2, output: 16, state: "logged-in", note: "公开榜主行显示 *.ai 域名，需区分来源" },
      { supplier: "BotCF", domain: "botcf.com", group: "😭gemini-ultra", input: 41.25, output: 165, state: "trap", note: "登录报价的模型倍率为 37.5，疑似默认值，暂不纳入采购候选。公开榜低价不能作为采购价" },
      { supplier: "聚光 AI", domain: "ai.juguang.chat", group: "default", input: 48, output: 192, state: "trap", note: "登录报价的模型倍率为 37.5，疑似默认值，暂不纳入采购候选" },
      { supplier: "Meinianda", domain: "meinianda.top", group: "Gemini-企业", input: 90, output: 360, state: "trap", note: "登录报价的模型倍率为 37.5，疑似默认值，暂不纳入采购候选" },
    ],
  },
  {
    id: "gemini-4-argon",
    title: "Gemini 4 Argon",
    officialInput: 13.34,
    officialOutput: 66.7,
    quotes: [
      { supplier: "BotCF", domain: "botcf.com", group: "😭gemini-ultra", input: 1.1, output: 5.5, state: "logged-in", note: "登录后报价已核" },
      { supplier: "Xcode", domain: "api.xcode.best", group: "Gemini-Ultra", input: 1.6, output: 8, state: "logged-in", note: "Gemini-VT 档 ¥6.2 / ¥31" },
      { supplier: "快跑", domain: "kuaipao.pro", group: "gemini", input: 1.6, output: 8, state: "logged-in", note: "公开榜主行显示 *.ai 域名，需区分来源" },
      { supplier: "聚光 AI", domain: "ai.juguang.chat", group: "default", input: 2.56, output: 12.8, state: "logged-in", note: "登录后报价已核" },
      { supplier: "Meinianda", domain: "meinianda.top", group: "Gemini-企业", input: 90, output: 360, state: "trap", note: "登录报价的模型倍率为 37.5，疑似默认值，暂不纳入采购候选" },
    ],
  },
  {
    id: "gemini-3.8-flash",
    title: "Gemini 3.8 Flash",
    officialInput: 5,
    officialOutput: 25.01,
    quotes: [
      { supplier: "BotCF", domain: "botcf.com", group: "😭gemini-ultra", input: 0.4125, output: 2.0625, state: "logged-in", note: "登录后报价已核" },
      { supplier: "Xcode", domain: "api.xcode.best", group: "Gemini-Ultra", input: 0.6, output: 3, state: "logged-in", note: "Gemini-VT 档 ¥2.325 / ¥11.625" },
      { supplier: "Meinianda", domain: "meinianda.top", group: "Gemini-企业", input: 0.9, output: 4.5, state: "logged-in", note: "登录后报价已核" },
      { supplier: "聚光 AI", domain: "ai.juguang.chat", group: "default", input: 0.96, output: 4.8, state: "logged-in", note: "登录后报价已核" },
      { supplier: "快跑", domain: "kuaipao.pro", group: "gemini", input: 1.2, output: 6, state: "logged-in", note: "公开榜主行显示 *.ai 域名，需区分来源" },
    ],
  },
];

export function GeminiProcurementComparePage() {
  const [selected, select] = useState({model: MODELS[0]!, quote: MODELS[0]!.quotes[0]!});
  const {model, quote} = selected;
  const [view, setView] = useState('采购工作台');
  const [target, setTarget] = useState(MODELS[0]!.id);
  const tests = evidence.tests.filter(t => t.model === target);
  return <div className="space-y-4">
    <h1 className="text-2xl font-bold">Gemini 采购 · 供货能力与价格</h1>
    <div className="flex flex-wrap gap-2">{['采购工作台','原三站试充','模型实测','14 站监测','5 站登录价'].map(v => <button key={v} aria-pressed={view===v} className="rounded-lg border px-4 py-2 text-sm aria-pressed:bg-blue-600 aria-pressed:text-white" onClick={()=>setView(v)}>{v}</button>)}</div>
    {view==='采购工作台' && <GeminiSourcing/>}
    {view==='原三站试充' && <GeminiPilot/>}
    {view==='模型实测' && <>
      <p className="text-sm">原 14 家未找到可核对的目标型号成功生成样本。下列为另有型号记录的站点，未测批量并发上限。</p>
      <div className="flex flex-wrap gap-2">{MODELS.map(m=><button key={m.id} onClick={()=>setTarget(m.id)} aria-pressed={target===m.id} className="rounded border px-3 py-1 text-sm aria-pressed:border-blue-500 aria-pressed:font-bold">{m.title}</button>)}</div>
      {tests.length>0 ? <>
        <p className="text-xs leading-5">HvoyAI 第三方测评 · 每站取最新一期，延迟按来源口径。12 月 8 日公开价为元／百万 token，输入 / 输出。测评未注明分组，无法确认同价线路有同等表现。缺价显示 —。</p>
        <div className="overflow-auto"><table className="w-full min-w-[660px] text-left text-sm tabular-nums [&_td]:p-3 [&_th]:p-3">
          <thead><tr><th>站点 · 来源</th><th>测评日 UTC</th><th>样本数</th><th>通过率</th><th>报告延迟</th><th>公开价 · 分组</th></tr></thead>
          <tbody>{tests.map(t=><tr key={t.domain} className="border-t"><td><a className="text-blue-600 underline" href={t.url} target="_blank" rel="noreferrer">{t.domain}</a></td><td>{t.date}</td><td>{t.samples}</td><td className="font-semibold">{t.rate}%</td><td>{t.ms/1000} 秒</td><td>{t.price}</td></tr>)}</tbody>
        </table></div>{target==='gemini-4-carbon' && <p className="text-xs">另有 808relay.com 自测 0/1，余额不足，未进入生成。</p>}</> : <div className="rounded-xl border p-4 text-sm leading-7">12 月 11 日自测 · 同名 Flash 流式请求，样本少，仅供初筛。<br/>visgen.xyz · 成功 3/3，首字中位 5.42 秒。<br/>xyleisure.site · 成功 3/3，首字中位 3.68 秒，疑似非真实流式。<br/>solov.cc · 成功 1/3，成功请求首字 15.40 秒，疑似非真实流式。<br/>aiwahaha.shop · 0/3，首条错误为读取超时。<br/>opengate.stream · 0/1，凭证无效。syncapi.store · 0/1，额度不足。两者均无法判断模型性能。</div>}
    </>}
    {view==='14 站监测' && <>
      <p className="text-sm leading-6">2026 年 UTC · 只统计明确有结果的小时采样。P50 / P95 为成功抓取耗时的中位数与第 95 百分位。采样有间隔，无法推算连续在线时长或模型首字速度。</p>
      <div className="overflow-auto"><table className="w-full min-w-[760px] text-left text-sm tabular-nums [&_td]:p-2 [&_th]:p-2">
        <thead><tr><th>站点</th><th>起止日期 · 有样本天数</th><th>抓取成功</th><th>P50 / P95 毫秒</th><th>站方 24h · 在线项</th></tr></thead>
        <tbody>{evidence.sites.map(s=><tr key={s.domain} className="border-t"><td className="font-semibold">{s.domain}</td><td>{s.start.slice(5,10)} 至 {s.end.slice(5,10)} · {s.days} 天</td><td>{s.ok}/{s.n} · {(100*s.ok/s.n).toFixed(1)}% {s.n<5 && <span className="text-amber-600">样本少</span>}{s.failures.length>0 && <details><summary>失败时段</summary>{s.failures.map(f=><div key={f}>{f}</div>)}</details>}</td><td>{s.p50} / {s.p95}</td><td>{s.uptime==null?'—':`${s.uptime}% · ${s.up}/${s.total}`}</td></tr>)}</tbody>
      </table></div>
      <p className="text-xs leading-6">站方状态页采于 12 月 10 日，监测项覆盖各类服务，— 表示没有数据。12 月 11 日 Xcode 的 Flash 和 Argon 各一次请求均因余额不足返回 403，未计作模型故障。快跑和 Meinianda 因余额为零跳过生成。</p>
    </>}
    {view==='5 站登录价' && <>
    <p className="text-sm">2026-12-12 登录后报价快照（北京时间） · 输入 / 输出，元／百万 token · 缓存价、真实调用与扣费待核</p>
    <div className="overflow-auto rounded-xl border border-slate-300 bg-white dark:bg-slate-900">
      <table className="w-full min-w-[680px] text-left text-sm tabular-nums">
        <thead><tr className="bg-slate-100 dark:bg-slate-800"><th className="p-3">站点 / 报价分组</th>{MODELS.map(m => <th key={m.id} className="p-3">
          <a className="text-blue-600 dark:text-blue-300" href={`https://agentied.work/model/${m.id}?scene=all`} target="_blank" rel="noreferrer">{m.title} <ArrowUpRight className="inline size-4"/></a>
          <div className="mt-1 text-xs font-normal">官网参考 {m.officialInput} / {m.officialOutput}</div></th>)}</tr></thead>
        <tbody>{MODELS[0]!.quotes.map(site => <tr className="border-t border-slate-200 dark:border-slate-700" key={site.domain}>
          <th className="p-3">{site.supplier} <span className="text-xs font-normal">{site.group}</span><div className="text-xs font-normal text-slate-500">{site.domain}</div></th>
          {MODELS.map(m => {
            const q=m.quotes.find(x=>x.domain===site.domain)!;
            const excluded=q.state==='trap';
            const lowest=!excluded && m.quotes.every(x=>x.state==='trap'||(q.input<=x.input && q.output<=x.output));
            return <td key={m.id} className="p-1"><button aria-pressed={quote===q} onClick={()=>select({model:m,quote:q})} className={`w-full rounded-lg p-2 text-left hover:ring-1 ${quote===q?'ring-2 ring-blue-500':''} ${excluded?'bg-rose-50 text-rose-800 dark:bg-rose-950 dark:text-rose-200':lowest?'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200':''}`}>
              <strong>{q.input} / {q.output}</strong><div className="text-xs">{excluded?'暂排除 · 倍率 37.5':lowest?'本表最低':'候选'}</div></button></td>;
          })}</tr>)}</tbody>
      </table>
    </div>
    <section aria-live="polite" className="rounded-xl border border-blue-300 p-4 text-sm leading-7">
      <h2 className="font-bold">{model.id} · {quote.domain} · {quote.group}</h2>
      <p>相对官网参考价，输入 {(100*quote.input/model.officialInput).toFixed(1)}%，输出 {(100*quote.output/model.officialOutput).toFixed(1)}%。{quote.note}</p>
    </section>
    <p className="text-xs">点报价查看分组说明，点型号打开公开榜。每站仅列本批测试密钥绑定组，最低价仅在表内比较。Meinianda 普通 Gemini 组另有 Flash 0.375 / 1.875，当前密钥绑定企业组。</p>
    </>}
  </div>;
}

