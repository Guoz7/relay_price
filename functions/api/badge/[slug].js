/**
 * Live Edge SVG Monitor Badge API (Cloudflare Pages Function: GET /api/badge/<domain>.svg?mode=status|price|probe).
 *
 * Allows station owners & community authors to embed real-time status, official-discount reference, or
 * verification status badges in GitHub READMEs, docs, and homepages with zero external DB dependencies.
 */

let _stIdx = null;
let _stAt = 0;
let _s0Idx = null;
let _s0At = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

const COLORS = {
  ok: "#059669",
  info: "#0284c7",
  warn: "#d97706",
  danger: "#dc2626",
  slate: "#475569",
  left: "#1e293b",
};

const VER_MAP = {
  authentic: ["验真通过", COLORS.ok],
  verified_live: ["实测可用", COLORS.ok],
  suspect: ["存在疑点", COLORS.warn],
  downgraded: ["疑似降智/缩水", COLORS.danger],
  fake: ["核实造假/异常", COLORS.danger],
};

function escXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function approxTextWidth(str) {
  let w = 0;
  for (const ch of String(str || "")) {
    w += ch.charCodeAt(0) > 127 ? 12.2 : 6.9;
  }
  return Math.ceil(w);
}

export function renderBadgeSvg(leftLabel, rightLabel, rightColor = COLORS.info) {
  const left = String(leftLabel || "agentied.work").slice(0, 48);
  const right = String(rightLabel || "—").slice(0, 56);
  const color = /^#[0-9a-fA-F]{6}$/.test(String(rightColor || "")) ? rightColor : COLORS.slate;
  const lw = Math.max(76, approxTextWidth(left) + 18);
  const rw = Math.max(66, approxTextWidth(right) + 18);
  const totalW = lw + rw;
  const h = 22;
  const lx = Math.round(lw / 2);
  const rx = lw + Math.round(rw / 2);
  const title = `${left}: ${right}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${h}" viewBox="0 0 ${totalW} ${h}" role="img" aria-label="${escXml(title)}">
<title>${escXml(title)}</title>
<linearGradient id="bg" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="cp"><rect width="${totalW}" height="${h}" rx="4" fill="#fff"/></clipPath>
<g clip-path="url(#cp)">
  <rect width="${lw}" height="${h}" fill="${COLORS.left}"/>
  <rect x="${lw}" width="${rw}" height="${h}" fill="${color}"/>
  <rect width="${totalW}" height="${h}" fill="url(#bg)"/>
</g>
<g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="600">
  <text x="${lx}" y="15.5" fill="#000" fill-opacity=".28">${escXml(left)}</text>
  <text x="${lx}" y="14.5">${escXml(left)}</text>
  <text x="${rx}" y="15.5" fill="#000" fill-opacity=".28">${escXml(right)}</text>
  <text x="${rx}" y="14.5">${escXml(right)}</text>
</g>
</svg>`;
}

