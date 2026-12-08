import { fmtDiscountZh, fmtMoney } from "@relay/shared";
import type { Env } from "./env.js";
import {
  createSessionCookieHeader,
  isScraperUserAgent,
  isSearchEngineBot,
  maskDomain,
  resolveDomainParam,
} from "./lib/shield.js";

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface SeoMeta {
  title: string;
  description: string;
  canonical: string;
  jsonLd?: Record<string, unknown>;
}

async function resolveSeoMeta(url: URL, env: Env): Promise<SeoMeta> {
  const origin = env.SITE_ORIGIN || url.origin;
  const siteName = env.SITE_NAME || "RelayPrice · AI 中转比价与稳定性监测";
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path.startsWith("/s/")) {
    const rawParam = path.slice(3).split("/")[0] || "";
    const realDom = await resolveDomainParam(rawParam, env);
    if (realDom) {
      const st = await env.DB.prepare(
        "SELECT name, grade, score, uptime_30d, off_pct, model_count FROM stations WHERE domain = ? LIMIT 1",
      )
        .bind(realDom)
        .first<{ name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number }>();
      if (st) {
        const masked = maskDomain(realDom);
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${masked}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: `${origin}/s/${encodeURIComponent(rawParam)}`,
        };
      }
    }
  }

  if (path.startsWith("/site/")) {
    const dom = decodeURIComponent(path.slice(6).split("/")[0] || "").toLowerCase();
    if (dom) {
      const st = await env.DB.prepare(
        "SELECT name, grade, score, uptime_30d, off_pct, model_count FROM stations WHERE domain = ? LIMIT 1",
      )
        .bind(dom)
        .first<{ name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number }>();
      if (st) {
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${dom}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: `${origin}/site/${encodeURIComponent(dom)}`,
          jsonLd: {
            "@context": "https://schema.org",
            "@type": "WebApplication",
            name: st.name,
            url: `https://${dom}`,
            description: `${up}，${disc}`,
          },
        };
      }
    }
  }

  if (path.startsWith("/model/")) {
    const slug = decodeURIComponent(path.slice(7).split("/")[0] || "").toLowerCase();
    if (slug) {
      const m = await env.DB.prepare(
        "SELECT canonical, display_name, station_count, median_monthly_cny, cheapest_monthly_cny FROM models WHERE slug = ? LIMIT 1",
      )
        .bind(slug)
        .first<{ canonical: string; display_name: string; station_count: number; median_monthly_cny: number | null; cheapest_monthly_cny: number | null }>();
      if (m) {
        return {
          title: `${m.display_name} (${m.canonical}) 全网中转站实时比价 · ${siteName}`,
          description: `实时对比 ${m.station_count} 家在售站点，全网中位月费 ${fmtMoney(m.median_monthly_cny)}/月，支持按稳定性、预算与实测状态筛选。`,
          canonical: `${origin}/model/${encodeURIComponent(slug)}`,
        };
      }
    }
  }

  if (path === "/verify") {
    return {
      title: `一键测 Key 验真与站内实战舱 · ${siteName}`,
      description: "安全检测任意中转站 API Key 的真实响应速度与模型可用性，内置站内开窗监控与本地加密 Key 仓库。",
      canonical: `${origin}/verify`,
    };
  }
  if (path === "/changes" || path === "/trust") {
    return {
      title: `调价动态与避坑红黑榜 · ${siteName}`,
      description: "实时追踪 AI 中转站降价、涨价异动、实测通过名单、疑似降智隔离与 0 元免费试用。",
      canonical: `${origin}${path}`,
    };
  }

  return {
    title: `${siteName} — 一眼看清稳不稳、便不便宜`,
    description: "实时监测 5,000+ 家 AI API 中转站价格与 30 天在线稳定性，按月费用直算对比 Claude / GPT / DeepSeek / Gemini，内置站内开窗试用与测 Key 验真。",
    canonical: `${origin}/`,
  };
}

/**
 * Serves React SPA `index.html` from Workers Static Assets with dynamic Edge SEO tags injected.
 */
export async function serveSpaWithSeo(req: Request, env: Env): Promise<Response> {
  const ua = req.headers.get("user-agent");
  if (isScraperUserAgent(ua)) {
    return new Response(
      JSON.stringify({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取页面" }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const url = new URL(req.url);
  const indexReq = new Request(new URL("/index.html", url.origin), { method: "GET" });
  const assetResp = await env.ASSETS.fetch(indexReq);
  if (!assetResp.ok) {
    return new Response("Frontend assets not built yet. Run `npm run build:web` inside v2/.", { status: 503 });
  }

  const html = await assetResp.text();
  const seo = await resolveSeoMeta(url, env);
  const ldTag = seo.jsonLd ? `<script type="application/ld+json">${JSON.stringify(seo.jsonLd)}</script>` : "";
  const injected = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escHtml(seo.title)}</title>`)
    .replace(
      /<meta name="description" content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${escHtml(seo.description)}" /><link rel="canonical" href="${escHtml(seo.canonical)}" />${ldTag}`,
    );

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  if (isSearchEngineBot(ua)) {
    headers.set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=1800");
  } else {
    headers.set("Cache-Control", "private, no-store");
    headers.append("Set-Cookie", await createSessionCookieHeader(req, env));
  }

  return new Response(injected, {
    status: 200,
    headers,
  });
}
