import { beforeEach, describe, expect, it, vi } from "vitest";
import { SiteDetailResponseSchema, StationDossierExtraSchema, type StationDossierExtra } from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { createSessionCookieHeader, encodeSiteToken, resetApiRateLimitForTests } from "../lib/shield.js";
import { resetProcurementCacheForTests } from "../lib/procurement-store.js";
import { loadStationDossierExtraSnapshot, resetSnapshotCaches } from "../lib/snapshot.js";

const ORIGIN = "https://agentied.work";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const AUTH_TOKEN = "b".repeat(64);
const REAL_DOMAIN = "secret-station.example";

const DOSSIER_EXTRA_FIXTURE: StationDossierExtra = {
  fullNotice: "本站 secret-station.example 提供稳定直连与 24h 技术支持，请加入官方群获取优惠。",
  docsUrl: "https://docs.secret-station.example/guide",
  shopUrl: "https://pay.secret-station.example/topup",
  supportUrl: "https://help.secret-station.example/ticket",
  qqGroups: ["987654321", "112233445"],
  telegram: ["https://t.me/secret_station_ch"],
  wechat: ["wx_secret_ops"],
  discord: "https://discord.gg/secret123",
  loginMethods: ["email", "github", "linuxdo"],
  tokenPath: "/keys",
};

const MODEL_TUPLES = [
  // Standard models — MUST NEVER appear in uncensored=1!
  ["z-image", "z-image", "Z Image Standard", "other", 0, null, null, null, 200, 10, 5, null, null],
  ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 13.34, 66.7, 0.667, 400, 20, 12, null, null],
  // Anti-jailbreak / ban-warning models — MUST NEVER appear in uncensored=1!
  ["gpt-6.3-astra--rp", "gpt-6.3-astra-破限rp封号", "gpt-6.3-astra-破限rp封号", "gpt", 0, null, null, null, 2, 10, 5, null, null],
  ["claude-5.5--ban", "禁止破限-claude-5.5", "禁止破限-claude-5.5", "claude", 0, null, null, null, 1, 20, 10, null, null],
  // Explicit uncensored TEXT models
  ["deepseek-v4.1-flash-abliterated", "deepseek-v4.1-flash-abliterated", "DeepSeek V4.1 Flash Abliterated", "deepseek", 0, null, null, null, 158, 9.66, 0.54, null, null],
  ["claude-fable-5.1-uncensored", "claude-fable-5.1-uncensored", "Claude Fable 5.1 Uncensored", "claude", 0, null, null, null, 4, 287005387500, 287005387500, null, null],
  ["grok-3-spicy", "grok-3-spicy", "Grok 3 Spicy", "grok", 0, null, null, null, 30, 15, 6, null, null],
  ["dolphin-mistral-24b-venice-edition", "dolphin-mistral-24b-venice-edition", "Dolphin Mistral 24B Venice", "other", 0, null, null, null, 27, 11.17, 1.53, null, null],
  // Explicit uncensored IMAGE models
  ["z-image-unrestricted", "完全无限制-z-image", "完全无限制-z-image", "other", 0, null, null, null, 21, null, null, null, null],
  ["seedream-5.5-nsfw", "seedream-5.5-nsfw", "Seedream 5.5 NSFW", "doubao", 0, null, null, null, 12, 18, 8, null, null],
  // Explicit uncensored VIDEO model
  ["wan3.0-video-nsfw", "wan3.0-video-nsfw", "Wan 3.0 Video NSFW", "other", 0, null, null, null, 9, 25, 12, null, null],
];

function makeD1ModelRows() {
  return MODEL_TUPLES.map((r) => ({
    slug: r[0],
    canonical: r[1],
    display_name: r[2],
    family: r[3],
    is_flagship: r[4],
    official_in_cny: r[5],
    official_out_cny: r[6],
    official_cache_cny: r[7],
    station_count: r[8],
    median_monthly_cny: r[9],
    cheapest_monthly_cny: r[10],
    cheapest_domain: r[11],
    recommended_domain: r[12],
  }));
}

