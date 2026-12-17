import {useMemo,useState} from 'react';
import capacity from './gemini-capacity.json';
import raw from './gemini-sourcing.json?raw';

type Row = {domain:string;group:string;price:string;cache:number|null;source:string;argon:string;flash:string;matched:number;contact:string;origin:string;seen:string;business:string;notes:string;stage:string;wave:string;owner:string;peers:string;sample:number;rate:number;delay:number;date:string;n:number;ok:number;days:number;p95:number;minimum:number|null;pay:string};
const filters=['单家容量询价','首轮查价','三款限价内且有联系','询价队列','条款复核','全部资料'];
export function GeminiSourcing(){
  const {metrics:m,rows}=useMemo(()=>JSON.parse(raw) as {metrics:Record<string,number>;rows:Row[];rfq:string},[]);
  const [filter,choose]=useState('单家容量询价');
  const [query,search]=useState('');
  const [page,go]=useState(0);
  const [volume,setVolume]=useState('10000');
  const byDomain=new Map(rows.map(r=>[r.domain,r]));
  const cap=filter==='单家容量询价';
  const pool=cap?capacity.leads.map(l=>byDomain.get(l.domain)).filter((r):r is Row=>!!r):rows;
  const found=pool.filter(r=>{
    if(query.trim() && ![r.domain,r.contact,r.stage,r.group,r.argon,r.flash,r.business,r.notes].join(' ').toLowerCase().includes(query.trim().toLowerCase()))return false;
    switch(filter){
      case '首轮查价':return r.wave==='优先核实'&&!r.owner;
      case '询价队列':return r.wave&&!r.owner;
      case '三款限价内且有联系':return r.stage!=='大单排除'&&r.matched===3&&r.contact;
      case '条款复核':return r.stage===filter;
      default:return true;
    }
  });
  const pager=<div className="flex items-center gap-3 text-sm"><span>{found.length} 条 · 第 {page+1} 页</span><button disabled={!page} onClick={()=>go(page-1)} className="disabled:opacity-40">上一页</button><button className="disabled:opacity-40" disabled={(page+1)*20>=found.length} onClick={()=>go(page+1)}>下一页</button></div>;
  return <section className="space-y-4 text-sm">
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">{[['原库站点',m.stations],['涉及目标型号',m.catalog],['三款参考价均在限价内',m.full],['其中未排除且有联系线索',rows.filter(r=>r.stage!=='大单排除'&&r.matched===3&&r.contact).length],['单家询价入口',capacity.leads.filter(l=>l.tier!=='关联比价').length]].map(([k,v])=><div key={k} className="rounded-lg border p-3"><div className="text-xs opacity-75">{k}</div><strong className="text-2xl tabular-nums">{v}</strong></div>)}</div>
    <p>2026 年 12 月 8–12 日报价档案 · 人民币／百万 token，输入 / 输出。Carbon、Argon 上限 12 / 60，Flash 上限 5 / 25。各型号可跨组，组内按月用量优先展示限价内输入输出成本较低的一档，缓存另核。</p>
    <div className="rounded-lg border p-3 leading-6"><b>单家目标约 1 亿 TPM · 允许上下浮动</b>
      <p>先谈独立渠道与扩容。8000 万、1 亿、1.2 亿仅为询价参考。请供应商分别报可持续分配量、峰值时长和扩容交期。当前均缺同组配额证明，关联入口不叠加。</p>
      <label>单家可交付量（万 TPM） <input className="w-28 rounded border bg-transparent px-2" type="number" min="0" value={volume} onChange={e=>setVolume(e.target.value)}/></label>
      {volume && +volume>=0 && <span>　目标覆盖 {(+volume/100).toFixed(1)}% · 按每次 1 万 token 约 {Number(volume).toLocaleString()} RPM · 平均 30 秒约 {Math.ceil(+volume/2).toLocaleString()} 并发</span>}
      <p>以上为情景测算。网页抓取和未标分组的第三方测评无法验证容量。首轮报价仅供查价，已排除的站点保留在全部资料中。</p></div>
    <div className="flex flex-wrap items-center gap-2">{filters.map(f=><button key={f} aria-pressed={filter===f} className="rounded border px-3 py-2 aria-pressed:border-blue-500 aria-pressed:text-blue-600" onClick={()=>{choose(f);go(0)}}>{f}</button>)}<input className="min-w-52 flex-1 rounded border bg-transparent p-2" placeholder="当前范围内搜索域名、分组、联系或风险" value={query} onChange={e=>{search(e.target.value);go(0)}}/></div>
    {pager}
    <div className="overflow-auto rounded-lg border"><table className="w-full min-w-[980px] table-fixed text-left text-xs leading-5 [&_td]:p-3 [&_th]:p-3"><thead><tr><th>站点及下一步</th><th>Carbon</th><th>Argon</th><th>Flash</th><th>Carbon 第三方记录</th><th>商务线索</th></tr></thead>
    <tbody>{found.slice(page*20,page*20+20).map(r=>{const lead=capacity.leads.find(l=>l.domain===r.domain);return <tr key={r.domain} className="border-t align-top [overflow-wrap:anywhere]"><td><b className="text-sm">{r.domain}</b><div>{lead?.tier||r.stage} · {r.matched}/3 在限价内</div>{r.owner&&<div>合并到 {r.owner}</div>}<div className="text-amber-700">{r.notes}</div></td>
    <td><strong>{r.price||'待核'}</strong><div>{r.group}</div>缓存 {r.cache??'待核'}<div>{r.source}</div></td><td>{r.argon||'待核'}</td><td>{r.flash||'待核'}</td>
    <td>{r.sample?<><b>{r.sample} 次 · {r.rate}%</b><div>报告延迟 {r.delay} ms</div>HvoyAI · {r.date}</>:'缺同型号记录'}<div className="mt-1 opacity-70">{r.n?`网页抓取 ${r.ok}/${r.n} · ${r.days} 天`:'缺网页采样'}</div></td>
    <td>{lead?.signal||r.business}<div>{r.contact||'待补联系'}</div><details><summary className="cursor-pointer text-blue-600">来源与试充条件</summary>{r.origin} {r.seen}<div>最低充值快照 {r.minimum??'待核'} · {r.pay||'支付待核'}</div>关联入口 {r.peers||'未发现'}</details>{(lead?lead.tier!=='关联比价':r.wave&&!r.owner)&&<details><summary className="cursor-pointer text-blue-600">查看询价草稿</summary><textarea aria-label={`${r.domain} 询价草稿`} readOnly onFocus={e=>e.target.select()} className="h-52 w-full rounded border bg-transparent" value={`${r.domain} 团队，${capacity.rfq}\n${lead?.ask||''}`}/></details>}</td></tr>})}</tbody></table></div>
    {found.length>20&&pager}
  </section>;
}
