/**
 * Stateless Live Relay Station Analyzer API (Cloudflare Pages Function: /api/analyze).
 *
 * Security & privacy guarantees:
 * - Zero API keys accepted or stored; strictly read-only public `/api/status` + `/api/pricing` inspection.
 * - Strict HTTPS + public hostname SSRF guard matching functions/api/verify.js: blocks loopback, RFC1918,
 *   link-local, IP literals (dotted, integer, octal, hex, IPv6), userinfo, wildcard-DNS rebinding hosts
 *   and any non-443 port.
 * - Upstream fetches use `redirect: "manual"` (Cloudflare Workers compatible), permitting at most one
 *   SSRF-validated public HTTPS redirect hop, with strict timeouts and bounded byte caps.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};

const MAX_REQUEST_BYTES = 4096;
const MAX_STATUS_BYTES = 131072; // 128 KB
const MAX_PRICING_BYTES = 1048576; // 1 MB
const STATUS_TIMEOUT_MS = 9000;
const PRICING_TIMEOUT_MS = 11000;
const USD_CNY_RATE = 7.25;
const PLACEHOLDER_RATIO = 37.5;

const BLOCKED_SUFFIXES = [
  ".local", ".localhost", ".internal", ".intranet", ".lan", ".home", ".corp", ".localdomain", ".home.arpa",
  ".nip.io", ".sslip.io", ".xip.io", ".localtest.me", ".lvh.me",
];
const BLOCKED_HOSTS = ["localhost", "metadata.google.internal", "nip.io", "sslip.io", "localtest.me", "lvh.me"];

// Synced with tools/psl.py SHARED_HOST_SUFFIXES
export const SHARED_HOST_SUFFIXES = [
  "pages.dev", "workers.dev", "vercel.app", "netlify.app", "github.io", "gitlab.io", "hf.space", "zeabur.app",
  "onrender.com", "railway.app", "up.railway.app", "fly.dev", "herokuapp.com", "azurewebsites.net", "appspot.com",
  "web.app", "firebaseapp.com", "trycloudflare.com", "ngrok-free.app", "ngrok.io", "duckdns.org", "ddns.net",
  "hopto.org", "sytes.net", "serveo.net", "cloudns.ch", "cloudns.org", "cloudns.be", "cloudns.asia", "cloudns.nz",
  "nyc.mn", "hidns.co", "dynv6.net", "is-a.dev", "js.org", "deno.dev", "replit.dev", "repl.co", "clawcloudrun.com",
  "koyeb.app", "glitch.me", "pythonanywhere.com", "streamlit.app", "dedyn.io",
];

export const FLAGSHIP_MODELS = [
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "deepseek-v4.1-flash",
  "gemini-4-carbon",
];

// Official USD / 1M input baselines synced with data/model-specs.json
export const OFFICIAL_IN_USD = {
  "claude-sonnet-5-5": 2.0,
  "claude-opus-5-5": 4.0,
  "claude-haiku-5-5": 0.1,
  "claude-fable-5-2": 8.0,
  "gpt-6-astra": 10.0,
  "gpt-6.1-sol": 2.0,
  "gpt-5.4": 2.5,
  "deepseek-v4.1-flash": 0.5,
  "gemini-4-carbon": 2.0,
  "gemini-3.8-flash": 0.75,
};

const NOUSE_RE = /(?:禁止使用|禁用|勿用|不要用|请勿使用|停用|已下线|废弃|内部使用|仅限内部)/;
const WELFARE_RE = /(?:公益|福利|免费|白嫖|体验|试用|测试|(?<![a-z])(?:free|test)(?![a-z]))/i;
const CAVEAT_RULES = [
  [/(?:kiro|krio)/i, "自称Kiro"],
  [/cursor/i, "自称Cursor"],
  [/(?:逆向|反代|反重力|antigravity|reverse)/i, "自称逆向/反代"],
  [/(?:特惠|特价|特供|限时|促销|超低价|低价|跑量|混池|活动|秒杀|(?<![a-z])promo(?![a-z]))/i, "特惠/限时分组"],
];

const EP_CODES = {
  anthropic: "a",
  openai: "o",
  "openai-response": "r",
  gemini: "g",
  image: "i",
  video: "v",
  embeddings: "e",
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function num(v) {
  if (typeof v === "boolean" || v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function roundSig(v, sig = 3) {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const f = Number(v.toPrecision(sig));
  return Number.isInteger(f) && Math.abs(f) < 1e15 ? f : f;
}

// ------------------------------------------------------------------ security & PSL guards

export function isBlockedHost(hostname) {
  const h = String(hostname || "").toLowerCase().trim().replace(/\.$/, "");
  if (!h || h.length > 253) return true;
  if (/[\[\]:]/.test(h)) return true;
  if (!/^[a-z0-9.-]+$/.test(h)) return true;
  const labels = h.split(".");
  if (labels.length < 2) return true;
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return true;
  if (BLOCKED_HOSTS.includes(h) || BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) return true;
  const tld = labels[labels.length - 1];
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(tld)) return true;
  if (labels.every((l) => /^(?:\d+|0x[0-9a-f]*)$/.test(l))) return true;
  return false;
}

export function normalizeBaseUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 300 || /\s/.test(s)) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (hasScheme && !/^https:\/\//i.test(s)) return null;
  let u;
  try {
    u = new URL(hasScheme ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  if (isBlockedHost(u.hostname)) return null;
  let path = u.pathname.replace(/\/+$/, "");
  path = path.replace(/\/api\/(?:status|pricing)$/i, "");
  path = path.replace(/\/v1\/(?:messages|chat\/completions|responses|models)$/i, "");
  path = path.replace(/\/v1beta(?:\/models(?:\/[^/]*)?)?$/i, "");
  path = path.replace(/\/v1$/i, "");
  if (!/^[A-Za-z0-9._~\/%-]*$/.test(path)) return null;
  return `https://${u.hostname.toLowerCase()}${path}`;
}

export function sharedHostOf(hostname) {
  const d = String(hostname || "").toLowerCase().trim().replace(/\.$/, "");
  let best = null;
  for (const s of SHARED_HOST_SUFFIXES) {
    if (d.endsWith("." + s) && (best === null || s.length > best.length)) best = s;
  }
  return best;
}

// ------------------------------------------------------------------ adapters & pricing math

export function parseBillingExpr(expr) {
  if (typeof expr !== "string" || !expr.trim()) return null;
  const fixedM = /fixed\(\s*([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)\s*\)/.exec(expr);
  if (fixedM) return { kind: "call", call_usd: Number(fixedM[1]) };
  const terms = {};
  const re = /\b([a-z][a-z0-9_]*)\s*\*\s*([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/g;
  let m;
  while ((m = re.exec(expr)) !== null) {
    if (!(m[1] in terms)) terms[m[1]] = Number(m[2]);
  }
  if (terms.p == null && terms.c == null) return null;
  return {
    kind: "token",
    in_usd: terms.p ?? null,
    out_usd: terms.c ?? null,
    cache_usd: terms.cr ?? null,
  };
}

export function adaptPricing(j) {
  if (!j || typeof j !== "object") return null;
  // 1. Standard or nested New API
  let cur = j;
  if (cur.data && typeof cur.data === "object" && !Array.isArray(cur.data) && Array.isArray(cur.data.data)) {
    cur = cur.data;
  }
  if (Array.isArray(cur.data) && (!cur.data.length || (cur.data[0] && typeof cur.data[0] === "object" && "model_name" in cur.data[0]))) {
    return {
      adapter: "new-api",
      data: cur.data,
      group_ratio: (cur.group_ratio && typeof cur.group_ratio === "object") ? cur.group_ratio : {},
      usable_group: (cur.usable_group && typeof cur.usable_group === "object") ? cur.usable_group : {},
      status_override: null,
    };
  }
  const d = cur.data;
  if (!d || typeof d !== "object") return null;

  // 2. VoAPI
  if (Array.isArray(d.model_info) && d.group_info && typeof d.group_info === "object") {
    const gr = {};
    const ug = {};
    for (const [g, v] of Object.entries(d.group_info)) {
      if (!v || typeof v !== "object") continue;
      const r = num(v.GroupRatio);
      if (r != null) gr[g] = r;
      ug[g] = String(v.DisplayName || g) + (v.Description ? `：${v.Description}` : "");
    }
    const rows = [];
    for (const item of d.model_info) {
      if (!item || !item.model_name || !item.price_info || typeof item.price_info !== "object") continue;
      const gp = {};
      for (const [g, per] of Object.entries(item.price_info)) {
        const e = per && typeof per === "object" ? per.default : null;
        if (!e || typeof e !== "object") continue;
        const ratio = num(e.model_ratio);
        const price = num(e.model_price);
        if (ratio && ratio > 0) {
          gp[g] = {
            type: 0,
            price: ratio,
            group_ratio: gr[g] ?? 1.0,
            completion_ratio: num(e.model_completion_ratio) || 1.0,
          };
        } else if (price && price > 0) {
          gp[g] = { type: 1, price, group_ratio: gr[g] ?? 1.0 };
        }
      }
      if (Object.keys(gp).length) {
        rows.push({ model_name: String(item.model_name), quota_type: 0, enable_groups: Object.keys(gp), group_price: gp });
      }
    }
    return { adapter: "voapi", data: rows, group_ratio: gr, usable_group: ug, status_override: null };
  }

  // 3. Legacy One-API ratio maps
  if (d.ModelRatio && typeof d.ModelRatio === "object") {
    const mr = d.ModelRatio;
    const cr = (d.CompletionRatio && typeof d.CompletionRatio === "object") ? d.CompletionRatio : {};
    const fixed = (d.ModelFixedPrice && typeof d.ModelFixedPrice === "object") ? d.ModelFixedPrice : {};
    const gr = {};
    for (const [k, v] of Object.entries(d.GroupRatio || {})) {
      const n = num(v);
      if (n != null) gr[k] = n;
    }
    const groups = Object.keys(gr).length ? Object.keys(gr) : ["default"];
    const names = Array.isArray(d.Models) ? d.Models : Array.from(new Set([...Object.keys(mr), ...Object.keys(fixed)]));
    const rows = [];
    for (const name of names) {
      const n = String(name);
      const fp = num(fixed[n]);
      const r = num(mr[n]);
      if (fp != null && fp > 0) {
        rows.push({ model_name: n, quota_type: 1, model_price: fp, enable_groups: groups });
      } else if (r != null) {
        rows.push({ model_name: n, quota_type: 0, model_ratio: r, completion_ratio: num(cr[n]) || 1.0, enable_groups: groups });
      }
    }
    return { adapter: "one-api-legacy", data: rows, group_ratio: Object.keys(gr).length ? gr : { default: 1 }, usable_group: {}, status_override: null };
  }

  // 4. Public schema
  if (Array.isArray(d.models) && d.price_unit === "per_1m_tokens") {
    const curCode = String(d.currency || "").toUpperCase();
    if (curCode !== "USD" && curCode !== "CNY") return null;
    const byModel = {};
    for (const m of d.models) {
      if (!m || m.enabled === false) continue;
      const ip = num(m.input_price);
      const op = num(m.output_price);
      if (!m.model_name || ip == null || ip <= 0) continue;
      const g = String(m.group_name || "default");
      const name = String(m.model_name);
      if (!byModel[name]) byModel[name] = { model_name: name, quota_type: 0, group_price: {}, enable_groups: [] };
      byModel[name].group_price[g] = { type: 0, price: ip / 2.0, group_ratio: 1.0, completion_ratio: op != null ? op / ip : 1.0 };
      byModel[name].enable_groups.push(g);
    }
    return {
      adapter: `public-schema-${curCode.toLowerCase()}`,
      data: Object.values(byModel),
      group_ratio: {},
      usable_group: {},
      status_override: curCode === "CNY" ? { price: 1.0 } : null,
    };
  }

  // 5. Sub2API /api/v1/model-plaza (Schema B nested groups[].models & Schema A top-level models[])
  if (Array.isArray(d.groups) && d.groups.some((g) => g && Array.isArray(g.models) && g.models.length)) {
    const gr = {};
    const ug = {};
    const byModel = {};
    for (const g of d.groups) {
      if (!g || typeof g !== "object") continue;
      const gname = String(g.name || g.id || "default").trim() || "default";
      const mult = num(g.rate_multiplier);
      const r = mult != null && mult >= 0 ? mult : 1.0;
      gr[gname] = r;
      ug[gname] = String(g.description || "").trim();
      for (const m of g.models || []) {
        if (!m || typeof m !== "object") continue;
        const name = String(m.name || m.model_id || "").trim();
        const pr = m.pricing && typeof m.pricing === "object" ? m.pricing : null;
        if (!name || !pr) continue;
        const mode = String(pr.billing_mode || "token").toLowerCase();
        const ipTok = num(pr.input_price);
        const opTok = num(pr.output_price);
        const crTok = num(pr.cache_read_price);
        const reqP = num(pr.per_request_price);
        const imgOut = num(pr.image_output_price);
        let entry = null;
        if (mode === "token" && ipTok != null && ipTok > 0) {
          const inUsd = ipTok * 1e6;
          const outUsd = opTok != null && opTok >= 0 ? opTok * 1e6 : inUsd;
          entry = {
            type: 0,
            price: inUsd / 2.0,
            group_ratio: r,
            completion_ratio: inUsd > 0 ? outUsd / inUsd : 1.0,
            ...(crTok != null && crTok >= 0 && inUsd > 0 ? { cache_hits_ratio: (crTok * 1e6) / inUsd } : {}),
          };
        } else {
          const callP = reqP != null && reqP > 0 ? reqP : imgOut;
          if (callP != null && callP > 0) entry = { type: 1, price: callP, group_ratio: r };
        }
        if (!entry) continue;
        if (!byModel[name]) byModel[name] = { model_name: name, quota_type: entry.type, enable_groups: [], group_price: {} };
        if (!byModel[name].group_price[gname]) byModel[name].enable_groups.push(gname);
        byModel[name].group_price[gname] = entry;
      }
    }
    const rows = Object.values(byModel);
    if (rows.length) {
      return { adapter: "sub2api", data: rows, group_ratio: gr, usable_group: ug, status_override: { system_name: "Sub2API" } };
    }
  }
  if (Array.isArray(d.groups) && Array.isArray(d.models) && d.models.some((m) => m && "model_id" in m)) {
    const gr = {};
    const ug = {};
    const idToGroup = {};
    for (const g of d.groups) {
      if (!g || typeof g !== "object") continue;
      const name = String(g.name || g.id || "").trim();
      if (!name) continue;
      if (g.id != null) idToGroup[g.id] = name;
      const mult = num(g.rate_multiplier);
      gr[name] = mult != null && mult >= 0 ? mult : 1.0;
      if (g.description) ug[name] = String(g.description).trim();
    }
    const byModel = {};
    for (const m of d.models) {
      if (!m || typeof m !== "object") continue;
      const st = String(m.status || "active").toLowerCase();
      if (st && st !== "active" && st !== "enabled") continue;
      const name = String(m.model_id || m.display_name || "").trim();
      if (!name) continue;
      const g = String(m.group_name || idToGroup[m.group_id] || "default").trim() || "default";
      const mult = gr[g] ?? 1.0;
      const ptype = String(m.pricing_type || "token").toLowerCase();
      const ip = num(m.input_price);
      const op = num(m.output_price);
      const cr = num(m.cache_read_price);
      const reqP = num(m.request_price);
      const imgP = num(m.image_price);
      let entry = null;
      if (ptype === "token" && ip != null && ip > 0) {
        entry = {
          type: 0,
          price: ip / 2.0,
          group_ratio: mult,
          completion_ratio: op != null && op >= 0 ? op / ip : 1.0,
          ...(cr != null && cr >= 0 ? { cache_hits_ratio: cr / ip } : {}),
        };
      } else {
        const callP = reqP != null && reqP > 0 ? reqP : imgP;
        if (callP != null && callP > 0) entry = { type: 1, price: callP, group_ratio: mult };
      }
      if (!entry) continue;
      if (!(g in gr)) gr[g] = mult;
      if (!(g in ug)) ug[g] = "";
      if (!byModel[name]) {
        byModel[name] = { model_name: name, quota_type: entry.type, enable_groups: [], group_price: {} };
      }
      if (!byModel[name].group_price[g]) byModel[name].enable_groups.push(g);
      byModel[name].group_price[g] = entry;
    }
    const rows = Object.values(byModel);
    if (rows.length) {
      const curCode = String((d.config && d.config.default_currency) || "USD").toUpperCase();
      return {
        adapter: "sub2api",
        data: rows,
        group_ratio: gr,
        usable_group: ug,
        status_override: { system_name: "Sub2API", quota_display_type: curCode },
      };
    }
  }
  return null;
}

export function canonicalModel(name) {
  let s = String(name || "").toLowerCase().trim();
  s = s.replace(/^models\//, "");
  if (s.includes("/")) s = s.split("/").pop();
  s = s.replace(/^(?:us\.|eu\.|ap\.)?anthropic\./, "");
  s = s.replace(/-202\d{5}$/, "").replace(/-202\d-\d{2}-\d{2}$/, "");
  if (s === "claude-sonnet-5.5" || s === "claude-5.5-sonnet") return "claude-sonnet-5-5";
  if (s === "claude-opus-5.5" || s === "claude-5.5-opus") return "claude-opus-5-5";
  if (s === "claude-haiku-5.5") return "claude-haiku-5-5";
  if (s === "claude-fable-5.2") return "claude-fable-5-2";
  if (s === "deepseek-v4-1-flash") return "deepseek-v4.1-flash";
  return s;
}

function topupMode(price, fx) {
  if (price == null || price <= 0) return "unknown";
  const ref = (fx != null && fx >= 4 && fx <= 12) ? fx : USD_CNY_RATE;
  if (price <= ref * 0.45) return "discount";
  if (price >= ref * 0.85 && price <= ref * 1.15) return "fx";
  return "custom";
}

function fmtDiscount(offPct) {
  if (typeof offPct !== "number" || !Number.isFinite(offPct) || offPct <= 0) return "暂无官方对照折率";
  if (offPct < 10) return "不到官网 1 折";
  if (offPct < 95) return `约官网 ${(offPct / 10).toFixed(1)} 折`;
  if (offPct <= 105) return "约等于官网价";
  return `约为官网 ${(offPct / 100).toFixed(2)} 倍`;
}

function trimmedGeomean(vals) {
  const xs = vals.filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!xs.length) return null;
  const k = Math.floor(xs.length * 0.1);
  const slice = k && xs.length - 2 * k >= 1 ? xs.slice(k, xs.length - k) : xs;
  const avgLog = slice.reduce((a, b) => a + Math.log(b), 0) / slice.length;
  return Math.exp(avgLog);
}

function groupCaveats(name, desc) {
  const txt = `${name || ""} ${desc || ""}`;
  const out = [];
  for (const [re, label] of CAVEAT_RULES) {
    if (re.test(txt)) out.push(label);
  }
  return out;
}

function detectCherryPreset(chats) {
  if (!Array.isArray(chats)) return false;
  return chats.some((item) => {
    const s = JSON.stringify(item || "").toLowerCase();
    return s.includes("cherry") || s.includes("cherrystudio");
  });
}

// ------------------------------------------------------------------ pure live analysis builder

export function extractLiveAnalysis(domain, base, statusRes, pricingRes) {
  const sh = sharedHostOf(domain);
  const stRaw = (statusRes && statusRes.ok && statusRes.data && typeof statusRes.data === "object")
    ? (statusRes.data.data && typeof statusRes.data.data === "object" ? statusRes.data.data : statusRes.data)
    : {};
  const adapted = (pricingRes && pricingRes.ok && pricingRes.data) ? adaptPricing(pricingRes.data) : null;
  const stMerged = adapted && adapted.status_override ? { ...stRaw, ...adapted.status_override } : stRaw;

  const systemName = String(stMerged.system_name || "").trim() || domain;
  const rawPrice = num(stMerged.price);
  const topupPrice = (rawPrice != null && rawPrice >= 0.05 && rawPrice <= 20) ? rawPrice : null;
  const fx = num(stMerged.usd_exchange_rate);
  const mode = topupMode(topupPrice, fx);
  const currency = String(stMerged.quota_display_type || "").toUpperCase() || null;

  const reachable = Boolean((statusRes && statusRes.status > 0) || (pricingRes && pricingRes.status > 0));
  const pricingClosed = Boolean(pricingRes && (pricingRes.status === 401 || pricingRes.status === 403));

  const tags = [];
  if (currency === "CNY") tags.push("人民币显价");
  if (stMerged.email_verification === false) tags.push("免邮箱注册");
  if (stMerged.checkin_enabled === true || stMerged.check_in_enabled === true) tags.push("每日签到");
  if (detectCherryPreset(stMerged.chats)) tags.push("一键接 Cherry");
  if (stMerged.github_oauth === true) tags.push("GitHub 登录");
  if (stMerged.linuxdo_oauth === true) tags.push("Linux.do 登录");
  if (stMerged.telegram_oauth === true) tags.push("Telegram 登录");
  if (stMerged.web_playground === true || stMerged.chat_link) tags.push("在线对话页");

  const greens = [];
  const warns = [];

  if (sh) {
    warns.push([`使用公共托管子域（*.${sh}），建站门槛低且无法通过域名核实运营年限`, "danger"]);
  }

  if (!reachable) {
    const errText = (statusRes && statusRes.error) || (pricingRes && pricingRes.error) || "无法连接目标站点";
    warns.push([`当前无法连通目标接口：${errText}`, "danger"]);
    return {
      domain,
      base_url: base,
      display_name: domain,
      reachable: false,
      pricing_public: false,
      pricing_closed: false,
      status_http: statusRes ? statusRes.status : 0,
      pricing_http: pricingRes ? pricingRes.status : 0,
      status_ms: statusRes ? statusRes.ms : null,
      pricing_ms: pricingRes ? pricingRes.ms : null,
      shared_host: sh,
      adapter: null,
      model_count: 0,
      group_count: 0,
      caveat_groups: 0,
      caveat_labels: [],
      topup_price: null,
      topup_mode: "unknown",
      endpoints: "",
      tags,
      off_pct: null,
      discount_text: "无法获取报价",
      flagships: [],
      verdict_level: "danger",
      headline: "站点当前无法连通或拒绝访问",
      greens,
      warns,
      checked_at: new Date().toISOString(),
    };
  }

  if (statusRes && statusRes.ok && statusRes.ms != null && statusRes.ms < 1500) {
    greens.push(`公网接口响应较快（状态接口 ${statusRes.ms}ms）`);
  }

  if (!adapted) {
    if (pricingClosed) {
      warns.push([`价格接口返回 HTTP ${pricingRes.status}（需登录鉴权或受 WAF 保护），无法自动核验公开定价`, "warn"]);
    } else if (pricingRes && pricingRes.ok) {
      warns.push(["站点返回的 /api/pricing 格式与主流 New API / VoAPI 不同，暂无法自动换算公开报价", "warn"]);
    } else {
      warns.push([`价格接口不可读（HTTP ${pricingRes ? pricingRes.status : 0}），可能不是标准 New API 系中转或关闭了公开价目表`, "warn"]);
    }
    return {
      domain,
      base_url: base,
      display_name: systemName,
      reachable: true,
      pricing_public: false,
      pricing_closed: pricingClosed,
      status_http: statusRes ? statusRes.status : 0,
      pricing_http: pricingRes ? pricingRes.status : 0,
      status_ms: statusRes ? statusRes.ms : null,
      pricing_ms: pricingRes ? pricingRes.ms : null,
      shared_host: sh,
      adapter: null,
      model_count: 0,
      group_count: 0,
      caveat_groups: 0,
      caveat_labels: [],
      topup_price: topupPrice,
      topup_mode: mode,
      endpoints: "",
      tags,
      off_pct: null,
      discount_text: pricingClosed ? "未公开报价接口" : "无法自动识别价目表",
      flagships: [],
      verdict_level: sh ? "danger" : (pricingClosed ? "closed" : "warn"),
      headline: pricingClosed
        ? "站点在线但关闭了公开价格表（401/403），可直接上传 Key 实测模型"
        : "站点在线但未识别到标准公开报价表，可直接上传 Key 实测可用模型",
      greens,
      warns,
      checked_at: new Date().toISOString(),
    };
  }

  // Analyze groups
  const grMap = adapted.group_ratio || {};
  const ugMap = adapted.usable_group || {};
  const groupNames = Array.from(new Set([...Object.keys(grMap), ...Object.keys(ugMap)]));
  const selectableGroups = [];
  const caveatLabelSet = new Set();
  let caveatGroupCount = 0;
  let hasWelfare = false;
  const stdRatios = [];

  for (const g of groupNames) {
    const desc = typeof ugMap[g] === "string" ? ugMap[g] : "";
    if (NOUSE_RE.test(g) || NOUSE_RE.test(desc)) continue;
    const ratio = num(grMap[g]);
    const isWelfare = WELFARE_RE.test(g) || WELFARE_RE.test(desc) || ratio === 0;
    if (isWelfare) {
      hasWelfare = true;
      continue;
    }
    const cavs = groupCaveats(g, desc);
    if (cavs.length) {
      caveatGroupCount++;
      cavs.forEach((c) => caveatLabelSet.add(c));
    } else if (ratio != null && ratio > 0) {
      stdRatios.push(ratio);
    }
    selectableGroups.push({ name: g, ratio: ratio ?? 1.0, caveats: cavs });
  }
  if (!selectableGroups.length) selectableGroups.push({ name: "default", ratio: num(grMap.default) ?? 1.0, caveats: [] });
  if (hasWelfare) tags.push("含免费/体验组");
  else if (caveatGroupCount === 0 && selectableGroups.length > 0) tags.push("仅常规分组");

  // Analyze models & flagship CNY pricing
  const epSet = new Set();
  const modelSet = new Set();
  const stdByCanon = {};
  const cacheEligible = { total: 0, priced: 0 };

  for (const row of adapted.data) {
    if (!row || !row.model_name) continue;
    const rawName = String(row.model_name).trim();
    if (!rawName) continue;
    modelSet.add(rawName);
    const canon = canonicalModel(rawName);

    if (Array.isArray(row.supported_endpoint_types)) {
      for (const ep of row.supported_endpoint_types) {
        if (EP_CODES[ep]) epSet.add(EP_CODES[ep]);
      }
    }
    const low = rawName.toLowerCase();
    if (low.includes("claude")) epSet.add("a");
    if (low.includes("gpt-") || low.includes("deepseek")) epSet.add("o");
    if (low.includes("gemini")) epSet.add("g");
    if (low.includes("image") || low.includes("flux") || low.includes("midjourney") || low.includes("dall-e")) epSet.add("i");
    if (low.includes("video") || low.includes("sora") || low.includes("kling") || low.includes("veo")) epSet.add("v");

    const groups = Array.isArray(row.enable_groups) && row.enable_groups.length ? row.enable_groups : ["default"];
    const expr = parseBillingExpr(row.billing_expr);
    const quotaType = expr ? (expr.kind === "call" ? 1 : 0) : (num(row.quota_type) ?? 0);
    if (quotaType !== 0) continue;

    cacheEligible.total++;
    const cr = num(row.cache_ratio);
    if ((cr != null && cr > 0) || (expr && expr.cache_usd != null && expr.cache_usd > 0)) cacheEligible.priced++;

    if (topupPrice == null) continue;
    for (const g of groups) {
      const desc = typeof ugMap[g] === "string" ? ugMap[g] : "";
      if (NOUSE_RE.test(g) || NOUSE_RE.test(desc) || WELFARE_RE.test(g) || WELFARE_RE.test(desc)) continue;
      if (groupCaveats(g, desc).length) continue;

      let inUsd = null;
      let outUsd = null;
      let gRatio = num(grMap[g]) ?? 1.0;

      if (row.group_price && row.group_price[g]) {
        const gp = row.group_price[g];
        if (gp.type === 0 && num(gp.price) > 0) {
          gRatio = num(gp.group_ratio) ?? gRatio;
          inUsd = num(gp.price) * 2.0 * gRatio;
          outUsd = inUsd * (num(gp.completion_ratio) || 1.0);
        }
      } else if (expr && expr.kind === "token" && expr.in_usd != null && expr.in_usd > 0) {
        inUsd = expr.in_usd * gRatio;
        outUsd = (expr.out_usd != null ? expr.out_usd : expr.in_usd) * gRatio;
      } else {
        const mr = num(row.model_ratio);
        if (mr != null && mr > 0 && mr !== PLACEHOLDER_RATIO) {
          inUsd = mr * 2.0 * gRatio;
          outUsd = inUsd * (num(row.completion_ratio) || 1.0);
        }
      }

      if (inUsd != null && inUsd > 0 && gRatio > 0) {
        const inCny = inUsd * topupPrice;
        const outCny = (outUsd != null ? outUsd : inUsd) * topupPrice;
        if (!stdByCanon[canon] || inCny < stdByCanon[canon].in_cny) {
          stdByCanon[canon] = { in_cny: inCny, out_cny: outCny };
        }
      }
    }
  }

  const ratiosVsOfficial = [];
  for (const [canon, offUsd] of Object.entries(OFFICIAL_IN_USD)) {
    const mine = stdByCanon[canon];
    if (mine && mine.in_cny > 0) {
      ratiosVsOfficial.push((mine.in_cny / (offUsd * USD_CNY_RATE)) * 100);
    }
  }
  const offPct = trimmedGeomean(ratiosVsOfficial);
  const offPctRounded = offPct != null ? roundSig(offPct, 3) : null;
  const discountText = fmtDiscount(offPctRounded);

  const flagships = [];
  for (let i = 0; i < FLAGSHIP_MODELS.length; i++) {
    const canon = FLAGSHIP_MODELS[i];
    const mine = stdByCanon[canon];
    if (mine) flagships.push([i, roundSig(mine.in_cny, 3), roundSig(mine.out_cny, 3)]);
  }

  // Build plain-Chinese highlights & risk alerts
  greens.push(`公开在售 ${modelSet.size} 个型号（${selectableGroups.length} 个常规/可选分组）`);
  if (topupPrice != null) {
    if (mode === "discount") greens.push(`公开折价充值口径（¥${roundSig(topupPrice, 3)} / $1 额度）`);
    else if (mode === "fx") greens.push(`按汇率直充口径（¥${roundSig(topupPrice, 3)} / $1 额度）`);
    else greens.push(`公开充值比例（¥${roundSig(topupPrice, 3)} / $1 额度）`);
  } else {
    warns.push(["站点未在 /api/status 公开充值比例（price），无法换算人民币实付单价", "warn"]);
  }

  if (cacheEligible.total >= 5 && cacheEligible.priced > 0) {
    const cov = Math.round((cacheEligible.priced / cacheEligible.total) * 100);
    if (cov >= 20) greens.push(`已公开缓存读价（覆盖 ${cov}% 文本模型）`);
  }

  if (caveatGroupCount > 0) {
    warns.push([`包含 ${caveatGroupCount} 个特殊标注分组（${Array.from(caveatLabelSet).join(" / ")}），低价分组请注意稳定性与封号风险`, "warn"]);
  }
  if (stdRatios.length >= 2) {
    const mn = Math.min(...stdRatios);
    const mx = Math.max(...stdRatios);
    if (mn > 0 && mx / mn >= 2.5) {
      warns.push([`同站常规分组倍率差达 ${(mx / mn).toFixed(1)} 倍（×${roundSig(mn, 2)} ~ ×${roundSig(mx, 2)}），创建令牌前务必核对分组`, "warn"]);
    }
  }
  if (offPctRounded != null && offPctRounded < 15) {
    warns.push(["常规报价低于官网 1.5 折：建议先用小额 Key 跑一次防套壳与智商抽检再充值", "warn"]);
  }
  warns.push(["在线即时体检仅读取公开接口，未经过长期巡检与真实扣费实测；大额充值前请先上传小额 Key 实测模型", "warn"]);

  let verdictLevel = "ok";
  if (sh) verdictLevel = "danger";
  else if (topupPrice == null || caveatGroupCount > 0 || (offPctRounded != null && offPctRounded < 15)) verdictLevel = "warn";

  const headline = offPctRounded != null
    ? `实时抓取成功：在售 ${modelSet.size} 个型号，主流常规价${discountText}`
    : `实时抓取成功：在售 ${modelSet.size} 个型号，公开接口可读`;

  return {
    domain,
    base_url: base,
    display_name: systemName,
    reachable: true,
    pricing_public: true,
    pricing_closed: false,
    status_http: statusRes ? statusRes.status : 0,
    pricing_http: pricingRes ? pricingRes.status : 0,
    status_ms: statusRes ? statusRes.ms : null,
    pricing_ms: pricingRes ? pricingRes.ms : null,
    shared_host: sh,
    adapter: adapted.adapter,
    model_count: modelSet.size,
    group_count: selectableGroups.length,
    caveat_groups: caveatGroupCount,
    caveat_labels: Array.from(caveatLabelSet),
    topup_price: topupPrice,
    topup_mode: mode,
    endpoints: Array.from(epSet).join(""),
    tags: tags.slice(0, 6),
    off_pct: offPctRounded,
    discount_text: discountText,
    flagships,
    verdict_level: verdictLevel,
    headline,
    greens: greens.slice(0, 4),
    warns: warns.slice(0, 4),
    checked_at: new Date().toISOString(),
  };
}

// ------------------------------------------------------------------ network helpers

async function readBounded(resp, limit) {
  if (!resp.body || typeof resp.body.getReader !== "function") return (await resp.text()).slice(0, limit);
  const reader = resp.body.getReader();
  const chunks = [];
  let n = 0;
  while (n < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.byteLength;
  }
  try {
    await reader.cancel();
  } catch {}
  const buf = new Uint8Array(Math.min(n, limit));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.length - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.length) break;
  }
  return new TextDecoder().decode(buf);
}

async function fetchPublicJson(url, maxBytes, timeoutMs, hopsLeft = 1) {
  const t0 = Date.now();
  try {
    const resp = await fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "application/json, text/plain, */*",
        "User-Agent": "RelayPriceAnalyze/1.0 (+https://agentied.work/verify/)",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      try { if (resp.body) await resp.body.cancel(); } catch {}
      if (!loc || hopsLeft <= 0) {
        return { ok: false, status: 0, ms: Date.now() - t0, data: null, error: `目标存在 30x 跳转（HTTP ${resp.status}）` };
      }
      let nextUrl;
      try {
        nextUrl = new URL(loc, url);
      } catch {
        return { ok: false, status: 0, ms: Date.now() - t0, data: null, error: "跳转地址无效（安全策略已拦截）" };
      }
      if (!normalizeBaseUrl(nextUrl.origin)) {
        return { ok: false, status: 0, ms: Date.now() - t0, data: null, error: "目标跳转到受限地址（安全策略已拦截）" };
      }
      return fetchPublicJson(nextUrl.toString(), maxBytes, Math.max(2000, timeoutMs - (Date.now() - t0)), hopsLeft - 1);
    }
    const text = await readBounded(resp, maxBytes);
    const ms = Date.now() - t0;
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { ok: resp.ok && data !== null, status: resp.status, ms, data, error: resp.ok ? (data ? null : "响应非标准 JSON") : `HTTP ${resp.status}` };
  } catch (err) {
    const msg = String((err && err.message) || err);
    const why = /abort|timeout/i.test(msg) ? "请求超时" : msg.slice(0, 120);
    return { ok: false, status: 0, ms: Date.now() - t0, data: null, error: why };
  }
}

