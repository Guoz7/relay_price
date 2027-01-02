// Admin projection of existing snapshots.
const sources = [
  ["priced_stations","公开报价",72,"核对热站报价时间与失败样本"],
  ["public_telemetry","公开用量",18,"检查公开遥测合并记录"],
  ["postlogin_l1_l2","登录后目录与起充",24,"核对会话及采集参数，不自动登录"],
  ["verifications","模型实测",168,"核对型号与测试结果，付费复测须审批"],
  ["overall_stability","整体稳定性",168,"检查统计窗口和样本"],
  ["status_pages","独立状态页",168,"核对同步记录及失效链接"],
  ["model_traffic","模型热度",168,"核对型号映射"],
  ["signup_bonus","注册赠金",168,"检查规则变动"],
] as const;
const goals:Record<string,string> = {
  gate1_iframe_coverage_t01:"嵌入策略覆盖",gate3_rate_verified_coverage_t01:"倍率核实覆盖",
  gate6_topup_known_coverage_t01:"起充覆盖",freshness_stale_pct:"过期报价占比",
  rate_conflict_pct:"倍率冲突占比",verified_pool_count:"实测池规模",shots_coverage_t01:"截图覆盖"
};
const gates = ["core_scale_non_regression","model_traffic_coverage","snapshot_size_redline","secret_leak_scan","psl_domain_hygiene"];
type Row = Record<string,unknown>;
function obj(x:unknown):Row {return x && typeof x==="object"&&!Array.isArray(x)?x as Row:{}}
const rows=(x:unknown)=>Array.isArray(x)?x.map(obj):[];
const num=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&x>=0?x:null;
const date=(x:unknown)=>typeof x==="string" && Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
const state=(x:unknown)=>x==="ok"||x==="failed"||x==="healthy"||x==="degraded"?x:"unknown";
export function inspectCollection(input:Row, now=Date.now()){
 const m=obj(input.manifest), h=obj(input.heartbeat), s=obj(input.quality), e=obj(input.enterprise);
 const jobs:{priority:number,area:string,action:string,accept:string}[]=[];
 function add(priority:number,area:string,action:string,accept:string){jobs.push({priority,area,action,accept})}
 const age=(x:unknown)=>{const t=date(x);return t&&Date.parse(t)<=now?(now-Date.parse(t))/36e5:null};
 const datasets=sources.map(([key,label,ttl,action])=>{
   const row=rows(m.datasets).find(r=>r.key===key);
   const hours=age(row?.updatedAt), count=num(row?.count);
   const status=hours===null||count===null?"missing":hours>ttl?"stale":row?.status==="ok"?"ok":"warn";
   if(status!=="ok")add(status==="warn"?3:2,label,action,"清单正常，数据年龄不超过 "+ttl+" 小时");
   return {key,label,ttl,count,updatedAt:date(row?.updatedAt),status};
 });
 const guards=gates.map(name=>{
   const hits=rows(m.guards).filter(r=>r.name===name);
   return {name,passed:hits.length===1&&typeof hits[0]?.passed==="boolean"?hits[0].passed:null};
 });
 if(guards.some(g=>g.passed!==true)||m.overallStatus!=="healthy")
   add(1,"发布检查","检查失败和缺失项，保留旧版","五项通过且流水线健康");
 const sample=obj(h.probe);
 const currentOk=num(sample.ok),currentTargets=num(sample.targets);
 const runs=h;
 const stages=["incrementalContacts","telemetry","postlogin"].map((key,i)=>{
   const stage=obj(runs[key]);
   const status=stage.skipped===true?"skipped":stage.rc===0?"ok":typeof stage.rc==="number"?"failed":"unknown";
   const label=["联系方式","公开遥测","登录采集"][i]!;
   if(status==="failed")add(2,label,"核对本轮采集日志与退出码","后续运行退出码为 0 并核对数据变化");
   return {label,status,ageHours:num(stage.ageHours),elapsed:num(stage.elapsedSec)};
 });
 if(currentTargets && currentOk!==null && currentOk/currentTargets<0.5)
   add(1,"探活成功率","检查采集器、网络和失败分布，暂缓站点下线判断","成功率恢复到 50% 以上后继续核对历史基线");

 const prev=obj(h.previousRun),probe=obj(h.probe),post=obj(runs.postlogin);
 if(prev.status==="failed")add(1,"历史发布","核对前次失败","确认后续发布回执");
 if((age(h.generatedAt)??Infinity)>6)add(1,"发布心跳","核对最近两轮发布和线上版本","心跳不超过 6 小时");
 if(post.reason==="priority_top_unsupported")add(2,"登录采集跳过","核对 --priority-top 参数与采集器版本","下轮有实际执行回执");
 const slos:Record<string,{value:number,unit:string,target:string,status:string,numerator?:number,denominator?:number}>={};
 if((age(s.generated_at)??Infinity)>24)add(2,"评价报告","检查报告生成时间","报告不超过 24 小时");
 for(const [key,label] of Object.entries(goals)){
   const r=obj(obj(s.slos)[key]),value=num(r.value);
   if(value===null||typeof r.target!=="string"||!/^([<>]=?)\s*\d+(\.\d+)?%?$/.test(r.target)||!["pass","warn","breach"].includes(String(r.status))||
     (key==="verified_pool_count" ? (r.unit!=="stations"||!Number.isInteger(value)) : (r.unit!=="%"||value>100||!num(r.denominator)||!Number.isInteger(r.denominator)||num(r.numerator)===null||!Number.isInteger(r.numerator)||Number(r.numerator)>Number(r.denominator)))){
     add(2,label,"补齐指标输入与统计口径","报告提供有效指标");continue;
   }
   slos[key]={value,unit:r.unit==="%"?"%":"stations",target:r.target,status:String(r.status),numerator:num(r.numerator)??undefined,denominator:num(r.denominator)??undefined};
   if(r.status!=="pass")add(r.status==="breach"?2:3,label,"复核未达标样本及缺失原因","下轮 "+label+" "+r.target);
 }
 const receipt=obj(post.receipt),loginAt=date(receipt.observed_at);
 const attempts=num(receipt.attempted),observed=num(receipt.observed),l1=num(receipt.l1_observed),l2=num(receipt.l2_observed);
 const stale=slos.freshness_stale_pct;
 const checks=[
   {label:"公开报价采集",at:date(h.generatedAt),actual:currentTargets&&currentOk!==null?currentOk+" / "+currentTargets:"无记录",target:"成功率 ≥ 50%（异常告警线）",passed:!!currentTargets&&currentOk!==null&&currentOk<=currentTargets&&currentOk/currentTargets>=0.5},
   {label:"重点站报价过期",at:date(s.generated_at),actual:stale?stale.numerator+" / "+stale.denominator:"无记录",target:"72 小时过期率 ≤ 10%",passed:stale?.denominator===1000&&Number(stale.numerator)<=100&&(age(s.generated_at)??Infinity)<=24},
   {label:"登录后采集",at:loginAt,actual:attempts&&observed!==null?observed+" / "+attempts+" 站 · 后台 "+(l1??"未知")+" · 目录 "+(l2??"未知"):"无回执",target:"24 小时内两层均有新增观测",passed:!!attempts&&!!observed&&observed<=attempts&&!!l1&&!!l2&&(age(loginAt)??Infinity)<=24},
 ];
 if(!checks[2]?.passed)add(2,"登录回执","检查两层独立观测和来源时间","后台及模型目录均有新证据");
 if(!currentTargets||currentOk===null)add(2,"采价记录","检查采价任务是否执行","获得本轮成功数和目标数");
 const tiers=["T0","T1","T2","T3","T4"].map(key=>num(obj(e.tierFunnel)[key]));
 const total=num(obj(e.stats).totalStations);
 const valid=total!==null&&tiers.every(n=>n!==null)&&tiers.reduce<number>((a,b)=>a+(b??0),0)===total;
 if(!valid)add(2,"采购分层","检查企业交付汇总","五档合计与分析范围一致");
 const r=obj(probe.repair);
 const counts=[r.candidates,r.selected,r.verified,r.retried,r.recovered,r.pending];
 const repair=counts.every(x=>num(x)!==null&&Number.isInteger(x))&&
   Number(r.selected)<=Number(r.candidates)&&Number(r.verified)<=Number(r.selected)&&
   Number(r.recovered)<=Number(r.retried)&&Number(r.pending)<=Number(r.selected)+Number(r.retried)&&
   ["codex","fallback","idle"].includes(String(r.planner))
   ? {planner:String(r.planner),candidates:Number(r.candidates),selected:Number(r.selected),verified:Number(r.verified),
      retried:Number(r.retried),recovered:Number(r.recovered),pending:Number(r.pending)}:null;
 if(repair?.planner==="fallback")add(2,"补采调度","检查 Codex 可用性，本轮按原优先级执行","下一轮 Agent 返回有效选站结果");
 if(repair?.pending)add(2,"报价补采",repair.pending+" 站仍未取得有效报价，检查连续失败与访问限制","回读到更新的有效报价");
 return {schema:"collection_v1",repair,checkedAt:new Date(now).toISOString(),generatedAt:date(m.generatedAt),status:state(m.overallStatus),
 datasets,guards,checks,slos,qualityAt:date(s.generated_at),tiers:valid?tiers:null,total,enterpriseAt:date(e.generatedAt),
 heartbeatAt:date(h.generatedAt),previous:state(prev.status),probe:{ok:num(probe.ok),targets:num(probe.targets)},
 stages,
 jobs:jobs.sort((a,b)=>a.priority-b.priority)};
}
