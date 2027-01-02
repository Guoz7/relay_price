let memory = "";
let last = "";

export function trafficHeaders(): Record<string,string> {
  try {
    if (navigator.doNotTrack === "1" || !window.isSecureContext) return {};
    const day = Math.floor((Date.now() + 28800000) / 86400000);
    const key = "rp:daily-visitor";
    let value = memory;
    try { value = localStorage.getItem(key) || memory; } catch { /* memory only */ }
    const [stamp, id = ""] = value.split(":");
    if (stamp === String(day) && /^[a-f0-9]{32}$/.test(id || "")) return {"X-RP-Visitor": id};
    const fresh = crypto.randomUUID().replaceAll("-", "");
    memory = day + ":" + fresh;
    try { localStorage.setItem(key, memory); } catch { /* memory only */ }
    return {"X-RP-Visitor": fresh};
  } catch { return {}; }
}

function source() {
  if (last) return "internal";
  if (!document.referrer) return "direct";
  try {
    const host = new URL(document.referrer).hostname;
    if (host === location.hostname) return "internal";
    return ["google.com","baidu.com","bing.com","github.com","linux.do","v2ex.com","t.co","x.com","bilibili.com","zhihu.com"]
      .find(d => host === d || host.endsWith("." + d)) || "external";
  } catch { return "external"; }
}

export function recordView(path: string) {
  const normalized = path.replace(/\/+$/, "") || "/";
  if (normalized === last) return;
  const ref = source();
  last = normalized;
  const headers = trafficHeaders();
  if (!headers["X-RP-Visitor"]) return;
  const part = normalized.split("/")[1] || "home";
  const page = /^(home|api|models|site|market|compare|setup|playground|verify|vault|free|guides|leaderboard|admin)$/.test(part) ? part : "other";
  void fetch("/api/v1/traffic/view", {
    method: "POST", headers: {...headers, "X-RP-Page": page, "X-RP-Source": ref},
    keepalive: true, credentials: "omit", referrerPolicy: "origin",
  }).catch(() => {});
}
