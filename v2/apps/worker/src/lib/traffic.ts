import type { Env } from "../env.js";

export async function saveTraffic(env: Env, req: Request, event: "view" | "signup") {
  const url = new URL(req.url);
  const visitor = req.headers.get("x-rp-visitor") || "";
  if (req.headers.get("origin") !== url.origin || req.headers.get("dnt") === "1" ||
      !/^[a-f0-9]{32}$/.test(visitor)) return false;
  const page = event === "view" ? req.headers.get("x-rp-page") || "" : "signup";
  const source = event === "view" ? req.headers.get("x-rp-source") || "" : "internal";
  if (!/^(home|api|models|site|market|compare|setup|playground|verify|vault|free|guides|leaderboard|admin|other|signup)$/.test(page) ||
      !["direct","internal","external","google.com","baidu.com","bing.com","github.com","linux.do","v2ex.com","t.co","x.com","bilibili.com","zhihu.com"].includes(source)) return false;
  const prod = ["agentied.work","www.agentied.work"].includes(url.hostname) ? 1 : 0;
  await env.DB.prepare("INSERT INTO web_traffic(production,visitor,event,page,source) VALUES(?,?,?,?,?)")
    .bind(prod, visitor, event, page, source).run();
  return true;
}