export function normalizeBadgeDomain(slug) {
  const raw = Array.isArray(slug) ? slug.join("/") : String(slug || "");
  const clean = raw.trim().toLowerCase().replace(/\.svg$/i, "").replace(/\.$/, "");
  if (!clean || clean.length > 253 || !clean.includes(".") || !/^[a-z0-9.-]+$/.test(clean)) return null;
  if (clean.split(".").some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return null;
  return clean;
}

export function resolveBadgeData(dom, mode, stIdx, s0Idx, crowdSamples = 0) {
  const m = ["status", "price", "probe"].includes(mode) ? mode : "status";
  const rows = stIdx && Array.isArray(stIdx.rows) ? stIdx.rows : [];
  const row = rows.find((r) => r && String(r.d || "").toLowerCase() === dom) || null;
  const s0 = s0Idx && s0Idx.stations ? s0Idx.stations[dom] : null;

  if (m === "price") {
    const left = "agentied.work · 官价参考";
    if (!row) {
      return s0
        ? { left, right: "Stage 0 · 未公开报价", color: COLORS.slate }
        : { left, right: "暂未收录", color: COLORS.slate };
    }
    const off = typeof row.off === "number" ? row.off : null;
    const tp = typeof row.tp === "number" ? ` · ¥${row.tp}/$1` : "";
    if (off == null) return { left, right: `已收录${tp || " · 暂无基线"}`, color: COLORS.slate };
    if (off < 10) return { left, right: `不到官网 1 折${tp}`, color: COLORS.ok };
    if (off < 60) return { left, right: `约官网 ${(off / 10).toFixed(1)} 折${tp}`, color: COLORS.ok };
    if (off < 95) return { left, right: `约官网 ${(off / 10).toFixed(1)} 折${tp}`, color: COLORS.info };
    if (off <= 105) return { left, right: `约等于官网价${tp}`, color: COLORS.slate };
    return { left, right: `高于官网 ${(off / 100).toFixed(1)}×${tp}`, color: COLORS.warn };
  }

  if (m === "probe") {
    const left = "agentied.work · 真伪验真";
    const ver = row ? row.ver : (Array.isArray(s0 && s0[6]) ? s0[6][0] : null);
    if (ver && VER_MAP[ver]) {
      const [lbl, col] = VER_MAP[ver];
      const suffix = crowdSamples > 0 ? ` · 众测 ${crowdSamples} 次` : "";
      return { left, right: `${lbl}${suffix}`, color: col };
    }
    if (crowdSamples > 0) {
      return { left, right: `社区众测 ${crowdSamples} 次`, color: COLORS.info };
    }
    if (row || s0) {
      return { left, right: "待众测 / 供Key点亮", color: COLORS.slate };
    }
    return { left, right: "暂未收录", color: COLORS.slate };
  }

  // Default: mode === "status"
  const left = "agentied.work · 档案状态";
  if (row) {
    const g = String(row.g || "B");
    const sc = typeof row.sc === "number" ? Math.round(row.sc) : null;
    const up = typeof row.up === "number" ? ` · 在线 ${Math.round(row.up)}%` : "";
    const right = `${g} 级${sc != null ? ` ${sc} 分` : ""}${up}`;
    const col = (g === "S" || g === "A") ? COLORS.ok : (g === "B" ? COLORS.info : (g === "C" ? COLORS.warn : COLORS.danger));
    return { left, right, color: col };
  }
  if (s0) {
    const gwOk = Boolean(s0[3]);
    return {
      left,
      right: gwOk ? "Stage 0 · 网关存活" : "Stage 0 · 仅建档",
      color: gwOk ? COLORS.info : COLORS.warn,
    };
  }
  return { left, right: "暂未收录 · 申请收录", color: COLORS.slate };
}

async function loadJsonCached(context, path, kind) {
  const now = Date.now();
  if (kind === "st" && _stIdx && now - _stAt < CACHE_TTL_MS) return _stIdx;
  if (kind === "s0" && _s0Idx && now - _s0At < CACHE_TTL_MS) return _s0Idx;
  if (!context.env || !context.env.ASSETS || typeof context.env.ASSETS.fetch !== "function") return null;
  try {
    const url = new URL(path, context.request.url);
    const res = await context.env.ASSETS.fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (kind === "st") { _stIdx = data; _stAt = now; }
    else { _s0Idx = data; _s0At = now; }
    return data;
  } catch {
    return null;
  }
}

export async function onRequestGet(context) {
  const dom = normalizeBadgeDomain(context.params && context.params.slug);
  const url = new URL(context.request.url);
  const mode = String(url.searchParams.get("mode") || "status").trim().toLowerCase();
  if (!dom) {
    const svg = renderBadgeSvg("agentied.work", "无效域名", COLORS.slate);
    return new Response(svg, {
      status: 400,
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "public, max-age=60",
        "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  const [stIdx, s0Idx] = await Promise.all([
    loadJsonCached(context, "/station-index.json", "st"),
    loadJsonCached(context, "/stage0-index.json", "s0"),
  ]);
  let crowdSamples = 0;
  if (mode === "probe" && context.env && context.env.TELEMETRY_KV && typeof context.env.TELEMETRY_KV.get === "function") {
    try {
      const raw = await context.env.TELEMETRY_KV.get(`st:${dom}`);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.records)) crowdSamples = parsed.records.length;
    } catch {}
  }
  const { left, right, color } = resolveBadgeData(dom, mode, stIdx, s0Idx, crowdSamples);
  const svg = renderBadgeSvg(left, right, color);
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=1800",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
