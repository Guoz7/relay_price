import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { adminCollection, ApiError } from "../../lib/api";
import { CollectionQuality } from "./CollectionQuality";
import type { inspectCollection } from "../../../../worker/src/lib/collection";

type Queue = {total:number,items:{domain:string,priority:string,requestedAt:string,confirmedAt?:string|null}[]};
type Report = ReturnType<typeof inspectCollection> & {queue:Queue|null};
const time=(s:string|null)=>s?new Date(s).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}):"未知";
const labels:Record<string,string>={ok:"正常",failed:"失败",unknown:"未知",healthy:"健康",degraded:"降级",missing:"缺数据",warn:"需复核",stale:"已过期",urgent:"紧急",demand_explicit:"明确需求",demand:"普通需求"};
const panel="rounded-2xl border border-slate-200 bg-white p-5 dark:bg-slate-900 dark:border-slate-700";
const button="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 motion-safe:transition motion-safe:active:scale-95 disabled:opacity-50";
const guardNames=["规模","模型流量","快照大小","敏感信息","域名规范"];
export default function CollectionTab({secret}:{secret:string}){
 const [data,setData]=useState<Report>(),[busy,setBusy]=useState(false),[note,setNote]=useState(""),[domain,setDomain]=useState("");
 const [expanded,setExpanded]=useState(false);
 const [rev,setRev]=useState(0),[only,setOnly]=useState(false);
 useEffect(()=>{
   let active=true;
   setBusy(true);setData(undefined);setNote("");
   adminCollection<Report>(secret).then(d=>{if(active)setData(d)}).catch(()=>{if(active)setNote("读取失败，请检查管理员登录状态后重试。")}).finally(()=>{if(active)setBusy(false)});
   return ()=>{active=false};
 },[secret,rev]);
 async function enqueue(){
   if(!domain.trim()||busy)return;
   setBusy(true);setNote("");
   try{
     const queue=await adminCollection<Queue>(secret,domain.trim());
     setData(old=>old&&({...old,queue}));setNote(domain.trim()+" 已在需求队列中，待调度器选取。");setDomain("");
   }catch(err){
     if(err instanceof ApiError && [401,403].includes(err.status)){setData(undefined);setNote("权限失效，请重新登录管理员账号。");return;}
     setNote(err instanceof ApiError&&err.code==="invalid_domain"?"请输入已收录的完整域名，不含协议和路径。":err instanceof ApiError&&err.code==="queue_full"?"队列已满，请稍后重试。":"未确认入队，请先刷新队列。");
   }finally{setBusy(false)}
 }
 function download(){
   if(!data)return;
   const a=document.createElement("a");
   a.href=URL.createObjectURL(new Blob([JSON.stringify({...data,queue:undefined},null,2)],{type:"application/json"}));
   a.download="collection-"+data.checkedAt.slice(0,10)+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 const ok=data?.datasets.filter(x=>x.status==="ok").length;
 const probe=data?.probe;
 return <div className="space-y-5 text-sm text-slate-800 dark:text-slate-100">
 <section className={panel}>
 <div className="flex flex-wrap items-center justify-between gap-4">
 <div><h2 className="text-xl font-bold">数据采集中心</h2>
 <p className="mt-1 text-slate-500">已发布快照 · 不含发布后失败的任务 · 北京时间 {time(data?.generatedAt??null)}</p></div>
 <div className="flex flex-wrap gap-2">
 {<button className={button} disabled={busy} onClick={()=>setRev(x=>x+1)}><RefreshCw size={16}/>{busy?"处理中…":"刷新状态"}</button>}
 <button className={button} disabled={!data} onClick={download}><Download size={16}/>导出 Agent 任务与指标</button></div></div>
 <p role="status" className="mt-2 font-medium">{note}</p>
 {data&&<div className="mt-4 grid grid-cols-2 gap-5 border-t border-slate-200 pt-4 md:grid-cols-4">
 {[[ "时效及状态正常",ok+" / "+data.datasets.length],["质量达标",Object.values(data.slos).filter(x=>x.status==="pass").length+" / 7"],["发布检查",data.guards.filter(x=>x.passed).length+" / 5"],["快照采价成功 / 目标",probe?.ok!=null&&probe.targets?probe.ok+" / "+probe.targets:"未知"]].map(([k,v])=><div key={k}><div className="text-slate-500">{k}</div><strong className="text-2xl tabular-nums">{v}</strong></div>)}</div>}
 </section>
 {data&&<>
 <section className={panel}>
 <h3 className="font-bold text-base">自动报价补采 · {data.repair?data.repair.planner==="codex"?"Codex 选站":data.repair.planner==="fallback"?"优先级规则接管":"本轮无候选":"等待执行回执"}</h3>
 <p className="my-2 text-slate-500">每 3 小时从失败站点中选取最多 16 站。公开采价遇到临时故障最多重试一次，写入后重新读取并核价。</p>
 {data.repair&&<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
 {[[ "选中 / 候选",data.repair.selected+" / "+data.repair.candidates],["选中后核价通过",data.repair.verified],["重试恢复 / 全批重试",data.repair.recovered+" / "+data.repair.retried],["两组去重后仍失败",data.repair.pending]].map(([label,value])=><div key={label} className="border-l-2 border-blue-500 pl-3">{label}<div className="text-xl font-bold tabular-nums">{value}</div></div>)}
 </div>}
 </section>
 <section className={panel}>
   <h3 className="text-base font-bold">自动验收 · {data.checks.filter(x=>x.passed).length} / 3</h3>
   <p className="my-2 text-slate-500">采价成功率只统计取得有效报价的站点。登录后台与模型目录可重叠，未观测到的站点保留原时间。</p>
   {data.checks.map(check=><div key={check.label} className="grid gap-2 border-t border-slate-200 py-3 md:grid-cols-4">
     <strong>{check.label}</strong><span>{check.actual}</span><span>{check.target}</span>
     <span className={check.passed?"text-emerald-700":"text-amber-700"}>{check.passed?"达标":"未达标或缺证据"} · {time(check.at)}</span>
   </div>)}
 </section>
 <section className={panel}><h3 className="text-base font-bold">Agent 待办 · {data.jobs.length}</h3>
 <p className="my-2 text-slate-500">报价补采由原发布任务执行，嵌入策略由每日任务处理。其他异常列在这里供复核，不自动登录或付费验证。</p>
 {data.jobs.length===0&&<p>当前规则未发现异常</p>}
 {(expanded ? data.jobs : data.jobs.slice(0,3)).map((j,i)=><details key={j.area} className="border-t border-slate-200 py-2.5" open={i===0}><summary className="cursor-pointer hover:text-blue-700"><b className={j.priority===1?"text-red-700":"text-blue-600"}>P{j.priority}</b>　{j.area}　{j.action}</summary><p className="ml-9 mt-2 text-slate-500">完成标准　{j.accept}</p></details>)}
 {data.jobs.length>3&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)} className="mt-2 font-semibold text-blue-600 hover:underline">{expanded?"收起待办":"查看全部 "+data.jobs.length+" 项待办"}</button>}
 </section>
 <section className={panel}><div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold text-base">采集覆盖与时效</h3><label><input type="checkbox" checked={only} onChange={e=>setOnly(e.target.checked)}/> 仅看异常</label></div>
 <p className="my-2 text-slate-500">按数据集更新时间评价，不能代表每个站点均已刷新。时限为巡检目标。</p>
 <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left leading-10 tabular-nums"><thead><tr>{["数据集","记录数","更新时间","时限","状态"].map(x=><th className="pr-4" key={x}>{x}</th>)}</tr></thead><tbody>
 {data.datasets.filter(r=>!only||r.status!=="ok").map(r=><tr className="border-t border-slate-200" key={r.key}><td className="pr-4">{r.label}</td><td className="pr-4">{r.count?.toLocaleString()??"未知"}</td><td className="pr-4">{time(r.updatedAt)}</td><td className="pr-4">{r.ttl} h</td><td className={r.status==="ok"?"":"font-bold text-amber-700 dark:text-amber-400"}>{labels[r.status]}</td></tr>)}
 </tbody></table></div>{only&&ok===data.datasets.length&&<p>所有数据集状态正常</p>}
 </section>
 <CollectionQuality slos={data.slos} generatedAt={data.qualityAt}/>
 <section className={panel}><h3 className="font-bold text-base">采购验证深度</h3>
 <p className="my-2">按最高验证阶段互斥统计，失败也计入已验证阶段。{time(data.enterpriseAt)}</p>
 {data.tiers?<div className="grid grid-cols-2 gap-3 md:grid-cols-5">{data.tiers.map((n,i)=><div key={i} className="border-l-2 border-blue-500 pl-3">T{i} · {["基础收录","登录核实","主动验证","付费验证","合同核实"][i]}<div className="text-xl font-bold">{n?.toLocaleString()}</div></div>)}</div>:<p>分层缺失或合计不一致</p>}
 {<div className="mt-4 flex flex-wrap gap-5 text-blue-600 underline"><a href="/admin?tab=procurement">采购工作台</a><a href="/admin?tab=rate_queue">倍率复核</a><a href="/admin?tab=stations">站点治理</a><a href="/admin?tab=analytics">全景态势</a></div>}</section>
 <section className={panel}><h3 className="font-bold text-base">快照心跳 · 采集执行</h3><div className="mt-3 grid gap-3 sm:grid-cols-3">{data.stages.map(r=><div key={r.label}><b>{r.label} · {r.status==="skipped"?"跳过":labels[r.status]}</b><div>{r.elapsed!=null?r.elapsed+" 秒":r.ageHours!=null?"运行时数据年龄 "+r.ageHours+" 小时":"耗时未知"}</div></div>)}</div><p className="mt-3 text-slate-500">执行成功仅表示命令正常退出。数据更新以快照为准。</p></section>
 <section className={panel}><h3 className="font-bold text-base">发布检查 · {labels[data.status]}</h3><p className="my-2">心跳 {time(data.heartbeatAt)}　心跳记录的前次发布 {labels[data.previous]}</p><div className="flex flex-wrap gap-4">{data.guards.map((g,i)=><span key={g.name}>{guardNames[i]} · {g.passed==null?"未知":g.passed?"通过":"失败"}</span>)}</div></section>
 {<section className={panel}><h3 className="font-bold text-base">嵌入策略补采队列 · {data.queue?.total??"不可用"}</h3>
 <p className="my-2">每日任务优先检查这些站点能否嵌入页面。新观测发布后显示确认时间，后续对账时移出队列。任务有效期 48 小时，过期消失不代表已完成。最多展示 50 条。</p>
 <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void enqueue()}}><input className="min-w-0 rounded-lg border p-2" aria-label="已收录域名" placeholder="已收录域名" value={domain} disabled={busy} onChange={e=>setDomain(e.target.value)}/><button className={button} disabled={!data.queue||busy||!domain.trim()}>加入补采队列</button></form>
 <p role="status" className="my-2">{note}</p>
 {data.queue?.items.map(q=><p key={q.domain} className="break-all border-t py-2">{q.domain} · {labels[q.priority]??q.priority} · {q.confirmedAt?"已确认 "+time(q.confirmedAt):"待回执 · 提交于 "+time(q.requestedAt)}</p>)}</section>}
 </>}
 </div>;
}
