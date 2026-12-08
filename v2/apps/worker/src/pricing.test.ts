import { describe, expect, it } from "vitest";
import {
  blendCache,
  blendChat,
  fmtAgeShort,
  fmtDiscountZh,
  fmtMoney,
  fmtRank,
  fmtSecZh,
  fmtTenBudget,
  monthlyEstimateCny,
  savingsPct,
} from "@relay/shared";
import { isPrivateHost, timingSafeEqual, type Env } from "./env.js";
import app from "./index.js";
import {
  checkAndRecordReveal,
  createSessionCookieHeader,
  decodeGoTicket,
  decodeSiteToken,
  encodeGoTicket,
  encodeSiteToken,
  isAllowedOrigin,
  isScraperUserAgent,
  isSearchEngineBot,
  maskDomain,
  resolveDomainParam,
  verifySessionCookieFromRequest,
} from "./lib/shield.js";
import { adminRoutes, publicAdRoutes, sanitizeAdTargetUrl } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { selectFlagshipFallbacks } from "./routes/leaderboard.js";
import {
  buildBrandKeySql,
  buildMarketOrderSql,
  dedupeMarqueeStations,
  dedupeRecentDeals,
} from "./routes/market.js";
import { dedupeAndFilterPriceChanges } from "./routes/signals.js";

describe("@relay/shared pricing & consumer formatters", () => {
  it("matches canonical PricingMath formulas exactly", () => {
    expect(blendChat(2.09, 10.4)).toBeCloseTo((3 * 2.09 + 10.4) / 4, 6);
    expect(blendCache(2.09, 10.4, 0.1043)).toBeCloseTo(0.7 * 0.1043 + 0.2 * 2.09 + 0.1 * 10.4, 6);
    expect(monthlyEstimateCny(2.09, 10.4, 0.1043)).toBeCloseTo(
      3.6 * (0.5 * 2.09 + 0.5 * 0.1043) + 0.9 * 10.4,
      6,
    );
    expect(savingsPct(22, 133)).toBe(83);
  });

  it("caps non-zero savingsPct at 99% and only returns 100% when price === 0", () => {
    expect(savingsPct(0.54, 133)).toBe(99);
    expect(savingsPct(0.01, 133)).toBe(99);
    expect(savingsPct(0, 133)).toBe(100);
    expect(savingsPct(133, 133)).toBe(0);
    expect(savingsPct(200, 133)).toBe(-50);
    expect(savingsPct(null, 133)).toBeNull();
  });

  it("formats consumer-facing metrics in plain Chinese without infra jargon", () => {
    expect(fmtSecZh(1588)).toBe("1.6秒");
    expect(fmtSecZh(20)).toBe("<0.1秒");
    expect(fmtTenBudget(100)).toBe("¥10约用3天");
    expect(fmtTenBudget(5)).toBe("¥10约用2.0个月");
    expect(fmtTenBudget(0.5)).toBe("¥10约用20个月");
    expect(fmtMoney(94.61)).toBe("¥94.61");
    expect(fmtMoney(187.4)).toBe("¥187");
    expect(fmtRank(13447)).toBe("Top 1.3万");
    expect(fmtDiscountZh(32)).toBe("约官网 3.2 折");
    expect(fmtDiscountZh(110)).toBe("官网 1.1 倍");
  });

  it("labels domains over 8 years old as parent-domain mounts instead of absurd ages", () => {
    expect(fmtAgeShort(null)).toBe("新站");
    expect(fmtAgeShort(90)).toBe("3个月");
    expect(fmtAgeShort(730)).toBe("2.0年老站");
    expect(fmtAgeShort(365 * 8)).toBe("8.0年老站");
    expect(fmtAgeShort(365 * 8 + 1)).toBe("老域挂载");
    expect(fmtAgeShort(29 * 365)).toBe("老域挂载");
  });
});

