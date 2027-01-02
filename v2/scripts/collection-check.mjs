// Single-file, offline verification. No external service bindings.
import {build} from "esbuild";
import assert from "node:assert/strict";
import {inspectCollection} from "../apps/worker/src/lib/collection.ts";
const result=await build({entryPoints:["apps/worker/src/lib/scheduler.ts"],write:false,bundle:true,format:"esm",platform:"node"});
const {enqueueDemandEnrich,listDemandEnrichQueue,ackDemandEnrichQueue,DEMAND_INDEX_KEY}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const store=new Map();
let fail=true;
const env={AUTH_KV:{async get(key){return store.get(key)??null},async put(key,value){
 if(key===DEMAND_INDEX_KEY&&fail)throw Error("index write");
 store.set(key,JSON.parse(value));
}}};
const opts={domain:"example.org",strictRead:true,explicit:true,fieldsNeeded:["iframe"],requesterHash:"collection-admin"};
await assert.rejects(()=>enqueueDemandEnrich(env,opts),/index write/);
fail=false;
await enqueueDemandEnrich(env,opts);
await enqueueDemandEnrich(env,opts);
const list=await listDemandEnrichQueue(env,400,true);
assert.equal(list.length,1);
assert.equal(list[0].requestCount24h,1);
assert.equal(list[0].tier,"demand_explicit");
store.set(DEMAND_INDEX_KEY,{});
await assert.rejects(()=>listDemandEnrichQueue(env,400,true),/invalid_index/);
const d=inspectCollection({heartbeat:{status:"failed",error:"private",probe:{ok:1,targets:10}}});
assert.equal(d.guards.filter(g=>g.passed===true).length,0);
assert.equal(d.datasets.filter(x=>x.status==="missing").length,8);
assert.equal(d.tiers,null);
assert(!JSON.stringify(d).includes("private"));
assert(d.jobs.some(j=>j.priority===1&&j.area==="探活成功率"));
console.log("OK: index retry, deduplication, priority, malformed index, missing data, redaction, probe warning");
const sample=inspectCollection({heartbeat:{probe:{ok:81,targets:100},postlogin:{receipt:{attempted:300,observed:188,l1_observed:84,l2_observed:162,observed_at:new Date().toISOString()}}},quality:{generated_at:new Date().toISOString(),slos:{freshness_stale_pct:{numerator:100,denominator:1000,value:10,target:"<= 10%",unit:"%",status:"pass"}}}});
assert.deepEqual(sample.checks.map(c=>c.passed),[true,true,true]);
assert.deepEqual(d.checks.map(c=>c.passed),[false,false,false]);
console.log("OK: acquisition, observed layers, price TTL, missing evidence");
const routes=await build({entryPoints:["apps/worker/src/routes/admin.ts"],write:false,bundle:true,format:"esm",platform:"node"});
const {adminRoutes}=await import("data:text/javascript;base64,"+Buffer.from(routes.outputFiles[0].contents).toString("base64"));
const mock={ADMIN_SECRET:crypto.randomUUID(),ASSETS:{fetch:async()=>new Response("{}",{headers:{"Content-Type":"application/json"}})}};
for(const method of ["GET","POST"]){
 const path=method==="GET"?"/admin/collection":"/admin/collection/queue";
 const noAccess=await adminRoutes.request(path,{method},mock);
 assert.equal(noAccess.status,401);
 const response=await adminRoutes.request(path,{method,headers:{authorization:"Bearer "+mock.ADMIN_SECRET,"X-RP-Client":"web-v2","content-type":"application/json"},body:method==="POST"?"{}":undefined},mock);
 assert.equal(response.status,method==="GET"?200:400);
 assert.equal(response.headers.get("cache-control"),"no-store");
 if(method==="GET"){
   const doc=await response.json();
   assert.equal(doc.schema,"collection_v1");assert.equal(doc.queue,null);assert.equal(doc.checks.length,3);
 }
}
console.log("OK: admin GET/POST authorization, no-store, invalid submission, missing snapshots");
store.clear();
env.AUTH_KV.delete=async key=>{store.delete(key)};
const now=Date.now();
await enqueueDemandEnrich(env,{...opts,fieldsNeeded:["rate","iframe"],nowMs:now-5000});
assert.deepEqual(await ackDemandEnrichQueue(env,[opts.domain],{}),{cleared:0});
await ackDemandEnrichQueue(env,[opts.domain],{[opts.domain]:now-6000});
assert.equal((await listDemandEnrichQueue(env))[0].fieldsNeeded.length,2);
await ackDemandEnrichQueue(env,[opts.domain],{[opts.domain]:now-3000});
assert.deepEqual((await listDemandEnrichQueue(env))[0].fieldsNeeded,["rate"]);
await enqueueDemandEnrich(env,{...opts,nowMs:now-1000});
assert.ok((await listDemandEnrichQueue(env))[0].fieldsNeeded.includes("iframe"));
await enqueueDemandEnrich(env,{...opts,domain:"example.net",nowMs:now-5000});
assert.equal((await ackDemandEnrichQueue(env,["example.net"],{"example.net":now})).cleared,1);
assert.equal((await listDemandEnrichQueue(env)).length,1);
const repair={planner:"codex",candidates:48,selected:16,verified:5,retried:25,recovered:10,pending:23};
assert.deepEqual(inspectCollection({heartbeat:{probe:{repair}}}).repair,repair);
assert.equal(inspectCollection({heartbeat:{probe:{repair:{...repair,verified:17}}}}).repair,null);
console.log("OK: stale/missing receipts held, independent fields retained, requeue, verified ack and repair counts");

const intel=await build({entryPoints:["apps/worker/src/routes/intel.ts"],write:false,bundle:true,format:"esm",platform:"node"});
const {intelRoutes}=await import("data:text/javascript;base64,"+Buffer.from(intel.outputFiles[0].contents).toString("base64"));
const cron=crypto.randomUUID();
const ack=async (stamp,domains)=> {
 const response=await intelRoutes.request("/internal/enrich-queue/ack",{
  method:"POST",headers:{authorization:"Bearer "+cron,"content-type":"application/json"},
  body:JSON.stringify({collector:"iframe",domains}),
 },{...env,CRON_SECRET:cron,ASSETS:{fetch:async()=>Response.json({iframeObserved:{[opts.domain]:stamp}})}});
 assert.equal(response.status,200);
 return response.json();
};
await ack(now-3000,[opts.domain]);
await ack(now,["example.net"]);
assert.ok((await listDemandEnrichQueue(env))[0].fieldsNeeded.includes("iframe"));
await ack(now,[opts.domain]);
assert.deepEqual((await listDemandEnrichQueue(env))[0].fieldsNeeded,["rate"]);
console.log("OK: authenticated scheduled ack checks published timestamps and requested scope");
const seed=(await listDemandEnrichQueue(env))[0];
store.set(DEMAND_INDEX_KEY,Array.from({length:400},(_,i)=>({...seed,domain:"old"+i+".example",
 lastRequestedAt:new Date(Date.now()-(i<115?49:47)*3600000).toISOString()})));
assert.equal((await listDemandEnrichQueue(env,400,true)).length,285);
await enqueueDemandEnrich(env,{...opts,domain:"new.example"});
assert.equal(store.get(DEMAND_INDEX_KEY).length,286);
assert.equal(store.get(DEMAND_INDEX_KEY).filter(t=>t.domain.startsWith("old")).length,285);
console.log("OK: full index releases 115 expired slots, retains 285 active requests and accepts one new submission");