// ------------------------------------------------------------------ Cloudflare Pages Function handlers

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet() {
  return jsonRes({
    service: "API Price Radar — Live Relay Station Analyzer",
    docs: "https://agentied.work/verify/",
    source: "https://github.com/Guoz7/relay_price",
    privacy: "Read-only public /api/status and /api/pricing analyzer. No API key required or accepted.",
    method: "POST",
    request_schema: {
      target: "https://example-relay.com (or bare domain like example-relay.com)",
    },
  });
}

export async function onRequestPost(context) {
  let body;
  try {
    const raw = await context.request.text();
    if (raw.length > MAX_REQUEST_BYTES) return jsonRes({ error: "请求体过大" }, 413);
    body = JSON.parse(raw);
  } catch {
    return jsonRes({ error: "请求体必须是合法 JSON" }, 400);
  }
  if (!body || typeof body !== "object") return jsonRes({ error: "请求体必须是 JSON 对象" }, 400);
  const rawTarget = body.target ?? body.base_url ?? body.url ?? "";
  const base = normalizeBaseUrl(rawTarget);
  if (!base) {
    return jsonRes({ error: "请输入有效的公网 HTTPS 域名或网址（默认 443 端口；出于 SSRF 安全限制禁止内网、裸 IP 与自定义端口）" }, 400);
  }
  const domain = new URL(base).hostname.toLowerCase();
  let [statusRes, pricingRes] = await Promise.all([
    fetchPublicJson(`${base}/api/status`, MAX_STATUS_BYTES, STATUS_TIMEOUT_MS),
    fetchPublicJson(`${base}/api/pricing`, MAX_PRICING_BYTES, PRICING_TIMEOUT_MS),
  ]);
  if ((!pricingRes.ok || !adaptPricing(pricingRes.data)) && pricingRes.status === 404) {
    const [subStatus, plazaRes] = await Promise.all([
      statusRes.ok ? Promise.resolve(statusRes) : fetchPublicJson(`${base}/api/v1/settings/public`, MAX_STATUS_BYTES, STATUS_TIMEOUT_MS),
      fetchPublicJson(`${base}/api/v1/model-plaza`, MAX_PRICING_BYTES, PRICING_TIMEOUT_MS),
    ]);
    if (subStatus && subStatus.ok && subStatus.data && !statusRes.ok) {
      const sd = subStatus.data.data && typeof subStatus.data.data === "object" ? subStatus.data.data : subStatus.data;
      statusRes = {
        ...subStatus,
        data: {
          system_name: sd.site_name || "Sub2API",
          email_verification: sd.email_verify_enabled,
          turnstile_check: sd.turnstile_enabled,
          version: sd.version,
        },
      };
    }
    if (plazaRes.ok && adaptPricing(plazaRes.data)) pricingRes = plazaRes;
  }
  const analysis = extractLiveAnalysis(domain, base, statusRes, pricingRes);
  return jsonRes(analysis, 200);
}