describe("worker route data hygiene & ranking helpers", () => {
  it("filters empty price_changes rows and collapses conflicting same-hour multi-group deltas", () => {
    const cleaned = dedupeAndFilterPriceChanges([
      {
        id: 1,
        station_domain: "empty.com",
        station_name: "Empty",
        model_slug: "gpt-6-astra",
        model_name: "gpt-6-astra",
        change_type: "new",
        old_in_cny: null,
        new_in_cny: null,
        pct_delta: null,
        occurred_at: "2026-12-08T01:00:00Z",
      },
      {
        id: 2,
        station_domain: "zero.com",
        station_name: "Zero",
        model_slug: "gpt-6-astra",
        model_name: "gpt-6-astra",
        change_type: "up",
        old_in_cny: 0,
        new_in_cny: 0,
        pct_delta: null,
        occurred_at: "2026-12-08T01:00:00Z",
      },
      {
        id: 3,
        station_domain: "api.cocoapi.top",
        station_name: "COCO API",
        model_slug: "deepseek-v4.1-flash",
        model_name: "deepseek-v4.1-flash",
        change_type: "down",
        old_in_cny: 1.8,
        new_in_cny: 0.3,
        pct_delta: -83.3,
        occurred_at: "2026-12-08T01:15:00Z",
      },
      {
        id: 4,
        station_domain: "api.cocoapi.top",
        station_name: "COCO API",
        model_slug: "deepseek-v4.1-flash",
        model_name: "deepseek-v4.1-flash",
        change_type: "up",
        old_in_cny: 0.39,
        new_in_cny: 0.8,
        pct_delta: 105.1,
        occurred_at: "2026-12-08T01:40:00Z",
      },
      {
        id: 5,
        station_domain: "api.cocoapi.top",
        station_name: "COCO API",
        model_slug: "deepseek-v4.1-flash",
        model_name: "deepseek-v4.1-flash",
        change_type: "up",
        old_in_cny: 0.5,
        new_in_cny: 0.75,
        pct_delta: 50,
        occurred_at: "2026-12-08T03:00:00Z",
      },
      {
        id: 6,
        station_domain: "newbie.ai",
        station_name: "Newbie",
        model_slug: "claude-opus-5-5",
        model_name: "claude-opus-5-5",
        change_type: "new",
        old_in_cny: null,
        new_in_cny: 14,
        pct_delta: null,
        occurred_at: "2026-12-08T02:00:00Z",
      },
    ]);

    expect(cleaned).toHaveLength(3);
    expect(cleaned[0]?.occurred_at).toBe("2026-12-08T03:00:00Z");
    expect(cleaned[1]?.station_domain).toBe("newbie.ai");
    expect(cleaned[2]).toMatchObject({
      station_domain: "api.cocoapi.top",
      change_type: "down",
      old_in_cny: 1.095,
      new_in_cny: 0.55,
      pct_delta: -49.8,
    });
  });

  it("backfills missing leaderboard flagship quotes with priority order and rejects flat placeholders", () => {
    const fb = selectFlagshipFallbacks([
      // Broken flat placeholder on sonnet-5-5 must be ignored in favor of opus-5-5
      { station_domain: "api.tu-zi.com", model_slug: "claude-sonnet-5-5", input_cny: 2, output_cny: 2, monthly_cny: 10 },
      { station_domain: "api.tu-zi.com", model_slug: "claude-haiku-5-5", input_cny: 0.07, output_cny: 0.35, monthly_cny: 0.45 },
      { station_domain: "api.tu-zi.com", model_slug: "claude-opus-5-5", input_cny: 2.8, output_cny: 14, monthly_cny: 17.89 },
      { station_domain: "api.tu-zi.com", model_slug: "claude-opus-5-5", input_cny: 10, output_cny: 50, monthly_cny: 63.9 },
      { station_domain: "alt.example.com", model_slug: "gpt-6-astra", input_cny: 5.6, output_cny: 28, monthly_cny: 35.78 },
    ]);

    expect(fb.claude.get("api.tu-zi.com")).toEqual({ mon: 17.89, inCny: 2.8, outCny: 14 });
    expect(fb.gpt.get("alt.example.com")).toEqual({ mon: 35.78, inCny: 5.6, outCny: 28 });
  });

  it("generates warning-demoting order SQL and safe brand dedup SQL for market route", () => {
    const recSql = buildMarketOrderSql("recommend", "DESC", "b", "b");
    expect(recSql).toContain("verif_level = 'L2!'");
    expect(recSql.indexOf("verif_level = 'L2!'")).toBeLessThan(recSql.indexOf("b.score DESC"));
    expect(buildMarketOrderSql("score", "DESC", "d", "d")).toContain("verif_level = 'L2!'");

    const inputAsc = buildMarketOrderSql("input", "ASC", "b", "b");
    expect(inputAsc).toContain("b.input_cny IS NULL THEN 1 ELSE 0 END ASC");
    expect(inputAsc).toContain("b.input_cny ASC");

    const outputDesc = buildMarketOrderSql("output", "DESC", "d", "d");
    expect(outputDesc).toContain("d.output_cny IS NULL THEN 1 ELSE 0 END ASC");
    expect(outputDesc).toContain("d.output_cny DESC");

    const cacheAsc = buildMarketOrderSql("cache", "ASC", "b", "b");
    expect(cacheAsc).toContain("b.cache_cny IS NULL THEN 1 ELSE 0 END ASC");
    expect(cacheAsc).toContain("b.cache_cny ASC");

    const topupAsc = buildMarketOrderSql("topup", "ASC", "b", "b");
    expect(topupAsc).toContain("b.topup_price IS NULL THEN 1 ELSE 0 END ASC");
    expect(topupAsc).toContain("b.topup_price ASC");

    const speedAsc = buildMarketOrderSql("speed", "ASC", "b", "b");
    expect(speedAsc).toContain("COALESCE(b.verif_ttft_ms, b.median_ms)");
    expect(speedAsc).toContain("ASC");

    const uptimeDesc = buildMarketOrderSql("uptime", "DESC", "b", "b");
    expect(uptimeDesc).toContain("b.uptime_30d IS NULL THEN 1 ELSE 0 END ASC");
    expect(uptimeDesc).toContain("b.uptime_30d DESC");

    const modelsDesc = buildMarketOrderSql("models", "DESC", "b", "b");
    expect(modelsDesc).toContain("b.model_count DESC");

    const priceAsc = buildMarketOrderSql("price", "ASC", "b", "b");
    expect(priceAsc).toContain("COALESCE(b.monthly_cny, b.call_cny)");

    const brandSql = buildBrandKeySql("s");
    expect(brandSql).toContain("LOWER(TRIM(s.domain))");
    expect(brandSql).toContain("'new api'");

    const govBrandSql = buildBrandKeySql("s", "g");
    expect(govBrandSql).toContain("g.brand_cluster = '__UNBOUND__'");
    expect(govBrandSql).toContain("THEN 'd:' || s.domain");
    expect(govBrandSql).toContain("THEN 'b:' || LOWER(TRIM(g.brand_cluster))");
    expect(govBrandSql).toContain("LOWER(TRIM(s.domain))");
  });
});

