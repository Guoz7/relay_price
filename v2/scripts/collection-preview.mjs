// Build a standalone read-only preview from the redacted inspection report.
import {build} from "esbuild";
import {compile} from "@tailwindcss/node";
import {readFileSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
const read=p=>readFileSync(p,"utf8").replace(/^\uFEFF/,"");
const report=JSON.parse(read(process.argv[2]));
if(report.schema!=="collection_v1")throw Error("Invalid inspection report");
const base=resolve("apps/web/src");
const tw=await compile(read(base+"/index.css"),{base,onDependency(){}});
const src=["components/admin/CollectionTab","components/admin/CollectionQuality","components/ui/button","components/ui/badge"].map(f=>read(base+"/"+f+".tsx")).join(" ");
const css=tw.build([...src.split(/[\s"'<>\x60]+/),"max-w-6xl","mx-auto","p-4","bg-slate-100"]);
const out=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import Collection from './apps/web/src/components/admin/CollectionTab';createRoot(document.querySelector('main')).render(<Collection secret="" preview={${JSON.stringify(report)}}/>);`,loader:"tsx",resolveDir:process.cwd()},define:{"process.env.NODE_ENV":'"production"'},bundle:true,write:false,jsx:"automatic",minify:true});
writeFileSync(process.argv[3],`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"><title>数据采集中心 · 只读</title><style>${css}</style><body class="bg-slate-100"><main class="max-w-6xl mx-auto p-4"></main><script>${out.outputFiles[0].text.replace(/<\/script/gi,"<\\/script")}</script></body></html>`);