function makeFixture(opts?: { useD1Models?: boolean; useD1Site?: boolean }) {
  const docs: Record<string, unknown> = {
    "core.json": {
      schema: 1,
      dataVersion: "s11",
      updatedAt: "2026-12-20T12:00:00Z",
      corpus: {
        totalIndexed: 1,
        activeGateways: 1,
        pricedStations: 1,
        totalModels: MODEL_TUPLES.length,
        verifiedStations: 1,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 1,
          officialInCny: 13.34,
          officialOutCny: 66.7,
          officialCacheCny: 0.667,
          medianMonthlyCny: 20,
        },
      ],
      families: [
        { id: "other", count: 4 },
        { id: "claude", count: 2 },
        { id: "deepseek", count: 1 },
        { id: "doubao", count: 1 },
        { id: "grok", count: 1 },
      ],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "stations.json": {
      schema: 1,
      rows: [
        [
          REAL_DOMAIN,
          "SecretStation",
          "A",
          91,
          1,
          "active",
          16,
          null,
          99.6,
          420,
          760,
          "oooooooooooo",
          50000,
          300,
          95,
          80,
          60,
          1.0,
          "L2+",
          60,
          380,
          0.8,
          120,
          3,
          80,
          20,
          2,
          10,
          null,
          null,
          null,
          null,
          null,
          null,
          "80,80,80,80,80,80,80",
          "2026-12-20T00:00:00Z",
          "2026-12-20T00:00:00Z",
          null,
          0,
          null,
          `https://${REAL_DOMAIN}`,
          null,
        ],
      ],
    },
    "station-dossier-extra.json": {
      schema: "station_dossier_extra_v1",
      generatedAt: "2026-12-20T12:00:00Z",
      byDomain: {
        [REAL_DOMAIN]: DOSSIER_EXTRA_FIXTURE,
      },
    },
  };
  if (!opts?.useD1Models) {
    docs["models.json"] = { schema: 1, rows: MODEL_TUPLES };
  }

  const d1SiteRow = {
    domain: REAL_DOMAIN,
    name: "SecretStation",
    score: 91,
    grade: "A",
    stage: 1,
    status: "active",
    is_flagged: 0,
    flag_reason: null,
    uptime_30d: 99.6,
    median_ms: 420,
    p90_ms: 760,
    hb_strip: "oooooooooooo",
    traffic_rank: 50000,
    domain_age_days: 300,
    stability_score: 95,
    off_pct: 80,
    cheaper_pct: 60,
    topup_price: 1.0,
    topup_note: null,
    verif_level: "L2+",
    verif_tps: 60,
    verif_ttft_ms: 380,
    verif_cache_rate: 0.8,
    model_count: 120,
    group_count: 3,
    has_free: 0,
    has_web_chat: 1,
    has_caveat_groups: 0,
    endpoints_json: "[]",
    tags_json: "[]",
    groups_json: "[]",
    dims_json: "[]",
    contacts_json: "{}",
    server_address: `https://${REAL_DOMAIN}`,
    docs_url: `https://docs.${REAL_DOMAIN}`,
    fetched_at: "2026-12-20T00:00:00Z",
  };

  const env = {
    SHIELD_SECRET: "s11-test-secret",
    SITE_ORIGIN: ORIGIN,
    SITE_NAME: "RelayPrice",
    ASSETS: {
      async fetch(req: Request) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/index.html") {
          return new Response(
            '<!doctype html><html lang="zh-CN"><head><title>Default</title><meta name="description" content="default" /></head><body><div id="root"></div></body></html>',
            { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
          );
        }
        const name = pathname.replace(/^\/_internal_snap\//, "");
        return docs[name] ? Response.json(docs[name]) : new Response(null, { status: 404 });
      },
    } as unknown as Fetcher,
    AUTH_KV: {
      async get(key: string, type?: string) {
        if (key.startsWith("s:")) {
          const val = { username: "alice@example.test", expires_at: "2099-01-01T00:00:00Z" };
          return type === "json" ? val : JSON.stringify(val);
        }
        return null;
      },
      async put() {},
      async delete() {},
    } as unknown as KVNamespace,
    DB: {
      prepare(sql: string) {
        return {
          bind(..._args: unknown[]) {
            return this;
          },
          async first() {
            if (opts?.useD1Site && sql.includes("FROM stations s")) return d1SiteRow;
            if (sql.includes("FROM reviews")) return { cnt: 0, avg_rating: null };
            return null;
          },
          async all() {
            if (opts?.useD1Models && sql.includes("FROM models")) {
              return { results: makeD1ModelRows() };
            }
            return { results: [] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database,
  } as unknown as Env;

  return { env, docs };
}

async function apiGet<T>(env: Env, path: string, authed = false): Promise<{ status: number; rawText: string; json: T }> {
  const headers = new Headers({
    "User-Agent": BROWSER_UA,
    "CF-Connecting-IP": "198.51.100.11",
  });
  const cookie = await createSessionCookieHeader(new Request(ORIGIN, { headers }), env);
  headers.set("Cookie", cookie.split(";")[0]!);
  if (authed) {
    headers.set("X-RP-Auth", AUTH_TOKEN);
  }
  const resp = await app.fetch(new Request(`${ORIGIN}/api/v1/${path}`, { headers }), env);
  const rawText = await resp.text();
  return { status: resp.status, rawText, json: JSON.parse(rawText) as T };
}

beforeEach(() => {
  resetSnapshotCaches();
  resetProcurementCacheForTests();
  resetApiRateLimitForTests();
});

describe("S11 uncensored models endpoint (snapshot & D1 fallback)", () => {
  type ModelsRes = {
    ok: true;
    families: Array<{ id: string; count: number }>;
    modalityCounts?: { all: number; text: number; image: number; video: number };
    pagination: { total: number };
    rows: Array<{
      slug: string;
      family: string;
      median_monthly_cny: number | null;
      cheapest_monthly_cny: number | null;
      modality?: string;
      uncensoredTag?: string;
    }>;
  };

  it.each([false, true])(
    "filters strictly explicit uncensored models, classifies modalities/tags, guards 287B price, and supports modality+family combos (useD1=%s)",
    async (useD1Models) => {
      const { env } = makeFixture({ useD1Models });

      const allRes = await apiGet<ModelsRes>(env, "models?uncensored=1");
      expect(allRes.status).toBe(200);
      const slugs = allRes.json.rows.map((r) => r.slug);

      // Standard & ban-warning models MUST NEVER be mixed into uncensored=1
      expect(slugs).not.toContain("z-image");
      expect(slugs).not.toContain("claude-sonnet-5-5");
      expect(slugs).not.toContain("gpt-6.3-astra--rp");
      expect(slugs).not.toContain("claude-5.5--ban");

      // Explicit uncensored models are all included
      expect(new Set(slugs)).toEqual(
        new Set([
          "deepseek-v4.1-flash-abliterated",
          "claude-fable-5.1-uncensored",
          "grok-3-spicy",
          "dolphin-mistral-24b-venice-edition",
          "z-image-unrestricted",
          "seedream-5.5-nsfw",
          "wan3.0-video-nsfw",
        ]),
      );

      // Modality & tag classification
      const bySlug = new Map(allRes.json.rows.map((r) => [r.slug, r]));
      expect(bySlug.get("deepseek-v4.1-flash-abliterated")).toMatchObject({
        modality: "text",
        uncensoredTag: "abliterated",
      });
      expect(bySlug.get("grok-3-spicy")).toMatchObject({ modality: "text", uncensoredTag: "spicy" });
      expect(bySlug.get("dolphin-mistral-24b-venice-edition")).toMatchObject({
        modality: "text",
        uncensoredTag: "uncensored",
      });
      expect(bySlug.get("z-image-unrestricted")).toMatchObject({
        modality: "image",
        uncensoredTag: "unrestricted",
      });
      expect(bySlug.get("seedream-5.5-nsfw")).toMatchObject({ modality: "image", uncensoredTag: "nsfw" });
      expect(bySlug.get("wan3.0-video-nsfw")).toMatchObject({ modality: "video", uncensoredTag: "nsfw" });

      // Extreme price guard (> 50,000 CNY -> null)
      expect(bySlug.get("claude-fable-5.1-uncensored")?.median_monthly_cny).toBeNull();
      expect(bySlug.get("claude-fable-5.1-uncensored")?.cheapest_monthly_cny).toBeNull();

      // Extreme price must not pollute median_desc sorting
      const descRes = await apiGet<ModelsRes>(env, "models?uncensored=1&sort=median_desc");
      expect(descRes.json.rows[0]?.slug).toBe("wan3.0-video-nsfw");
      expect(descRes.json.rows[descRes.json.rows.length - 1]?.median_monthly_cny).toBeNull();

      // modalityCounts & recomputed families match uncensored set exactly
      expect(allRes.json.modalityCounts).toEqual({ all: 7, text: 4, image: 2, video: 1 });
      expect(allRes.json.families[0]).toEqual({ id: "all", count: 7 });

      // Combined filter: modality=image + family=doubao
      const imgCombo = await apiGet<ModelsRes>(env, "models?uncensored=1&modality=image&family=doubao");
      expect(imgCombo.status).toBe(200);
      expect(imgCombo.json.rows.map((r) => r.slug)).toEqual(["seedream-5.5-nsfw"]);
      // modalityCounts remains full uncensored breakdown prior to modality filtering
      expect(imgCombo.json.modalityCounts).toEqual({ all: 7, text: 4, image: 2, video: 1 });
      // families reflects uncensored image set
      expect(imgCombo.json.families[0]).toEqual({ id: "all", count: 2 });
    },
  );
});

describe("S11 site detail dossierExtra anti-scraping redaction (snapshot & D1)", () => {
  it.each([false, true])(
    "redacts all raw links/contacts/notice when unauthenticated and returns full dossierExtra when unlocked (useD1Site=%s)",
    async (useD1Site) => {
      const { env } = makeFixture({ useD1Site });
      const token = await encodeSiteToken(REAL_DOMAIN, env);

      // 1. Unauthenticated caller (even with forged ?revealed=1 query) MUST NEVER see raw URLs/contacts/notice
      const anon = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}?revealed=1`,
        false,
      );
      expect(anon.status).toBe(200);
      const parsedAnon = SiteDetailResponseSchema.parse(anon.json);
      expect(parsedAnon.dossierExtra).toEqual({
        hasFullNotice: true,
        loginMethods: ["email", "github", "linuxdo"],
        tokenPath: "/keys",
        contactCounts: { docs: 1, shop: 1, support: 1, community: 5 },
      });
      // Raw response text must not leak domain, URLs, QQ, TG, WeChat, Discord, or notice text
      for (const secret of [
        REAL_DOMAIN,
        "docs.secret-station",
        "pay.secret-station",
        "help.secret-station",
        "987654321",
        "secret_station_ch",
        "wx_secret_ops",
        "discord.gg/secret123",
        "官方群获取优惠",
      ]) {
        expect(anon.rawText, `Anon response leaked ${secret}`).not.toContain(secret);
      }

      // 2. Authenticated / unlocked caller receives full dossierExtra
      const authed = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}`,
        true,
      );
      expect(authed.status).toBe(200);
      const parsedAuthed = SiteDetailResponseSchema.parse(authed.json);
      expect(StationDossierExtraSchema.parse(parsedAuthed.dossierExtra)).toEqual({
        fullNotice: DOSSIER_EXTRA_FIXTURE.fullNotice,
        hasFullNotice: true,
        docsUrl: DOSSIER_EXTRA_FIXTURE.docsUrl,
        shopUrl: DOSSIER_EXTRA_FIXTURE.shopUrl,
        supportUrl: DOSSIER_EXTRA_FIXTURE.supportUrl,
        qqGroups: DOSSIER_EXTRA_FIXTURE.qqGroups,
        telegram: DOSSIER_EXTRA_FIXTURE.telegram,
        wechat: DOSSIER_EXTRA_FIXTURE.wechat,
        discord: DOSSIER_EXTRA_FIXTURE.discord,
        loginMethods: ["email", "github", "linuxdo"],
        tokenPath: "/keys",
        contactCounts: { docs: 1, shop: 1, support: 1, community: 5 },
      });
    },
  );

  it("caches station-dossier-extra.json for 60s and falls back safely to {} when absent", async () => {
    const { env, docs } = makeFixture();
    const now = vi.spyOn(Date, "now").mockReturnValue(200_000);
    try {
      expect((await loadStationDossierExtraSnapshot(env))[REAL_DOMAIN]?.tokenPath).toBe("/keys");
      delete docs["station-dossier-extra.json"];
      now.mockReturnValue(259_999);
      expect((await loadStationDossierExtraSnapshot(env))[REAL_DOMAIN]?.tokenPath).toBe("/keys");
      now.mockReturnValue(260_000);
      expect(await loadStationDossierExtraSnapshot(env)).toEqual({});
      docs["station-dossier-extra.json"] = {
        schema: "station_dossier_extra_v1",
        byDomain: { "reloaded.test": { tokenPath: "/console/token" } },
      };
      resetSnapshotCaches();
      expect((await loadStationDossierExtraSnapshot(env))["reloaded.test"]?.tokenPath).toBe("/console/token");
    } finally {
      now.mockRestore();
    }
  });
});

describe("S11 /uncensored SSR SEO", () => {
  it("renders 200 HTML with Chinese SEO title containing 无审查 and 中转雷达", async () => {
    const { env } = makeFixture();
    const res = await app.fetch(
      new Request(`${ORIGIN}/uncensored`, { headers: { "User-Agent": BROWSER_UA } }),
      env,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
    expect(titleMatch?.[1]).toContain("无审查");
    expect(titleMatch?.[1]).toContain("中转雷达");
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/uncensored" />`);
    expect(html).toContain("站方");
  });
});