describe("worker security helpers", () => {
  it("blocks private/loopback hosts against SSRF", () => {
    expect(isPrivateHost("localhost")).toBe(true);
    expect(isPrivateHost("127.0.0.1")).toBe(true);
    expect(isPrivateHost("169.254.169.254")).toBe(true);
    expect(isPrivateHost("10.0.0.5")).toBe(true);
    expect(isPrivateHost("192.168.1.1")).toBe(true);
    expect(isPrivateHost("172.20.0.1")).toBe(true);
    expect(isPrivateHost("dmxapi.com")).toBe(false);
    expect(isPrivateHost("api.openai.com")).toBe(false);
  });

  it("uses constant-time string comparison for ingest bearer tokens", async () => {
    expect(await timingSafeEqual("secret-token-123", "secret-token-123")).toBe(true);
    expect(await timingSafeEqual("secret-token-123", "secret-token-124")).toBe(false);
    expect(await timingSafeEqual("short", "longer-token")).toBe(false);
  });

  it("enforces fail-closed bearer authentication on /admin/* routes", async () => {
    const emptyEnv = {
      DB: {} as D1Database,
      ASSETS: {} as Fetcher,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    } satisfies Env;

    const res503 = await adminRoutes.request("/admin/overview", {}, emptyEnv);
    expect(res503.status).toBe(503);
    expect(await res503.json()).toEqual({ ok: false, error: "admin_secret_not_configured" });

    const authedEnv: Env = { ...emptyEnv, ADMIN_SECRET: "super-secret-admin" };
    const res401Missing = await adminRoutes.request("/admin/overview", {}, authedEnv);
    expect(res401Missing.status).toBe(401);

    const res401Wrong = await adminRoutes.request(
      "/admin/overview",
      { headers: { Authorization: "Bearer wrong-token" } },
      authedEnv,
    );
    expect(res401Wrong.status).toBe(401);
  });

  it("requires valid bearer auth on DELETE /auth/vault and DELETE /auth/account", async () => {
    const emptyEnv = {
      DB: {} as D1Database,
      ASSETS: {} as Fetcher,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    } satisfies Env;

    const r1 = await authRoutes.request("/auth/vault", { method: "DELETE" }, emptyEnv);
    expect(r1.status).toBe(401);

    const r2 = await authRoutes.request(
      "/auth/account",
      { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ authProof: "x".repeat(64) }) },
      emptyEnv,
    );
    expect(r2.status).toBe(401);
  });

  it("validates ad slot targetUrl strictly against XSS and open-redirect schemes", () => {
    expect(sanitizeAdTargetUrl("https://agentied.work/promo?a=1#top")).toBe("https://agentied.work/promo?a=1#top");
    expect(sanitizeAdTargetUrl("http://example.com")).toBe("http://example.com");
    expect(sanitizeAdTargetUrl("/verify")).toBe("/verify");
    expect(sanitizeAdTargetUrl("/stations?tier=verified")).toBe("/stations?tier=verified");
    expect(sanitizeAdTargetUrl("/")).toBe("/");

    expect(sanitizeAdTargetUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("javascript://comment%0aalert(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeAdTargetUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeAdTargetUrl("//evil.com/phish")).toBeNull();
    expect(sanitizeAdTargetUrl("/\\evil.com/phish")).toBeNull();
    expect(sanitizeAdTargetUrl("///evil.com")).toBeNull();
    expect(sanitizeAdTargetUrl("https://example.com\njavascript:alert(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("   java\tscript:alert(1)")).toBeNull();
    expect(sanitizeAdTargetUrl("verify")).toBeNull();
    expect(sanitizeAdTargetUrl("")).toBeNull();
    expect(sanitizeAdTargetUrl(null)).toBeNull();
  });

  it("enforces bearer auth on /admin/ads CRUD endpoints and validates payloads", async () => {
    interface StoredAd {
      id: number;
      placement: string;
      badge: string;
      title: string;
      subtitle: string;
      target_url: string;
      station_domain: string | null;
      promo_code: string | null;
      cta_label: string;
      accent: string;
      priority: number;
      is_active: number;
      starts_at: string | null;
      ends_at: string | null;
      created_at: string;
      updated_at: string;
    }

    const ads: StoredAd[] = [];
    let nextId = 1;
    let dataVersion = "v1";

    const mockDb = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            params = args;
            return stmt;
          },
          async first<T>() {
            if (sql.includes("FROM meta WHERE key = 'data_version'")) {
              return { value: dataVersion } as T;
            }
            if (sql.includes("FROM ad_slots WHERE id = ?")) {
              const id = Number(params[0]);
              return (ads.find((a) => a.id === id) ?? null) as T;
            }
            return null as T;
          },
          async all<T>() {
            if (sql.includes("FROM ad_slots") && sql.includes("WHERE is_active = 1")) {
              const placementFilter = params.length >= 3 ? String(params[2]) : null;
              const rows = ads
                .filter((a) => a.is_active === 1 && (!placementFilter || a.placement === placementFilter))
                .sort((a, b) => a.priority - b.priority || a.id - b.id);
              return { results: rows as T[], success: true, meta: {} };
            }
            if (sql.includes("FROM ad_slots")) {
              const rows = [...ads].sort(
                (a, b) => a.placement.localeCompare(b.placement) || a.priority - b.priority || a.id - b.id,
              );
              return { results: rows as T[], success: true, meta: {} };
            }
            return { results: [] as T[], success: true, meta: {} };
          },
          async run() {
            if (sql.startsWith("INSERT OR REPLACE INTO meta")) {
              dataVersion = String(params[0] ?? dataVersion);
              return { success: true, meta: { changes: 1, last_row_id: 0 } };
            }
            if (sql.startsWith("INSERT INTO ad_slots")) {
              const id = nextId++;
              ads.push({
                id,
                placement: String(params[0]),
                badge: String(params[1]),
                title: String(params[2]),
                subtitle: String(params[3]),
                target_url: String(params[4]),
                station_domain: params[5] as string | null,
                promo_code: params[6] as string | null,
                cta_label: String(params[7]),
                accent: String(params[8]),
                priority: Number(params[9]),
                is_active: Number(params[10]),
                starts_at: params[11] as string | null,
                ends_at: params[12] as string | null,
                created_at: String(params[13]),
                updated_at: String(params[14]),
              });
              return { success: true, meta: { changes: 1, last_row_id: id } };
            }
            if (sql.startsWith("UPDATE ad_slots")) {
              const id = Number(params[14]);
              const row = ads.find((a) => a.id === id);
              if (!row) return { success: true, meta: { changes: 0, last_row_id: 0 } };
              row.placement = String(params[0]);
              row.badge = String(params[1]);
              row.title = String(params[2]);
              row.subtitle = String(params[3]);
              row.target_url = String(params[4]);
              row.station_domain = params[5] as string | null;
              row.promo_code = params[6] as string | null;
              row.cta_label = String(params[7]);
              row.accent = String(params[8]);
              row.priority = Number(params[9]);
              row.is_active = Number(params[10]);
              row.starts_at = params[11] as string | null;
              row.ends_at = params[12] as string | null;
              row.updated_at = String(params[13]);
              return { success: true, meta: { changes: 1, last_row_id: id } };
            }
            if (sql.startsWith("DELETE FROM ad_slots")) {
              const id = Number(params[0]);
              const idx = ads.findIndex((a) => a.id === id);
              if (idx < 0) return { success: true, meta: { changes: 0, last_row_id: 0 } };
              ads.splice(idx, 1);
              return { success: true, meta: { changes: 1, last_row_id: id } };
            }
            return { success: true, meta: { changes: 0, last_row_id: 0 } };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const baseEnv: Env = {
      DB: mockDb,
      ASSETS: {} as Fetcher,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    };

    for (const [method, path] of [
      ["GET", "/admin/ads"],
      ["POST", "/admin/ads"],
      ["PATCH", "/admin/ads/1"],
      ["DELETE", "/admin/ads/1"],
    ] as const) {
      const r503 = await adminRoutes.request(path, { method }, baseEnv);
      expect(r503.status).toBe(503);
    }

    const authedEnv: Env = { ...baseEnv, ADMIN_SECRET: "ad-admin-secret" };
    for (const [method, path] of [
      ["GET", "/admin/ads"],
      ["POST", "/admin/ads"],
      ["PATCH", "/admin/ads/1"],
      ["DELETE", "/admin/ads/1"],
    ] as const) {
      const r401Missing = await adminRoutes.request(path, { method }, authedEnv);
      expect(r401Missing.status).toBe(401);
      const r401Wrong = await adminRoutes.request(
        path,
        { method, headers: { Authorization: "Bearer wrong-secret" } },
        authedEnv,
      );
      expect(r401Wrong.status).toBe(401);
    }

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer ad-admin-secret",
    };

    const badUrlRes = await adminRoutes.request(
      "/admin/ads",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "XSS", targetUrl: "javascript:alert(1)" }),
      },
      authedEnv,
    );
    expect(badUrlRes.status).toBe(400);
    expect(await badUrlRes.json()).toEqual({ ok: false, error: "invalid_target_url" });

    const createRes = await adminRoutes.request(
      "/admin/ads",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          placement: "hero_spotlight",
          badge: "赞助推荐",
          title: "高稳直连站",
          subtitle: "99.9% 在线",
          targetUrl: "https://api.example.com/register?ref=rp",
          stationDomain: "api.example.com",
          promoCode: "RP88",
          ctaLabel: "立即试用",
          accent: "emerald",
          priority: 10,
          isActive: true,
        }),
      },
      authedEnv,
    );
    expect(createRes.status).toBe(201);
    expect(await createRes.json()).toEqual({ ok: true, id: 1 });
    expect(dataVersion).not.toBe("v1");

    const badPatchRes = await adminRoutes.request(
      "/admin/ads/1",
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ targetUrl: "//evil.com" }),
      },
      authedEnv,
    );
    expect(badPatchRes.status).toBe(400);

    const patchRes = await adminRoutes.request(
      "/admin/ads/1",
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ targetUrl: "/site/api.example.com", priority: 5 }),
      },
      authedEnv,
    );
    expect(patchRes.status).toBe(200);

    const listAdminRes = await adminRoutes.request(
      "/admin/ads",
      { headers: { Authorization: "Bearer ad-admin-secret" } },
      authedEnv,
    );
    expect(listAdminRes.status).toBe(200);
    const listAdminJson = (await listAdminRes.json()) as { ok: boolean; slots: Array<Record<string, unknown>> };
    expect(listAdminJson.slots).toHaveLength(1);
    expect(listAdminJson.slots[0]).toMatchObject({
      id: 1,
      placement: "hero_spotlight",
      targetUrl: "/site/api.example.com",
      stationDomain: "api.example.com",
      promoCode: "RP88",
      ctaLabel: "立即试用",
      isActive: true,
      priority: 5,
    });

    const prevCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = {};
    try {
      const publicRes = await publicAdRoutes.request("/ads?placement=hero_spotlight", {}, authedEnv);
      expect(publicRes.status).toBe(200);
      const publicJson = (await publicRes.json()) as { ok: boolean; slots: Array<Record<string, unknown>> };
      expect(publicJson.ok).toBe(true);
      expect(publicJson.slots).toHaveLength(1);
      expect(publicJson.slots[0]?.targetUrl).toBe("/site/api.example.com");
    } finally {
      if (prevCaches === undefined) {
        delete (globalThis as { caches?: unknown }).caches;
      } else {
        (globalThis as { caches?: unknown }).caches = prevCaches;
      }
    }

    const delRes = await adminRoutes.request(
      "/admin/ads/1",
      { method: "DELETE", headers: { Authorization: "Bearer ad-admin-secret" } },
      authedEnv,
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, id: 1 });
  });

  it("deduplicates marqueeStations by brand, caps paid savingsPct at 99, and dedupes recentDeals", () => {
    const marquee = dedupeMarqueeStations(
      [
        {
          domain: "a1.example.com",
          name: "BrandOne",
          score: 88,
          grade: "A",
          verif_level: "L4+",
          uptime_30d: 100,
          median_ms: 420,
          topup_price: 6.7,
          has_free: 0,
          model_count: 120,
          brand_cluster: null,
          monthly_cny: 0.4,
          savings_pct: 100,
          input_cny: 0.1,
          output_cny: 0.4,
        },
        {
          domain: "a2.example.com",
          name: "BrandOne",
          score: 80,
          grade: "B",
          verif_level: "L2+",
          uptime_30d: 99,
          median_ms: 500,
          topup_price: 6.7,
          has_free: 0,
          model_count: 100,
          brand_cluster: null,
          monthly_cny: 5,
          savings_pct: 96,
          input_cny: 1,
          output_cny: 4,
        },
        {
          domain: "free.example.com",
          name: "FreeHub",
          score: 75,
          grade: "B",
          verif_level: "L0",
          uptime_30d: 98,
          median_ms: 600,
          topup_price: null,
          has_free: 1,
          model_count: 50,
          brand_cluster: null,
          monthly_cny: 0,
          savings_pct: 100,
          input_cny: 0,
          output_cny: 0,
        },
      ],
      133,
    );

    expect(marquee).toHaveLength(2);
    expect(marquee[0]?.domain).toBe("a1.example.com");
    expect(marquee[0]?.savingsPct).toBe(99);
    expect(marquee[1]?.savingsPct).toBe(100);

    const deals = dedupeRecentDeals([
      {
        station_domain: "s1.com",
        station_name: "S1",
        model_slug: "claude-sonnet-5-5",
        model_name: "Claude Sonnet 5.5",
        old_in_cny: 10,
        new_in_cny: 5,
        pct_delta: -50,
        occurred_at: "2026-12-08T08:00:00Z",
      },
      {
        station_domain: "s1.com",
        station_name: "S1",
        model_slug: "claude-sonnet-5-5",
        model_name: "Claude Sonnet 5.5",
        old_in_cny: 12,
        new_in_cny: 6,
        pct_delta: -50,
        occurred_at: "2026-12-08T07:00:00Z",
      },
      {
        station_domain: "s2.com",
        station_name: "S2",
        model_slug: "gpt-6-astra",
        model_name: "GPT-6 Astra",
        old_in_cny: 10,
        new_in_cny: 9.8,
        pct_delta: -2,
        occurred_at: "2026-12-08T06:00:00Z",
      },
    ]);

    expect(deals).toHaveLength(1);
    expect(deals[0]).toEqual({
      stationDomain: "s1.com",
      stationName: "S1",
      modelSlug: "claude-sonnet-5-5",
      modelName: "Claude Sonnet 5.5",
      oldInCny: 10,
      newInCny: 5,
      pctDelta: -50,
      occurredAt: "2026-12-08T08:00:00Z",
    });
  });
});

