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
