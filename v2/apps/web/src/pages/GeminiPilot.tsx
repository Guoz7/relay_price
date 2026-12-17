import { useState } from 'react';
import evidence from './gemini-evidence.json';

const sites = [
  {domain:'znbcode.com', name:'ZNB', group:'znb-gemini-ultra', price:'2.8 / 14',
   terms:'公开标示 1 元换 1 美元额度。官 Key 组 6 / 30，AS 组 14 / 70。请分别报价。',
   access:'登录控件禁用，未见注册入口。先申请试用账号，手机要求待核。',
   contact:'support@znbcode.com', links:[['联系群','https://t.me/+3Q0FYU0G1QpjODZh'],['模型广场','https://znbcode.com/model-plaza'],['登录','https://znbcode.com/login']],
   ask:'目前登录控件不可用，请提供试用账号申请入口，并分别说明 Ultra、官 Key 和 AS 的供货区别。', ok:45},
  {domain:'mxzzz.xyz', name:'MX-AI', group:'Gemini哈基米', price:'1 / 5（旧促销）',
   terms:'12 月 8 日旧价。历史公告提到 1 元测试卡、1 元换 20 额度。库存、卡商和有效价格待核，暂不跳转旧卡网。',
   access:'仅有待注册记录，注册页空白。历史配置要求邮箱验证，手机要求待核。',
   contact:'售后 QQ 群 934222033（历史公告）', links:[['登录','https://mxzzz.xyz/sign-in'],['注册','https://mxzzz.xyz/sign-up']],
   ask:'请确认注册入口、1 元测试卡是否在售，以及除促销组外是否有长期供货组。我们会遵守贵站并发限制。',ok:46},
  {domain:'aixyushi.com', name:'余时', group:'Gemini', price:'3.2 / 16（充值展示）',
   terms:'缓存读取 0.24。旧价 1.6 / 8，需确认当前分组实扣。历史公告仅保证自营 GPT 稳定，Gemini 另询。',
   access:'文档要求邮箱验证码，未列手机要求。注册页显示登录界面，最低金额须在登录后钱包核实。',
   contact:'客服 QQ 806401539 · QQ 群 1124312790', links:[['钱包说明','https://aixyushi.com/docs/guide/wallet'],['支持','https://aixyushi.com/docs/support'],['注册','https://aixyushi.com/sign-up'],['报价','https://aixyushi.com/pricing?search=gemini']],
   ask:'请确认注册方式、Gemini 组充值展示价与实扣的关系，以及第三方线路故障时如何切换。', ok:43}
];
const models=['gemini-4-carbon','gemini-4-argon','gemini-3.8-flash'];
const draft=(s:typeof sites[number])=>`您好，我们在评估 Gemini API 批量采购，计划用于下游商业转售。${s.ask}\n请提供 ${models.join('、')} 的可用分组、每百万 token 人民币输入/输出/缓存价、阶梯折扣及锁价期。希望确认转售条件、最低试充、到账额度、退款规则及是否需手机验证。\n能否提供同组近 7 天高峰成功率、首字 P95、RPM、TPM、并发上限和可用的原生 API？可否先给少量额度做功能与逐笔扣费核对？`;
function download(name:string,text:string){
  const url=URL.createObjectURL(new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function GeminiPilot(){
  const [selected,setSelected]=useState<string[]>([]);
  const [copied,setCopied]=useState('');
  const chosen=sites.filter(s=>selected.includes(s.domain));
  const message=chosen.map(s=>`${s.name} · ${s.contact}\n${draft(s)}`).join('\n\n');
  const csv=['站点,目标分组,型号,时段,请求时间,请求ID,状态,首字ms,总耗时ms,输入token,输出token,缓存命中token,实付充值元,到账额度,扣前额度,扣后额度,账单扣费额度,实际成本元,备注',...chosen.flatMap(s=>models.flatMap(m=>['低峰','高峰'].map(t=>[s.domain,s.group,m,t,...Array(15).fill('')].join(','))))].join('\r\n');
  const btn='rounded-lg border px-3 py-2 text-sm font-medium hover:underline disabled:opacity-40';
  return <section className="space-y-4 text-sm leading-6">
    <div className="rounded-xl border p-4 space-y-2">
      <h2 className="text-lg font-semibold">先申请试用，再决定试充 · 已选 {chosen.length} 家</h2>
      <p>建议每站最多 5 元，共 ≤ {chosen.length*5} 元。先用免费试用额度，最低充值超限就跳过。三站最低额、登录与测试密钥均待核，未下单，已付 0 元。</p>
      <div className="flex flex-wrap gap-2"><button className={btn} disabled={!chosen.length} onClick={()=>download('Gemini-询价草稿.txt',message)}>下载询价草稿</button><button className={btn} disabled={!chosen.length} onClick={()=>download('Gemini-实测对账.csv',csv)}>下载实测对账表</button></div>
      <p className="text-xs">勾选只影响本页导出，不会发送消息或付款。2026 年 12 月 12 日核对，Carbon 输入 / 输出均按元／百万 token 列示。</p>
    </div>
    <div className="grid gap-3 lg:grid-cols-3">{sites.map(s=><article className="min-w-0 rounded-xl border p-4 space-y-3" key={s.domain}>
      <label className="flex items-center gap-2 font-bold"><input type="checkbox" checked={selected.includes(s.domain)} onChange={e=>setSelected(e.target.checked?[...selected,s.domain]:selected.filter(d=>d!==s.domain))}/>{s.name} · {s.domain}</label>
      <div className="rounded-lg bg-slate-100 p-3 text-slate-900"><strong className="text-lg">{s.price}</strong><div>{s.group}</div></div>
      <p>{s.terms}</p><p>{s.access}</p><p className="font-medium break-words">{s.contact}</p>
      <div className="flex flex-wrap gap-3">{s.links.map(([label,url])=><a className="text-blue-600 underline dark:text-blue-300" key={label} href={url} target="_blank" rel="noreferrer">{label} ↗</a>)}</div>
      <div className="border-t pt-2 text-xs leading-6">站点抓取 {s.ok}/{s.ok} · 11 月 28 日至 12 月 9 日 UTC<br/>{evidence.tests.filter(t=>t.domain===s.domain).map(t=><div key={t.model}>{t.model.replace('gemini-4-','')} · {t.samples} 样本 · {t.rate}% 通过 · {t.ms/1000} 秒</div>)}</div>
      <details><summary className="cursor-pointer font-semibold">查看并复制询价草稿</summary><textarea className="w-full rounded border bg-transparent p-2" aria-label={s.name+'询价草稿'} readOnly rows={8} value={draft(s)} onFocus={e=>e.target.select()}/><button className={btn} onClick={async()=>{try{await navigator.clipboard.writeText(draft(s));setCopied(s.domain)}catch{setCopied('manual'+s.domain)}}}>{copied===s.domain?'已复制':copied==='manual'+s.domain?'请选中文本复制':'复制草稿'}</button></details>
    </article>)}</div>
    <p>第三方 HvoyAI 测评未标明分组，抓取成功只代表站点响应。三站均缺同组并发、模型首字与实扣数据。</p>
    <details className="rounded-xl border p-4"><summary className="cursor-pointer font-semibold">试用与复购决策 · 3 站 × 3 型号 × 高低峰</summary><ol className="list-decimal space-y-1 pl-5"><li>核实登录身份、目标分组、计费单位和最低实付。充值前核对订单与到账比例，资料不全先询价。</li><li>在获准额度内先串行核对原生生成、工具调用、缓存读写与参数兼容。遇余额、鉴权或账单异常暂停，单独记录原因。</li><li>按同组、同型号、同提示比较高低峰成功率、首字和吞吐，保留失败样本。并发仅按供应商明确允许范围测试。</li><li>对齐订单、请求用量、逐笔扣费和退款，再决定主供与备选。表中不填写密码或 API 密钥。</li></ol></details>
  </section>;
}