describe("anti-scraping edge shield (lib/shield & routes)", () => {
  const shieldEnv: Env = {
    DB: {} as D1Database,
    ASSETS: {} as Fetcher,
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "unit-test-shield-secret-key-2026",
  };

  it("masks display domains deterministically while preserving TLD and short recognition prefix", () => {
    expect(maskDomain("api.tu-zi.com")).toBe("api.tu-**.com");
    expect(maskDomain("dmxapi.com")).toBe("dm***i.com");
    expect(maskDomain("4sapi.com")).toBe("4s***i.com");
    expect(maskDomain("sub.a.b.top")).toBe("sub.a.***.top");

    for (const d of ["a.co", "ab.com", "foo.com", "abcd.com", "relay.example.co.uk", "single"]) {
      const m = maskDomain(d);
      expect(m).toContain("*");
      expect(m).not.toBe(d);
    }
  });

  it("encodes deterministic authenticated siteTokens and rejects tampering", async () => {
    const t1 = await encodeSiteToken("Api.Tu-Zi.com", shieldEnv);
    const t2 = await encodeSiteToken("api.tu-zi.com", shieldEnv);
    expect(t1.startsWith("rp_")).toBe(true);
    expect(t1).toBe(t2); // Deterministic for CDN & /s/rp_... bookmarks
    expect(t1.toLowerCase()).not.toContain("tu-zi");

    expect(await decodeSiteToken(t1, shieldEnv)).toBe("api.tu-zi.com");

    // Flip last character of base64url MAC
    const last = t1.slice(-1);
    const flipped = t1.slice(0, -1) + (last === "A" ? "B" : "A");
    expect(await decodeSiteToken(flipped, shieldEnv)).toBeNull();
    expect(await decodeSiteToken("rp_invalid", shieldEnv)).toBeNull();
    expect(await decodeSiteToken("not_a_token", shieldEnv)).toBeNull();

    // Known-plaintext resistance: different domains produce unrelated keystreams
    const t3 = await encodeSiteToken("api.tu-zk.com", shieldEnv);
    expect(t3).not.toBe(t1);
    expect(t3.slice(0, 8)).not.toBe(t1.slice(0, 8));

    // resolveDomainParam supports both rp_... tokens and legacy domain bookmarks
    expect(await resolveDomainParam(t1, shieldEnv)).toBe("api.tu-zi.com");
    expect(await resolveDomainParam("dmxapi.com", shieldEnv)).toBe("dmxapi.com");
    expect(await resolveDomainParam("api.tu-**.com", shieldEnv)).toBeNull();
    expect(await resolveDomainParam(flipped, shieldEnv)).toBeNull();
  });

  it("blocks scraper and empty UAs while allowing legitimate search bots on HTML only", () => {
    expect(isScraperUserAgent("")).toBe(true);
    expect(isScraperUserAgent("   ")).toBe(true);
    expect(isScraperUserAgent(null)).toBe(true);
    expect(isScraperUserAgent("curl/8.5.0")).toBe(true);
    expect(isScraperUserAgent("python-requests/2.31.0")).toBe(true);
    expect(isScraperUserAgent("Python-urllib/3.12")).toBe(true);
    expect(isScraperUserAgent("Scrapy/2.11.0")).toBe(true);
    expect(isScraperUserAgent("Wget/1.21.4")).toBe(true);
    expect(isScraperUserAgent("Go-http-client/2.0")).toBe(true);
    expect(isScraperUserAgent("axios/1.7.2")).toBe(true);
    expect(isScraperUserAgent("node-fetch/1.0")).toBe(true);
    expect(isScraperUserAgent("python-httpx/0.27.0")).toBe(true);
    expect(isScraperUserAgent("aiohttp/3.9.5")).toBe(true);
    expect(isScraperUserAgent("Java/17.0.1")).toBe(true);
    expect(isScraperUserAgent("okhttp/4.12.0")).toBe(true);
    expect(isScraperUserAgent("libwww-perl/6.67")).toBe(true);
    expect(isScraperUserAgent("PostmanRuntime/7.39.0")).toBe(true);
    expect(isScraperUserAgent("insomnia/9.2.0")).toBe(true);
    expect(isScraperUserAgent("HTTPie/3.2.2")).toBe(true);
    expect(isScraperUserAgent("PHP/8.2.0")).toBe(true);

    const chromeUa =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    expect(isScraperUserAgent(chromeUa)).toBe(false);
    expect(isScraperUserAgent(chromeUa, { blockSearchBots: true })).toBe(false);

    const googleUa = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
    const bingUa = "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)";
    const baiduUa = "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)";
    for (const botUa of [googleUa, bingUa, baiduUa]) {
      expect(isSearchEngineBot(botUa)).toBe(true);
      expect(isScraperUserAgent(botUa)).toBe(false);
      expect(isScraperUserAgent(botUa, { blockSearchBots: true })).toBe(true);
    }
  });

  it("enforces strict CORS origin allowlist", () => {
    expect(isAllowedOrigin("https://relay-price-v2.pages.dev", shieldEnv)).toBe(true);
    expect(isAllowedOrigin("https://preview-123.relay-price-v2.pages.dev", shieldEnv)).toBe(true);
    expect(isAllowedOrigin("https://agentied.work", shieldEnv)).toBe(true);
    expect(isAllowedOrigin("https://www.agentied.work", shieldEnv)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", shieldEnv)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:8788", shieldEnv)).toBe(true);

    expect(isAllowedOrigin("", shieldEnv)).toBe(false);
    expect(isAllowedOrigin("https://evil.com", shieldEnv)).toBe(false);
    expect(isAllowedOrigin("https://relay-price-v2.pages.dev.evil.com", shieldEnv)).toBe(false);
    expect(isAllowedOrigin("http://agentied.work", shieldEnv)).toBe(false);
    expect(isAllowedOrigin("https://localhost:5173", shieldEnv)).toBe(false);
  });

  it("mints and verifies 30-minute HMAC session cookies bound to IP prefix and UA", async () => {
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0";
    const nowSec = 1_760_000_000;
    const req = new Request("https://agentied.work/", {
      headers: {
        "user-agent": ua,
        "cf-connecting-ip": "203.0.113.42",
      },
    });
    const setCookie = await createSessionCookieHeader(req, shieldEnv, nowSec);
    expect(setCookie).toContain("rp_s=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Max-Age=1800");
    expect(setCookie).toContain("; Secure");

    const cookiePair = setCookie.split(";")[0]!;
    const okReq = new Request("https://agentied.work/api/v1/market", {
      headers: {
        "user-agent": ua,
        "cf-connecting-ip": "203.0.113.99", // same /24 subnet
        cookie: cookiePair,
      },
    });
    expect(await verifySessionCookieFromRequest(okReq, shieldEnv, nowSec + 60)).toEqual({
      ok: true,
      exp: nowSec + 1800,
    });

    // Expired
    expect(await verifySessionCookieFromRequest(okReq, shieldEnv, nowSec + 1801)).toEqual({
      ok: false,
      reason: "session_expired",
    });

    // Different IP prefix or UA fails verification
    const wrongIpReq = new Request("https://agentied.work/api/v1/market", {
      headers: { "user-agent": ua, "cf-connecting-ip": "198.51.100.10", cookie: cookiePair },
    });
    expect(await verifySessionCookieFromRequest(wrongIpReq, shieldEnv, nowSec + 60)).toEqual({
      ok: false,
      reason: "session_required",
    });

    const wrongUaReq = new Request("https://agentied.work/api/v1/market", {
      headers: { "user-agent": "Mozilla/5.0 Firefox/132.0", "cf-connecting-ip": "203.0.113.42", cookie: cookiePair },
    });
    expect(await verifySessionCookieFromRequest(wrongUaReq, shieldEnv, nowSec + 60)).toEqual({
      ok: false,
      reason: "session_required",
    });

    // HTTP local request omits Secure flag
    const httpReq = new Request("http://localhost:8788/", { headers: { "user-agent": ua } });
    const httpCookie = await createSessionCookieHeader(httpReq, shieldEnv, nowSec);
    expect(httpCookie).not.toContain("; Secure");
  });

  it("creates and verifies 5-minute IP-bound /go/:ticket payloads", async () => {
    const nowSec = 1_760_000_000;
    const ticket = await encodeGoTicket("api.tu-zi.com", "/register", "203.0.113", shieldEnv, 300, nowSec);
    expect(await decodeGoTicket(ticket, "203.0.113", shieldEnv, nowSec + 10)).toEqual({
      domain: "api.tu-zi.com",
      path: "/register",
      exp: nowSec + 300,
    });
    expect(await decodeGoTicket(ticket, "198.51.100", shieldEnv, nowSec + 10)).toBeNull();
    expect(await decodeGoTicket(ticket, "203.0.113", shieldEnv, nowSec + 301)).toBeNull();
    expect(await decodeGoTicket(ticket.slice(0, -1) + (ticket.endsWith("A") ? "B" : "A"), "203.0.113", shieldEnv, nowSec + 10)).toBeNull();
    await expect(encodeGoTicket("127.0.0.1", "/register", "203.0.113", shieldEnv)).rejects.toThrow();
  });

  it("enforces sliding-window reveal rate limits and full shield flow on Worker routes", async () => {
    const clickLogs: Array<{ domain: string; intent: string; ip_hash: string; ua_family: string; created_at: string }> =
      [];

    const mockDb = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            params = args;
            return stmt;
          },
          async first<T>() {
            if (sql.includes("FROM outbound_clicks") && sql.includes("WHERE ip_hash = ?")) {
              const minIso = String(params[0]);
              const ipHash = String(params[1]);
              const hourIso = String(params[2]);
              const inHour = clickLogs.filter((r) => r.ip_hash === ipHash && r.created_at >= hourIso);
              const inMin = inHour.filter((r) => r.created_at >= minIso);
              return { cnt_min: inMin.length, cnt_hour: inHour.length } as T;
            }
            if (sql.includes("FROM stations s") && sql.includes("LEFT JOIN station_details d") && sql.includes("WHERE s.domain = ?")) {
              const dom = String(params[0]);
              if (dom === "api.tu-zi.com") {
                return {
                  domain: "api.tu-zi.com",
                  name: "兔子API",
                  score: 88,
                  grade: "A",
                  stage: 3,
                  status: "active",
                  is_flagged: 0,
                  flag_reason: null,
                  uptime_30d: 99.5,
                  median_ms: 450,
                  p90_ms: 800,
                  hb_strip: "oooooooooooo",
                  traffic_rank: 12000,
                  domain_age_days: 400,
                  stability_score: 95,
                  off_pct: 32,
                  cheaper_pct: 80,
                  topup_price: 1,
                  topup_note: null,
                  verif_level: "L4+",
                  verif_tps: 65,
                  verif_ttft_ms: 420,
                  verif_cache_rate: 0.9,
                  model_count: 100,
                  group_count: 2,
                  has_free: 1,
                  has_web_chat: 1,
                  has_caveat_groups: 0,
                  endpoints_json: JSON.stringify(["https://api.tu-zi.com/v1"]),
                  tags_json: "[]",
                  groups_json: "[]",
                  dims_json: "[]",
                  contacts_json: JSON.stringify({
                    infra: {
                      mirrorDomains: ["mirror.tu-zi.com"],
                      ownerCluster: { id: "c1", count: 2, siblings: ["mirror.tu-zi.com"] },
                    },
                  }),
                  server_address: "https://api.tu-zi.com",
                  docs_url: "https://docs.tu-zi.com",
                  fetched_at: "2026-12-08T10:00:00Z",
                } as T;
              }
              return null as T;
            }
            if (sql.includes("FROM stations") && sql.includes("WHERE domain = ?")) {
              return { name: "兔子API", grade: "A", score: 88, uptime_30d: 99, off_pct: 32, model_count: 100 } as T;
            }
            if (sql.includes("FROM outbound_clicks") && sql.includes("created_at >= ?")) {
              return { cnt: clickLogs.length } as T;
            }
            if (sql.includes("FROM stations") && sql.includes("WHERE s.domain = ?")) {
              return null as T;
            }
            if (sql.includes("FROM meta")) {
              return { value: "2026-12-08T10:00:00Z" } as T;
            }
            return { cnt: 1 } as T;
          },
          async all<T>() {
            if (sql.includes("FROM meta")) {
              return { results: [{ key: "last_ingest_at", value: "2026-12-08T10:00:00Z" }] as T[], success: true, meta: {} };
            }
            if (sql.includes("FROM stations WHERE domain IN")) {
              return {
                results: [
                  {
                    domain: "api.tu-zi.com",
                    name: "兔子API",
                    grade: "A",
                    score: 88,
                    uptime_30d: 99.5,
                    median_ms: 450,
                    traffic_rank: 12000,
                    domain_age_days: 400,
                    stability_score: 95,
                    off_pct: 32,
                    verif_level: "L4+",
                    has_free: 1,
                    has_web_chat: 1,
                    has_caveat_groups: 0,
                    model_count: 100,
                    group_count: 2,
                  },
                ] as T[],
                success: true,
                meta: {},
              };
            }
            if (sql.includes("FROM quotes") && sql.includes("WHERE station_domain IN")) {
              return {
                results: [
                  {
                    station_domain: "api.tu-zi.com",
                    model_slug: "claude-sonnet-5-5",
                    monthly_cny: 22,
                    input_cny: 5,
                    output_cny: 25,
                    savings_pct: 83,
                  },
                ] as T[],
                success: true,
                meta: {},
              };
            }
            if (sql.includes("FROM quotes q") && sql.includes("WITH base AS")) {
              return {
                results: [
                  {
                    domain: "api.tu-zi.com",
                    name: "兔子API",
                    grade: "A",
                    score: 88,
                    verif_level: "L4+",
                    is_flagged: 0,
                    uptime_30d: 99.5,
                    median_ms: 450,
                    hb_strip: "oooooooooooo",
                    traffic_rank: 12000,
                    domain_age_days: 400,
                    model_count: 100,
                    group_count: 2,
                    has_free: 1,
                    has_web_chat: 1,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 1,
                    cache_coverage: 80,
                    verif_tps: 65,
                    verif_ttft_ms: 420,
                    verif_cache_rate: 0.9,
                    dims_compact: "90,90,90,90,90,90,90",
                    model_slug: "claude-sonnet-5-5",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 5,
                    output_cny: 25,
                    cache_cny: 0.5,
                    call_cny: null,
                    monthly_cny: 22,
                    savings_pct: 83,
                    is_free: 0,
                    mirror_count: 3,
                    all_domains: "api.tu-zi.com,mirror.tu-zi.com,m2.tu-zi.com",
                    review_count: 2,
                    review_avg: 4.8,
                  },
                ] as T[],
                success: true,
                meta: {},
              };
            }
            return { results: [] as T[], success: true, meta: {} };
          },
          async run() {
            if (sql.startsWith("INSERT INTO outbound_clicks")) {
              clickLogs.push({
                domain: String(params[0]),
                intent: String(params[1]),
                ip_hash: String(params[2]),
                ua_family: String(params[3]),
                created_at: String(params[4]),
              });
              return { success: true, meta: { changes: 1, last_row_id: clickLogs.length } };
            }
            return { success: true, meta: { changes: 0, last_row_id: 0 } };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const appEnv: Env = {
      ...shieldEnv,
      ADMIN_SECRET: "unit-admin-secret",
      DB: mockDb,
      ASSETS: {
        fetch: async () => new Response("<html><head><title>RP</title><meta name=\"description\" content=\"d\"></head><body></body></html>"),
      } as unknown as Fetcher,
    };

    const browserUa =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    // 1. Direct script UA blocked on API and HTML
    const botApiRes = await app.request(
      "/api/v1/market",
      { headers: { "user-agent": "python-requests/2.31.0" } },
      appEnv,
    );
    expect(botApiRes.status).toBe(403);
    expect(await botApiRes.json()).toMatchObject({ ok: false, error: "bot_blocked" });

    // Search bot allowed on HTML (without rp_s cookie), blocked on JSON API
    const googleHtmlRes = await app.request(
      "https://agentied.work/",
      { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" } },
      appEnv,
    );
    expect(googleHtmlRes.status).toBe(200);
    expect(googleHtmlRes.headers.get("set-cookie")).toBeNull();

    const googleApiRes = await app.request(
      "https://agentied.work/api/v1/market",
      { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" } },
      appEnv,
    );
    expect(googleApiRes.status).toBe(403);
    expect(await googleApiRes.json()).toMatchObject({ ok: false, error: "bot_blocked" });

    // 2. CORS rejects unknown origins and reflects allowed origins
    const badCors = await app.request(
      "https://agentied.work/api/v1/market",
      { method: "OPTIONS", headers: { origin: "https://evil.com" } },
      appEnv,
    );
    expect(badCors.headers.get("access-control-allow-origin")).toBeNull();

    const okCors = await app.request(
      "https://agentied.work/api/v1/market",
      { method: "OPTIONS", headers: { origin: "https://agentied.work" } },
      appEnv,
    );
    expect(okCors.headers.get("access-control-allow-origin")).toBe("https://agentied.work");
    expect(okCors.headers.get("access-control-allow-credentials")).toBe("true");

    // 3. Protected API without rp_s returns 403 session_required
    const noCookieRes = await app.request(
      "https://agentied.work/api/v1/market",
      { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5" } },
      appEnv,
    );
    expect(noCookieRes.status).toBe(403);
    expect(await noCookieRes.json()).toEqual({ ok: false, error: "session_required" });

    // 4. GET /api/v1/session/ping issues rp_s cookie
    const pingRes = await app.request(
      "https://agentied.work/api/v1/session/ping",
      {
        headers: {
          "user-agent": browserUa,
          "cf-connecting-ip": "203.0.113.5",
          "x-rp-client": "web-v2",
          "sec-fetch-site": "same-origin",
        },
      },
      appEnv,
    );
    expect(pingRes.status).toBe(200);
    const cookiePair = (pingRes.headers.get("set-cookie") || "").split(";")[0]!;
    expect(cookiePair.startsWith("rp_s=")).toBe(true);

    // 5. Anonymous pagination limits on /market (>5) and /leaderboard?tier=gateway (>2)
    const prevCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = {};
    try {
      // Browser HTML request receives rp_s cookie proactively on first screen
      const htmlBrowserRes = await app.request(
        "https://agentied.work/",
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5" } },
        appEnv,
      );
      expect(htmlBrowserRes.status).toBe(200);
      expect(htmlBrowserRes.headers.get("set-cookie")).toContain("rp_s=");

      // Cross-site request blocked
      const crossSiteRes = await app.request(
        "https://agentied.work/api/v1/market",
        {
          headers: {
            "user-agent": browserUa,
            "cf-connecting-ip": "203.0.113.5",
            "sec-fetch-site": "cross-site",
            cookie: cookiePair,
          },
        },
        appEnv,
      );
      expect(crossSiteRes.status).toBe(403);
      expect(await crossSiteRes.json()).toEqual({ ok: false, error: "cross_site_blocked" });

      // /market masks domains, attaches siteToken, and strips mirrorDomains
      const mktOk = await app.request(
        "https://agentied.work/api/v1/market?page=1",
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5", cookie: cookiePair } },
        appEnv,
      );
      expect(mktOk.status).toBe(200);
      const mktJson = (await mktOk.json()) as {
        ok: boolean;
        rows: Array<{ domain: string; siteToken: string; domainMasked: string; mirrorCount: number; mirrorDomains: string[] }>;
      };
      expect(mktJson.ok).toBe(true);
      expect(mktJson.rows[0]).toMatchObject({
        domain: "api.tu-**.com",
        domainMasked: "api.tu-**.com",
        mirrorCount: 3,
        mirrorDomains: [],
      });
      expect(mktJson.rows[0]?.siteToken.startsWith("rp_")).toBe(true);

      // /sites/:token resolves opaque siteToken, masks domain, and hides endpoints/serverAddress/docsUrl
      const expectedTok = await encodeSiteToken("api.tu-zi.com", appEnv);
      const siteOk = await app.request(
        `https://agentied.work/api/v1/sites/${expectedTok}`,
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5", cookie: cookiePair } },
        appEnv,
      );
      expect(siteOk.status).toBe(200);
      const siteJson = (await siteOk.json()) as {
        ok: boolean;
        station: {
          domain: string;
          siteToken: string;
          isDomainMasked: boolean;
          endpoints: string[];
          serverAddress: string | null;
          docsUrl: string | null;
          deepProfile: { infra?: { mirrorDomains?: string[]; ownerCluster?: { siblings?: string[] } } };
        };
      };
      expect(siteJson.station.domain).toBe("api.tu-**.com");
      expect(siteJson.station.siteToken).toBe(expectedTok);
      expect(siteJson.station.isDomainMasked).toBe(true);
      expect(siteJson.station.endpoints).toEqual([]);
      expect(siteJson.station.serverAddress).toBeNull();
      expect(siteJson.station.docsUrl).toBeNull();
      expect(siteJson.station.deepProfile.infra?.mirrorDomains).toEqual(["mirror.tu-**.com"]);
      expect(siteJson.station.deepProfile.infra?.ownerCluster?.siblings).toEqual(["mirror.tu-**.com"]);

      // /compare?s=rp_... aligns matrix keys with siteToken
      const cmpOk = await app.request(
        `https://agentied.work/api/v1/compare?s=${expectedTok}`,
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5", cookie: cookiePair } },
        appEnv,
      );
      expect(cmpOk.status).toBe(200);
      const cmpJson = (await cmpOk.json()) as {
        ok: boolean;
        stations: Array<{ domain: string; siteToken: string }>;
        matrix: Record<string, Record<string, { monthlyCny: number }>>;
      };
      expect(cmpJson.stations[0]).toMatchObject({ domain: "api.tu-**.com", siteToken: expectedTok });
      expect(cmpJson.matrix["claude-sonnet-5-5"]?.[expectedTok]?.monthlyCny).toBe(22);

      const mktLimit = await app.request(
        "https://agentied.work/api/v1/market?page=6",
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5", cookie: cookiePair } },
        appEnv,
      );
      expect(mktLimit.status).toBe(403);
      expect(await mktLimit.json()).toMatchObject({ ok: false, error: "pagination_limit" });

      const gwLimit = await app.request(
        "https://agentied.work/api/v1/leaderboard?tier=gateway&page=3",
        { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5", cookie: cookiePair } },
        appEnv,
      );
      expect(gwLimit.status).toBe(403);
      expect(await gwLimit.json()).toMatchObject({ ok: false, error: "pagination_limit" });
    } finally {
      if (prevCaches === undefined) delete (globalThis as { caches?: unknown }).caches;
      else (globalThis as { caches?: unknown }).caches = prevCaches;
    }

    // 6. POST /api/v1/reveal unlocks siteToken + issues /go/:ticket, rate limits on 13th anonymous request
    const token = await encodeSiteToken("api.tu-zi.com", appEnv);
    const revealRes = await app.request(
      "https://agentied.work/api/v1/reveal",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": browserUa,
          "cf-connecting-ip": "203.0.113.5",
          cookie: cookiePair,
        },
        body: JSON.stringify({ token, intent: "register" }),
      },
      appEnv,
    );
    expect(revealRes.status).toBe(200);
    const revealJson = (await revealRes.json()) as {
      ok: boolean;
      domain: string;
      siteToken: string;
      goRegisterUrl: string;
      remainingMinute: number;
    };
    expect(revealJson.ok).toBe(true);
    expect(revealJson.domain).toBe("api.tu-zi.com");
    expect(revealJson.siteToken).toBe(token);
    expect(revealJson.goRegisterUrl.startsWith("/go/")).toBe(true);
    expect(revealJson.remainingMinute).toBe(11);

    // 7. /go/:ticket returns 302 with Referrer-Policy: no-referrer, tampered ticket returns 410
    const goRes = await app.request(
      `https://agentied.work${revealJson.goRegisterUrl}`,
      { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5" } },
      appEnv,
    );
    expect(goRes.status).toBe(302);
    expect(goRes.headers.get("location")).toBe("https://api.tu-zi.com/register");
    expect(goRes.headers.get("referrer-policy")).toBe("no-referrer");

    const badGoRes = await app.request(
      "https://agentied.work/go/tampered.ticket",
      { headers: { "user-agent": browserUa, "cf-connecting-ip": "203.0.113.5" } },
      appEnv,
    );
    expect(badGoRes.status).toBe(410);

    // Exhaust remaining 11 anonymous reveal calls -> 13th hits 429
    for (let i = 0; i < 11; i++) {
      const r = await checkAndRecordReveal(mockDb, "api.tu-zi.com", "visit", "iphash-limit-test", "chrome", false);
      expect(r.allowed).toBe(true);
    }
    const r12 = await checkAndRecordReveal(mockDb, "api.tu-zi.com", "visit", "iphash-limit-test", "chrome", false);
    expect(r12.allowed).toBe(true);
    expect(r12.remainingMinute).toBe(0);
    const r13 = await checkAndRecordReveal(mockDb, "api.tu-zi.com", "visit", "iphash-limit-test", "chrome", false);
    expect(r13.allowed).toBe(false);
    // Logged-in user still allowed under higher 30/min limit
    const rLoggedIn = await checkAndRecordReveal(mockDb, "api.tu-zi.com", "visit", "iphash-limit-test", "chrome", true);
    expect(rLoggedIn.allowed).toBe(true);

    // Exhaust HTTP /api/v1/reveal anonymous 12/min quota -> 13th call from same IP returns 429
    for (let i = 0; i < 11; i++) {
      const rOk = await app.request(
        "https://agentied.work/api/v1/reveal",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": browserUa,
            "cf-connecting-ip": "203.0.113.5",
            cookie: cookiePair,
          },
          body: JSON.stringify({ token, intent: "copy_url" }),
        },
        appEnv,
      );
      expect(rOk.status).toBe(200);
    }
    const r429 = await app.request(
      "https://agentied.work/api/v1/reveal",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": browserUa,
          "cf-connecting-ip": "203.0.113.5",
          cookie: cookiePair,
        },
        body: JSON.stringify({ token, intent: "visit" }),
      },
      appEnv,
    );
    expect(r429.status).toBe(429);
    expect(await r429.json()).toMatchObject({ ok: false, error: "reveal_rate_limited" });

    // Logged-in user via AUTH_KV session unlocks page > 5 on /market and higher reveal quota
    const authToken = "a".repeat(64);
    const kvEnv: Env = {
      ...appEnv,
      AUTH_KV: {
        get: async () => ({ username: "alice", expires_at: "2099-01-01T00:00:00Z" }),
      } as unknown as KVNamespace,
    };
    const prevCachesAuth = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = {};
    try {
      const mktAuthed = await app.request(
        "https://agentied.work/api/v1/market?page=6",
        {
          headers: {
            "user-agent": browserUa,
            "cf-connecting-ip": "203.0.113.5",
            cookie: cookiePair,
            "x-rp-auth": authToken,
          },
        },
        kvEnv,
      );
      expect(mktAuthed.status).toBe(200);
    } finally {
      if (prevCachesAuth === undefined) delete (globalThis as { caches?: unknown }).caches;
      else (globalThis as { caches?: unknown }).caches = prevCachesAuth;
    }
    const rAuthedReveal = await app.request(
      "https://agentied.work/api/v1/reveal",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": browserUa,
          "cf-connecting-ip": "203.0.113.5",
          cookie: cookiePair,
          "x-rp-auth": authToken,
        },
        body: JSON.stringify({ token, intent: "visit" }),
      },
      kvEnv,
    );
    expect(rAuthedReveal.status).toBe(200);

    // 8. Admin overview includes clicks24h metric and remains accessible with Bearer secret
    const ovRes = await app.request(
      "https://agentied.work/api/v1/admin/overview",
      { headers: { Authorization: "Bearer unit-admin-secret" } },
      appEnv,
    );
    expect(ovRes.status).toBe(200);
    const ovJson = (await ovRes.json()) as { ok: boolean; counts: { clicks24h?: number } };
    expect(ovJson.ok).toBe(true);
    expect(ovJson.counts.clicks24h).toBeGreaterThanOrEqual(1);
  });
});
