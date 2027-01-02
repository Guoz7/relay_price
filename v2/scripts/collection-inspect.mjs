// Node 24+. Read-only. stdout is a redacted machine-readable handoff.
import {readFileSync,existsSync} from "node:fs";
import {resolve} from "node:path";
import {inspectCollection} from "../apps/worker/src/lib/collection.ts";
const root=resolve(process.argv[2]||"apps/web/public/_internal_snap");
function read(path){
 try{return JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""))}
 catch{return null}
}
const snap=name=>read(resolve(root,name+".json"));
const attempt=process.argv[3]?read(process.argv[3]):undefined;
const report=inspectCollection({
 manifest:snap("pipeline-manifest"), quality:snap("slo-report"), heartbeat:snap("ops-heartbeat"),
 enterprise:existsSync(resolve(root,"collection-tiers.json"))?snap("collection-tiers"):snap("enterprise-delivery"),
 attempt
});
if(process.argv[3]&&!attempt?.status)report.jobs.unshift({priority:1,area:"发布日志",action:"检查日志路径与格式",accept:"取得有效发布记录"});
const prior=process.argv[4]?read(process.argv[4]):null;
const delta=prior?.schema==="collection_v1"?Object.entries(report.slos).flatMap(([key,r])=>{
 const old=prior.slos?.[key];
 return old&&old.target===r.target&&old.unit===r.unit&&typeof old.value==="number"?
 [{key,from:old.value,to:r.value,change:Number((r.value-old.value).toFixed(2)),unit:r.unit,fromAt:prior.qualityAt,toAt:report.qualityAt}]:[];
}):[];
console.log(JSON.stringify({...report,delta},null,2));
if(report.jobs.some(j=>j.priority===1))process.exitCode=2;