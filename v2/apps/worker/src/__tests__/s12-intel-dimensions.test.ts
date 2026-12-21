import { beforeEach, describe, expect, it } from "vitest";
import {
  MarketIntelSignalsSchema,
  MarketResponseSchema,
  SiteDetailResponseSchema,
  StationDossierExtraSchema,
  type MarketIntelSignals,
  type StationDossierExtra,
} from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { createSessionCookieHeader, encodeSiteToken, resetApiRateLimitForTests } from "../lib/shield.js";
import { resetProcurementCacheForTests } from "../lib/procurement-store.js";
import {
  buildMarketIntelSignals,
  formatStationDossierExtra,
  isCapAnyRisk,
  isCapSevereFail,
  isCapVerifiedPass,
  queryMarketFromSnapshot,
  querySiteQuotesFromSnapshot,
  queryTrustFromSnapshot,
  resetSnapshotCaches,
  sanitizePublicCapability,
  type RawStationDossierExtra,
} from "../lib/snapshot.js";

const ORIGIN = "https://agentied.work";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const AUTH_TOKEN = "c".repeat(64);

const RICH_DOMAIN = "intel-station.example";
const PLAIN_DOMAIN = "plain-station.example";
const SIBLING_A = "hidden-sibling-alpha.example";
const SIBLING_B = "hidden-sibling-beta.example";
const EXCERPT_SECRET = "禁止并发访问 intel-station.example，加群 77889900 联系站长";

const RICH_DOSSIER_EXTRA: RawStationDossierExtra = {
  fullNotice: "本站 intel-station.example 公告正文：充值不支持退款，禁止共享 Key。",
  docsUrl: "https://docs.intel-station.example/guide",
  shopUrl: "https://shop.intel-station.example/topup",
  supportUrl: "https://support.intel-station.example/ticket",
  qqGroups: ["77889900"],
  telegram: ["https://t.me/intel_station_ops"],
  wechat: ["wx_intel_admin"],
  discord: "https://discord.gg/intelstation",
  loginMethods: ["email", "github"],
  tokenPath: "/console/token",
  policy: {
    redlines: ["no_refund", "ban_concurrent", "ban_resell"],
    perks: ["checkin_daily", "free_trial"],
    excerpt: EXCERPT_SECRET,
  },
  ownerCluster: {
    clusterId: "cluster_ops_09",
    size: 3,
    signals: ["same_qq_group", "same_icp_holder"],
    siblings: [SIBLING_A, SIBLING_B],
  },
  timeOfDay: {
    peakRate: 80,
    peakSamples: 12,
    peakMedianMs: 1450,
    dayRate: 96.5,
    daySamples: 20,
    offpeakRate: 100,
    offpeakSamples: 10,
    priceHikes90d: 2,
    priceDrops90d: 1,
    modelsRemoved90d: 3,
  },
  capability: {
    probedAt: "2026-12-20T08:00:00Z",
    model: "claude-sonnet-5-5",
    modelMatch: true,
    toolCallOk: true,
    promptCacheHit: false,
    thinkingOk: true,
    billingConsistent: true,
    ttftMs: 520,
    tps: 58.4,
    source: "live_probe",
  },
};

const PLAIN_LEGACY_EXTRA: RawStationDossierExtra = {
  fullNotice: "旧版 sidecar，无四维情报字段。",
  tokenPath: "/keys",
  loginMethods: ["email"],
};

function makeFixture(opts?: {
  useD1Site?: boolean;
  useD1Market?: boolean;
  omitSidecar?: boolean;
  sidecarByDomain?: Record<string, RawStationDossierExtra>;
}) {
  const docs: Record<string, unknown> = {
    "core.json": {
      schema: 1,
      dataVersion: "s12",
      updatedAt: "2026-12-20T12:00:00Z",
      corpus: {
        totalIndexed: 2,
        activeGateways: 2,
        pricedStations: 2,
        totalModels: 1,
        verifiedStations: 2,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 2,
          officialInCny: 13.34,
          officialOutCny: 66.7,
          officialCacheCny: 0.667,
          medianMonthlyCny: 22,
        },
      ],
      families: [{ id: "claude", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "stations.json": {
      schema: 1,
      rows: [
        [
          RICH_DOMAIN,
          "IntelStation",
          "A",
          91,
          1,
          "active",
          16,
          null,
          99.2,
          480,
          920,
          "oooooooooooo",
          42000,
          365,
          94,
          75,
          55,
          1.0,
          "L2+",
          58,
          520,
          0.7,
          140,
          3,
          80,
          20,
          2.0,
          10.0,
          null,
          null,
          null,
          null,
          null,
          null,
          "84,82,80,85,80,75,88",
          "2026-12-20T00:00:00Z",
          "2026-12-20T00:00:00Z",
          null,
          2,
          4.5,
          `https://${RICH_DOMAIN}`,
          null,
        ],
        [
          PLAIN_DOMAIN,
          "PlainStation",
          "B",
          80,
          1,
          "active",
          16,
          null,
          98.5,
          620,
          1100,
          "oooooooooooo",
          80000,
          200,
          88,
          70,
          50,
          1.0,
          "L1",
          null,
          null,
          null,
          80,
          2,
          60,
          24,
          2.4,
          12.0,
          null,
          null,
          null,
          null,
          null,
          null,
          "78,75,78,76,75,80,80",
          "2026-12-20T00:00:00Z",
          "2026-12-20T00:00:00Z",
          null,
          0,
          null,
          `https://${PLAIN_DOMAIN}`,
          null,
        ],
      ],
    },
    "models.json": {
      schema: 1,
      rows: [
        ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 13.34, 66.7, 0.667, 2, 22, 20, RICH_DOMAIN, RICH_DOMAIN],
      ],
    },
  };

  if (!opts?.useD1Market) {
    docs["market-claude-sonnet-5-5.json"] = {
      slug: "claude-sonnet-5-5",
      rows: [
        [0, "default", 1, 0, 0, 2.0, 10.0, 0.2, null, 20.0, 75, 0],
        [1, "default", 1, 0, 0, 2.4, 12.0, 0.24, null, 24.0, 70, 0],
      ],
    };
  }

  if (!opts?.omitSidecar) {
    docs["station-dossier-extra.json"] = {
      schema: "station_dossier_extra_v1",
      generatedAt: "2026-12-20T12:00:00Z",
      byDomain: opts?.sidecarByDomain ?? {
        [RICH_DOMAIN]: RICH_DOSSIER_EXTRA,
        [PLAIN_DOMAIN]: PLAIN_LEGACY_EXTRA,
      },
    };
  }

  const d1SiteRow = {
    domain: RICH_DOMAIN,
    name: "IntelStation",
    score: 91,
    grade: "A",
    stage: 1,
    status: "active",
    is_flagged: 0,
    flag_reason: null,
    uptime_30d: 99.2,
    median_ms: 480,
    p90_ms: 920,
    hb_strip: "oooooooooooo",
    traffic_rank: 42000,
    domain_age_days: 365,
    stability_score: 94,
    off_pct: 75,
    cheaper_pct: 55,
    topup_price: 1.0,
    topup_note: null,
    verif_level: "L2+",
    verif_tps: 58,
    verif_ttft_ms: 520,
    verif_cache_rate: 0.7,
    model_count: 140,
    group_count: 3,
    has_free: 0,
    has_web_chat: 1,
    has_caveat_groups: 0,
    endpoints_json: "[]",
    tags_json: "[]",
    groups_json: "[]",
    dims_json: "[]",
    contacts_json: "{}",
    server_address: `https://${RICH_DOMAIN}`,
    docs_url: `https://docs.${RICH_DOMAIN}`,
    fetched_at: "2026-12-20T00:00:00Z",
  };

  const d1ModelRow = {
    slug: "claude-sonnet-5-5",
    canonical: "claude-sonnet-5-5",
    display_name: "Claude Sonnet 5.5",
    family: "claude",
    station_count: 2,
    official_in_cny: 13.34,
    official_out_cny: 66.7,
    official_cache_cny: 0.667,
    median_monthly_cny: 22,
  };

  const d1MarketRows = [
    {
      domain: RICH_DOMAIN,
      name: "IntelStation",
      grade: "A",
      score: 91,
      verif_level: "L2+",
      is_flagged: 0,
      uptime_30d: 99.2,
      median_ms: 480,
      hb_strip: "oooooooooooo",
      traffic_rank: 42000,
      domain_age_days: 365,
      model_count: 140,
      group_count: 3,
      has_free: 0,
      has_web_chat: 1,
      has_caveat_groups: 0,
      has_anthropic: 1,
      topup_price: 1.0,
      cache_coverage: 80,
      verif_tps: 58,
      verif_ttft_ms: 520,
      verif_cache_rate: 0.7,
      dims_compact: "84,82,80,85,80,75,88",
      stability_score: 94,
      fetched_at: "2026-12-20T00:00:00Z",
      model_slug: "claude-sonnet-5-5",
      group_name: "default",
      group_ratio: 1,
      lane: "standard",
      kind: "token",
      input_cny: 2.0,
      output_cny: 10.0,
      cache_cny: 0.2,
      call_cny: null,
      monthly_cny: 20.0,
      savings_pct: 75,
      is_free: 0,
      mirror_count: 1,
      all_domains: RICH_DOMAIN,
      review_count: 2,
      review_avg: 4.5,
    },
    {
      domain: PLAIN_DOMAIN,
      name: "PlainStation",
      grade: "B",
      score: 80,
      verif_level: "L1",
      is_flagged: 0,
      uptime_30d: 98.5,
      median_ms: 620,
      hb_strip: "oooooooooooo",
      traffic_rank: 80000,
      domain_age_days: 200,
      model_count: 80,
      group_count: 2,
      has_free: 0,
      has_web_chat: 1,
      has_caveat_groups: 0,
      has_anthropic: 1,
      topup_price: 1.0,
      cache_coverage: 60,
      verif_tps: null,
      verif_ttft_ms: null,
      verif_cache_rate: null,
      dims_compact: "78,75,78,76,75,80,80",
      stability_score: 88,
      fetched_at: "2026-12-20T00:00:00Z",
      model_slug: "claude-sonnet-5-5",
      group_name: "default",
      group_ratio: 1,
      lane: "standard",
      kind: "token",
      input_cny: 2.4,
      output_cny: 12.0,
      cache_cny: 0.24,
      call_cny: null,
      monthly_cny: 24.0,
      savings_pct: 70,
      is_free: 0,
      mirror_count: 1,
      all_domains: PLAIN_DOMAIN,
      review_count: 0,
      review_avg: null,
    },
  ];

  const env = {
    SHIELD_SECRET: "s12-intel-secret",
    SITE_ORIGIN: ORIGIN,
    SITE_NAME: "RelayPrice",
    ASSETS: {
      async fetch(req: Request) {
        const pathname = new URL(req.url).pathname;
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
            if (opts?.useD1Site && sql.includes("FROM stations s") && sql.includes("station_details")) {
              return d1SiteRow;
            }
            if (sql.includes("FROM models") && sql.includes("WHERE slug = ?")) {
              return d1ModelRow;
            }
            if (sql.includes("COUNT(DISTINCT")) {
              return { cnt: d1MarketRows.length };
            }
            if (sql.includes("AS total_matched")) {
              return { total_matched: d1MarketRows.length, verified_cnt: 1, free_cnt: 0 };
            }
            if (sql.includes("AS total_indexed")) {
              return {
                total_indexed: 2,
                active_gateways: 2,
                priced_stations: 2,
                verified_stations: 1,
                flagged_stations: 0,
              };
            }
            if (sql.includes("FROM meta")) {
              return { value: "2026-12-20T12:00:00Z" };
            }
            if (sql.includes("FROM reviews")) {
              return { cnt: 0, avg_rating: null };
            }
            return null;
          },
          async all() {
            if (sql.includes("FROM models") && sql.includes("is_flagship = 1")) {
              return { results: [d1ModelRow] };
            }
            if (sql.includes("WITH base AS")) {
              return { results: d1MarketRows };
            }
            if (sql.includes("GROUP BY family")) {
              return { results: [{ family: "claude", cnt: 1 }] };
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
    "CF-Connecting-IP": "198.51.100.22",
    "Sec-Fetch-Site": "same-origin",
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

describe("S12 pure helpers: buildMarketIntelSignals & formatStationDossierExtra", () => {
  it("extracts full market intel signals with rounded peakDropPct and excludes excerpt/siblings", () => {
    const signals = buildMarketIntelSignals(RICH_DOSSIER_EXTRA);
    expect(signals).not.toBeNull();
    const parsed = MarketIntelSignalsSchema.parse(signals);
    expect(parsed).toEqual({
      redlines: ["no_refund", "ban_concurrent", "ban_resell"],
      perks: ["checkin_daily", "free_trial"],
      peakRate: 80,
      peakSamples: 12,
      peakDropPct: 20,
      clusterSize: 3,
      priceHikes90d: 2,
      capability: RICH_DOSSIER_EXTRA.capability,
    });
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain(EXCERPT_SECRET);
    expect(serialized).not.toContain(SIBLING_A);
    expect(serialized).not.toContain(SIBLING_B);
    expect(serialized).not.toContain("excerpt");
    expect(serialized).not.toContain("siblings");
  });

  it("enforces sample thresholds (>=3), clusterSize>=2, priceHikes90d>0, non-empty capability, and returns null when empty", () => {
    expect(buildMarketIntelSignals(null)).toBeNull();
    expect(buildMarketIntelSignals(undefined)).toBeNull();
    expect(buildMarketIntelSignals(PLAIN_LEGACY_EXTRA)).toBeNull();

    // Excerpt-only policy & insufficient samples & size<2 & zero hikes & all-null capability -> strictly null
    expect(
      buildMarketIntelSignals({
        policy: { excerpt: "secret.example 公告" },
        ownerCluster: { clusterId: "c1", size: 1 as unknown as number, siblings: ["a.example"] },
        timeOfDay: {
          peakRate: 70,
          peakSamples: 2,
          offpeakRate: 100,
          offpeakSamples: 10,
          priceHikes90d: 0,
        },
        capability: {
          probedAt: "2026-12-20T00:00:00Z",
          model: "claude-sonnet-5-5",
          modelMatch: null,
          toolCallOk: null,
          promptCacheHit: null,
        },
      }),
    ).toBeNull();

    // peakSamples >= 3 but offpeakSamples < 3: emits peakRate & peakSamples without peakDropPct
    expect(
      buildMarketIntelSignals({
        timeOfDay: {
          peakRate: 87.23,
          peakSamples: 5,
          offpeakRate: 99.5,
          offpeakSamples: 2,
        },
      }),
    ).toEqual({ peakRate: 87.23, peakSamples: 5 });

    // Fractional rounding for peakDropPct + false boolean capability metric preserved
    expect(
      buildMarketIntelSignals({
        timeOfDay: {
          peakRate: 87.23,
          peakSamples: 5,
          offpeakRate: 99.5,
          offpeakSamples: 4,
        },
        capability: {
          probedAt: "2026-12-20T01:00:00Z",
          model: "claude-sonnet-5-5",
          modelMatch: false,
        },
      }),
    ).toEqual({
      peakRate: 87.23,
      peakSamples: 5,
      peakDropPct: 12.3,
      capability: {
        probedAt: "2026-12-20T01:00:00Z",
        model: "claude-sonnet-5-5",
        modelMatch: false,
      },
    });
  });

  it("omits policy completely when !revealed if only excerpt exists, and truncates long excerpts to 180 chars", () => {
    const longExcerpt = "A".repeat(220);
    const hidden = formatStationDossierExtra({ policy: { excerpt: longExcerpt } }, false);
    expect(hidden?.policy).toBeUndefined();

    const revealed = formatStationDossierExtra({ policy: { excerpt: longExcerpt } }, true);
    expect(revealed?.policy?.excerpt).toHaveLength(180);
    expect(() => StationDossierExtraSchema.parse(revealed)).not.toThrow();
  });
});

describe("S12 GET /api/v1/sites/:domain four-dimension intel & strict redaction (snapshot & D1)", () => {
  it.each([false, true])(
    "redacts policy.excerpt and ownerCluster.siblings when unauthenticated, and returns full intel when unlocked (useD1Site=%s)",
    async (useD1Site) => {
      const { env } = makeFixture({ useD1Site });
      const token = await encodeSiteToken(RICH_DOMAIN, env);

      // 1. Unauthenticated caller (even with forged ?revealed=1)
      const anon = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}?revealed=1`,
        false,
      );
      expect(anon.status).toBe(200);
      const parsedAnon = SiteDetailResponseSchema.parse(anon.json);
      const anonExtra = parsedAnon.dossierExtra!;

      // Safe intel dimensions are exposed before unlock
      expect(anonExtra.policy).toEqual({
        redlines: ["no_refund", "ban_concurrent", "ban_resell"],
        perks: ["checkin_daily", "free_trial"],
      });
      expect("excerpt" in (anonExtra.policy ?? {})).toBe(false);
      expect(anonExtra.policy?.excerpt).toBeUndefined();

      expect(anonExtra.ownerCluster).toEqual({
        clusterId: "cluster_ops_09",
        size: 3,
        signals: ["same_qq_group", "same_icp_holder"],
      });
      expect("siblings" in (anonExtra.ownerCluster ?? {})).toBe(false);
      expect(anonExtra.ownerCluster?.siblings).toBeUndefined();

      expect(anonExtra.timeOfDay).toEqual(RICH_DOSSIER_EXTRA.timeOfDay);
      expect(anonExtra.capability).toEqual(RICH_DOSSIER_EXTRA.capability);

      // Raw HTTP payload MUST NOT leak excerpt, siblings, fullNotice, URLs, or real domain
      for (const secret of [
        RICH_DOMAIN,
        SIBLING_A,
        SIBLING_B,
        EXCERPT_SECRET,
        "77889900",
        "intel_station_ops",
        "wx_intel_admin",
        "discord.gg/intelstation",
        "docs.intel-station",
      ]) {
        expect(anon.rawText, `Unauthenticated /sites leaked "${secret}"`).not.toContain(secret);
      }

      // 2. Authenticated / unlocked caller receives full policy.excerpt & ownerCluster.siblings
      const authed = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}`,
        true,
      );
      expect(authed.status).toBe(200);
      const parsedAuthed = SiteDetailResponseSchema.parse(authed.json);
      const authedExtra = StationDossierExtraSchema.parse(parsedAuthed.dossierExtra);

      expect(authedExtra.policy).toEqual(RICH_DOSSIER_EXTRA.policy);
      expect(authedExtra.ownerCluster).toEqual(RICH_DOSSIER_EXTRA.ownerCluster);
      expect(authedExtra.timeOfDay).toEqual(RICH_DOSSIER_EXTRA.timeOfDay);
      expect(authedExtra.capability).toEqual(RICH_DOSSIER_EXTRA.capability);
    },
  );
});

describe("S12 GET /api/v1/market row intelSignals & sidecar fallback (snapshot & D1)", () => {
  it.each([false, true])(
    "attaches lightweight intelSignals without siblings/excerpt on both anon and authed calls (useD1Market=%s)",
    async (useD1Market) => {
      const { env } = makeFixture({ useD1Market });

      if (useD1Market) {
        // Confirm snapshot path actually misses and routes to D1
        expect(await queryMarketFromSnapshot(env, { model: "claude-sonnet-5-5" }, 1, 20)).toBeNull();
      }

      for (const authed of [false, true]) {
        const res = await apiGet<Record<string, unknown>>(env, "market?model=claude-sonnet-5-5", authed);
        expect(res.status).toBe(200);
        const parsed = MarketResponseSchema.parse(res.json);

        const richRow = parsed.rows.find((r) => r.name === "IntelStation");
        const plainRow = parsed.rows.find((r) => r.name === "PlainStation");
        expect(richRow).toBeDefined();
        expect(plainRow).toBeDefined();

        expect(richRow?.intelSignals).toEqual<MarketIntelSignals>({
          redlines: ["no_refund", "ban_concurrent", "ban_resell"],
          perks: ["checkin_daily", "free_trial"],
          peakRate: 80,
          peakSamples: 12,
          peakDropPct: 20,
          clusterSize: 3,
          priceHikes90d: 2,
          capability: RICH_DOSSIER_EXTRA.capability,
        });
        expect(plainRow?.intelSignals).toBeNull();

        // /market MUST NEVER leak siblings or excerpt regardless of auth state
        for (const forbidden of [SIBLING_A, SIBLING_B, EXCERPT_SECRET, '"siblings"', '"excerpt"']) {
          expect(res.rawText, `/market (useD1=${useD1Market}, authed=${authed}) leaked ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    },
  );

  it.each([false, true])(
    "degrades gracefully with intelSignals=null when station-dossier-extra.json is absent (useD1Market=%s)",
    async (useD1Market) => {
      const { env } = makeFixture({ useD1Market, omitSidecar: true });
      const res = await apiGet<Record<string, unknown>>(env, "market?model=claude-sonnet-5-5", false);
      expect(res.status).toBe(200);
      const parsed = MarketResponseSchema.parse(res.json);
      expect(parsed.rows.length).toBe(2);
      for (const row of parsed.rows) {
        expect(row.intelSignals).toBeNull();
      }
    },
  );
});

describe("S13 extended capability fingerprint fields (billing/error/concurrency/16k/image)", () => {
  const S13_FULL_CAPABILITY = {
    probedAt: "2026-12-20T14:30:00Z",
    model: "claude-sonnet-5-5",
    modelMatch: true,
    toolCallOk: true,
    promptCacheHit: true,
    thinkingOk: true,
    billingConsistent: false,
    billingRatio: 1.65,
    errorStillCharged: true,
    concurrencyOk: false,
    rateLimited429: true,
    context16kOk: true,
    imageModel: "gpt-image-2.6-flare",
    imageActualPx: "1024x1024",
    imageLatencyMs: 4280,
    ttftMs: 490,
    tps: 62.5,
    source: "s13_probe",
  };

  it("sanitizes all 8 new capability fields and rejects invalid values", () => {
    const raw = {
      capability: {
        probedAt: " 2026-12-20T14:30:00Z ",
        model: " claude-sonnet-5-5 ",
        billingRatio: 1.85,
        errorStillCharged: true,
        concurrencyOk: true,
        rateLimited429: false,
        context16kOk: true,
        imageModel: "  gpt-image-2.6-flare  ",
        imageActualPx: " 1024x1024 ",
        imageLatencyMs: 3199.6,
      },
    } as unknown as RawStationDossierExtra;

    const extra = formatStationDossierExtra(raw, false);
    expect(extra).not.toBeNull();
    const parsedExtra = StationDossierExtraSchema.parse(extra);
    expect(parsedExtra.capability).toEqual({
      probedAt: "2026-12-20T14:30:00Z",
      model: "claude-sonnet-5-5",
      billingRatio: 1.85,
      errorStillCharged: true,
      concurrencyOk: true,
      rateLimited429: false,
      context16kOk: true,
      imageModel: "gpt-image-2.6-flare",
      imageActualPx: "1024x1024",
      imageLatencyMs: 3200,
    });

    const invalidOnly = {
      capability: {
        probedAt: "2026-12-20T14:30:00Z",
        model: "claude-sonnet-5-5",
        billingRatio: -1.5,
        errorStillCharged: "yes",
        concurrencyOk: 1,
        rateLimited429: "true",
        context16kOk: null,
        imageModel: "   ",
        imageActualPx: "",
        imageLatencyMs: -50,
      },
    } as unknown as RawStationDossierExtra;

    // All new fields invalid/null/empty -> buildMarketIntelSignals treats capability as empty -> null
    expect(buildMarketIntelSignals(invalidOnly)).toBeNull();
    const sanitizedInvalid = formatStationDossierExtra(invalidOnly, false);
    expect(sanitizedInvalid?.capability).toEqual({
      probedAt: "2026-12-20T14:30:00Z",
      model: "claude-sonnet-5-5",
      context16kOk: null,
    });
  });

  it("emits capability in buildMarketIntelSignals when ONLY a single new field is present", () => {
    const cases: Array<Record<string, unknown>> = [
      { concurrencyOk: true },
      { imageActualPx: "1024x1024" },
      { errorStillCharged: true },
      { rateLimited429: true },
      { context16kOk: false },
      { billingRatio: 1.4 },
      { imageModel: "gpt-image-2.6-sunburst" },
      { imageLatencyMs: 2800 },
    ];

    for (const metric of cases) {
      const sig = buildMarketIntelSignals({
        capability: {
          probedAt: "2026-12-20T15:00:00Z",
          model: "claude-sonnet-5-5",
          ...metric,
        },
      });
      expect(sig, `expected capability signal for ${JSON.stringify(metric)}`).not.toBeNull();
      const parsed = MarketIntelSignalsSchema.parse(sig);
      expect(parsed.capability).toEqual({
        probedAt: "2026-12-20T15:00:00Z",
        model: "claude-sonnet-5-5",
        ...metric,
      });
    }
  });

  it.each([false, true])(
    "passes through all S13 fields in /api/v1/sites/:domain while enforcing unrevealed redaction (useD1Site=%s)",
    async (useD1Site) => {
      const { env } = makeFixture({
        useD1Site,
        sidecarByDomain: {
          [RICH_DOMAIN]: {
            ...RICH_DOSSIER_EXTRA,
            policy: {
              redlines: ["no_refund", "long_context_surcharge"],
              perks: ["invoice_ready"],
              excerpt: EXCERPT_SECRET,
            },
            capability: S13_FULL_CAPABILITY,
          },
        },
      });
      const token = await encodeSiteToken(RICH_DOMAIN, env);

      const anon = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}?revealed=1`,
        false,
      );
      expect(anon.status).toBe(200);
      const parsedAnon = SiteDetailResponseSchema.parse(anon.json);
      expect(parsedAnon.dossierExtra?.capability).toEqual(S13_FULL_CAPABILITY);
      expect(parsedAnon.dossierExtra?.policy).toEqual({
        redlines: ["no_refund", "long_context_surcharge"],
        perks: ["invoice_ready"],
      });
      for (const secret of [RICH_DOMAIN, SIBLING_A, SIBLING_B, EXCERPT_SECRET, "77889900"]) {
        expect(anon.rawText, `Unauthenticated S13 /sites leaked "${secret}"`).not.toContain(secret);
      }

      const authed = await apiGet<{ ok: true; dossierExtra: StationDossierExtra }>(
        env,
        `sites/${encodeURIComponent(token)}`,
        true,
      );
      expect(authed.status).toBe(200);
      const parsedAuthed = SiteDetailResponseSchema.parse(authed.json);
      expect(parsedAuthed.dossierExtra?.capability).toEqual(S13_FULL_CAPABILITY);
      expect(parsedAuthed.dossierExtra?.policy?.excerpt).toBe(EXCERPT_SECRET);
      expect(parsedAuthed.dossierExtra?.ownerCluster?.siblings).toEqual([SIBLING_A, SIBLING_B]);
    },
  );

  it.each([false, true])(
    "passes through S13 capability fields (including new-field-only probes) in /api/v1/market without leaking secrets (useD1Market=%s)",
    async (useD1Market) => {
      const { env } = makeFixture({
        useD1Market,
        sidecarByDomain: {
          [RICH_DOMAIN]: {
            ...RICH_DOSSIER_EXTRA,
            policy: {
              redlines: ["long_context_surcharge"],
              excerpt: EXCERPT_SECRET,
            },
            capability: S13_FULL_CAPABILITY,
          },
          [PLAIN_DOMAIN]: {
            capability: {
              probedAt: "2026-12-20T15:10:00Z",
              model: "gpt-image-2.6-flare",
              concurrencyOk: true,
              imageActualPx: "1024x1024",
              imageModel: "gpt-image-2.6-flare",
              imageLatencyMs: 3100,
            },
          },
        },
      });

      for (const authed of [false, true]) {
        const res = await apiGet<Record<string, unknown>>(env, "market?model=claude-sonnet-5-5", authed);
        expect(res.status).toBe(200);
        const parsed = MarketResponseSchema.parse(res.json);

        const richRow = parsed.rows.find((r) => r.name === "IntelStation");
        const plainRow = parsed.rows.find((r) => r.name === "PlainStation");

        expect(richRow?.intelSignals?.capability).toEqual(S13_FULL_CAPABILITY);
        expect(richRow?.intelSignals?.redlines).toEqual(["long_context_surcharge"]);
        expect(plainRow?.intelSignals?.capability).toEqual({
          probedAt: "2026-12-20T15:10:00Z",
          model: "gpt-image-2.6-flare",
          concurrencyOk: true,
          imageActualPx: "1024x1024",
          imageModel: "gpt-image-2.6-flare",
          imageLatencyMs: 3100,
        });

        for (const forbidden of [SIBLING_A, SIBLING_B, EXCERPT_SECRET, '"siblings"', '"excerpt"']) {
          expect(res.rawText, `S13 /market (useD1=${useD1Market}, authed=${authed}) leaked ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    },
  );
});

describe("S14 capability proofs in /api/v1/market and /api/v1/trust", () => {
  const S14_URL_LEAK = "https://internal-probe-endpoint.secret.invalid/v1/chat";
  const S14_COOKIE_LEAK = "session=super_secret_cookie_val";
  const S14_SECRET_LEAK = "sk-ant-secret-key-999999";
  const S14_SIBLING_LEAK = "s14-hidden-sibling.example";
  const S14_EXCERPT_LEAK = "内部风控摘录：请勿公开此条规则";

  function makeStationRow(
    domain: string,
    name: string,
    score: number,
    opts?: { status?: string; flags?: number; verifLevel?: string },
  ) {
    return [
      domain,
      name,
      score >= 85 ? "A" : "B",
      score,
      1,
      opts?.status ?? "active",
      opts?.flags ?? 16,
      opts?.flags && (opts.flags & 1) !== 0 ? "flagged_for_test" : null,
      99.0,
      500,
      900,
      "oooooooooooo",
      50000,
      300,
      92,
      70,
      50,
      1.0,
      opts?.verifLevel ?? "L1",
      null,
      null,
      null,
      100,
      2,
      70,
      20,
      2.0,
      10.0,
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
      `https://${domain}`,
      null,
    ];
  }

  function makeS14Fixture() {
    const stationRows = [
      makeStationRow("pass-rich.example", "PassRich", 86, { verifLevel: "L2+" }), // 0
      makeStationRow("pass-image-only.example", "PassImage", 95, { verifLevel: "L1" }), // 1
      makeStationRow("pass-billing-only.example", "PassBilling", 82, { verifLevel: "L2+" }), // 2
      makeStationRow("risk-errcharge.example", "RiskErrCharge", 70, { verifLevel: "L1" }), // 3
      makeStationRow("risk-overbill.example", "RiskOverbill", 92, { verifLevel: "L2+" }), // 4
      makeStationRow("risk-mismatch.example", "RiskMismatch", 65, { flags: 1, verifLevel: "L0" }), // 5 (flagged)
      makeStationRow("risk-tool.example", "RiskTool", 88, { verifLevel: "L1" }), // 6
      makeStationRow("risk-rate429.example", "Risk429", 90, { verifLevel: "L1" }), // 7
      makeStationRow("risk-ctx16k.example", "RiskCtx16k", 99, { verifLevel: "L1" }), // 8
      makeStationRow("unprobed.example", "Unprobed", 85, { verifLevel: "L1" }), // 9
      makeStationRow("closed-risk.example", "ClosedRisk", 40, { status: "closed", verifLevel: "L0" }), // 10
    ];

    const sidecarByDomain: Record<string, RawStationDossierExtra> = {
      "pass-rich.example": {
        fullNotice: S14_EXCERPT_LEAK,
        docsUrl: S14_URL_LEAK,
        policy: { redlines: ["no_refund"], excerpt: S14_EXCERPT_LEAK },
        ownerCluster: { clusterId: "c_s14", size: 2, siblings: [S14_SIBLING_LEAK] },
        capability: {
          probedAt: "2026-12-20T18:00:00Z",
          model: "claude-sonnet-5-5",
          modelMatch: true,
          billingConsistent: true,
          billingRatio: 1.01,
          errorStillCharged: false,
          toolCallOk: true,
          promptCacheHit: true,
          concurrencyOk: true,
          rateLimited429: false,
          context16kOk: true,
          thinkingOk: true,
          imageModel: "gpt-image-2.6-flare",
          imageActualPx: "1024x1024",
          imageLatencyMs: 3200,
          ttftMs: 420,
          tps: 65.2,
          source: "radar_cap_probe",
          url: S14_URL_LEAK,
          secret: S14_SECRET_LEAK,
          cookie: S14_COOKIE_LEAK,
          siblings: [S14_SIBLING_LEAK],
          excerpt: S14_EXCERPT_LEAK,
        } as unknown as RawStationDossierExtra["capability"],
      },
      "pass-image-only.example": {
        capability: {
          probedAt: "2026-12-20T18:05:00Z",
          model: "gpt-image-2.6-flare",
          billingConsistent: null,
          toolCallOk: null,
          imageModel: "gpt-image-2.6-flare",
          imageActualPx: "2048x2048",
          imageLatencyMs: 2800,
          source: "radar_cap_probe",
        },
      },
      "pass-billing-only.example": {
        capability: {
          probedAt: "2026-12-20T18:10:00Z",
          model: "claude-sonnet-5-5",
          billingConsistent: true,
          toolCallOk: true,
          promptCacheHit: null,
          source: "radar_cap_probe",
        },
      },
      "risk-errcharge.example": {
        policy: { excerpt: S14_EXCERPT_LEAK },
        ownerCluster: { clusterId: "c_risk", size: 2, siblings: [S14_SIBLING_LEAK] },
        capability: {
          probedAt: "2026-12-20T18:15:00Z",
          model: "claude-sonnet-5-5",
          errorStillCharged: true,
          billingConsistent: true,
          toolCallOk: true,
          source: "radar_cap_probe",
          url: S14_URL_LEAK,
          secret: S14_SECRET_LEAK,
          cookie: S14_COOKIE_LEAK,
          siblings: [S14_SIBLING_LEAK],
          excerpt: S14_EXCERPT_LEAK,
        } as unknown as RawStationDossierExtra["capability"],
      },
      "risk-overbill.example": {
        capability: {
          probedAt: "2026-12-20T18:20:00Z",
          model: "claude-sonnet-5-5",
          billingConsistent: false,
          billingRatio: 2.1,
          promptCacheHit: true,
          imageModel: "gpt-image-2.6-sunburst",
          imageActualPx: "1024x1024",
          source: "radar_cap_probe",
        },
      },
      "risk-mismatch.example": {
        capability: {
          probedAt: "2026-12-20T18:25:00Z",
          model: "claude-sonnet-5-5",
          modelMatch: false,
          source: "radar_cap_probe",
        },
      },
      "risk-tool.example": {
        capability: {
          probedAt: "2026-12-20T18:30:00Z",
          model: "claude-sonnet-5-5",
          billingConsistent: true,
          context16kOk: true,
          toolCallOk: false,
          source: "radar_cap_probe",
        },
      },
      "risk-rate429.example": {
        capability: {
          probedAt: "2026-12-20T18:35:00Z",
          model: "claude-sonnet-5-5",
          billingConsistent: true,
          toolCallOk: true,
          concurrencyOk: false,
          rateLimited429: true,
          source: "radar_cap_probe",
        },
      },
      "risk-ctx16k.example": {
        capability: {
          probedAt: "2026-12-20T18:40:00Z",
          model: "claude-sonnet-5-5",
          billingConsistent: true,
          toolCallOk: true,
          concurrencyOk: true,
          context16kOk: false,
          source: "radar_cap_probe",
        },
      },
      "closed-risk.example": {
        capability: {
          probedAt: "2026-12-20T18:45:00Z",
          model: "claude-sonnet-5-5",
          rateLimited429: true,
          errorStillCharged: false,
          source: "radar_cap_probe",
        },
      },
    };

    const docs: Record<string, unknown> = {
      "core.json": {
        schema: 1,
        dataVersion: "s14",
        updatedAt: "2026-12-20T19:00:00Z",
        corpus: {
          totalIndexed: stationRows.length,
          activeGateways: 10,
          pricedStations: 9,
          totalModels: 1,
          verifiedStations: 3,
          flaggedStations: 1,
          freeStations: 0,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 9,
            officialInCny: 13.34,
            officialOutCny: 66.7,
            officialCacheCny: 0.667,
            medianMonthlyCny: 22,
          },
        ],
        families: [{ id: "claude", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "stations.json": {
        schema: 1,
        rows: stationRows,
      },
      "models.json": {
        schema: 1,
        rows: [
          [
            "claude-sonnet-5-5",
            "claude-sonnet-5-5",
            "Claude Sonnet 5.5",
            "claude",
            1,
            13.34,
            66.7,
            0.667,
            9,
            22,
            20,
            "pass-rich.example",
            "pass-rich.example",
          ],
        ],
      },
      "market-claude-sonnet-5-5.json": {
        slug: "claude-sonnet-5-5",
        rows: [0, 1, 2, 3, 4, 6, 7, 8, 9].map((idx) => [idx, "default", 1, 0, 0, 2.0, 10.0, 0.2, null, 20.0 + idx, 75, 0]),
      },
      "station-dossier-extra.json": {
        schema: "station_dossier_extra_v1",
        generatedAt: "2026-12-20T19:00:00Z",
        byDomain: sidecarByDomain,
      },
    };

    const env = {
      SHIELD_SECRET: "s14-cap-secret",
      SITE_ORIGIN: ORIGIN,
      SITE_NAME: "RelayPrice",
      ASSETS: {
        async fetch(req: Request) {
          const pathname = new URL(req.url).pathname;
          const name = pathname.replace(/^\/_internal_snap\//, "");
          return docs[name] ? Response.json(docs[name]) : new Response(null, { status: 404 });
        },
      } as unknown as Fetcher,
      AUTH_KV: {
        async get() {
          return null;
        },
        async put() {},
        async delete() {},
      } as unknown as KVNamespace,
    } as unknown as Env;

    return { env };
  }

  it("predicates and sanitizePublicCapability enforce exact rules and strip null/unsafe fields", () => {
    expect(isCapSevereFail({ probedAt: "t", model: "m", errorStillCharged: true })).toBe(true);
    expect(isCapSevereFail({ probedAt: "t", model: "m", billingConsistent: false })).toBe(true);
    expect(isCapSevereFail({ probedAt: "t", model: "m", modelMatch: false })).toBe(true);
    expect(isCapSevereFail({ probedAt: "t", model: "m", toolCallOk: false, rateLimited429: true })).toBe(false);

    expect(isCapAnyRisk({ probedAt: "t", model: "m", toolCallOk: false })).toBe(true);
    expect(isCapAnyRisk({ probedAt: "t", model: "m", rateLimited429: true })).toBe(true);
    expect(isCapAnyRisk({ probedAt: "t", model: "m", context16kOk: false })).toBe(true);
    expect(isCapAnyRisk({ probedAt: "t", model: "m", billingConsistent: true })).toBe(false);

    expect(isCapVerifiedPass({ probedAt: "t", model: "m", billingConsistent: true, errorStillCharged: true })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", imageActualPx: "1024x1024", billingConsistent: false })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", billingConsistent: true, context16kOk: false })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", billingConsistent: true, toolCallOk: false })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", billingConsistent: true, rateLimited429: true })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", imageActualPx: "1024x1024", context16kOk: false })).toBe(false);
    expect(isCapVerifiedPass({ probedAt: "t", model: "m", imageActualPx: "1024x1024" })).toBe(true);

    const cleaned = sanitizePublicCapability({
      probedAt: "2026-12-20T18:00:00Z",
      model: "claude-sonnet-5-5",
      billingConsistent: true,
      billingRatio: null,
      toolCallOk: undefined,
      imageActualPx: "1024x1024",
      url: S14_URL_LEAK,
      secret: S14_SECRET_LEAK,
      cookie: S14_COOKIE_LEAK,
      siblings: [S14_SIBLING_LEAK],
      excerpt: S14_EXCERPT_LEAK,
    });
    expect(cleaned).toEqual({
      probedAt: "2026-12-20T18:00:00Z",
      model: "claude-sonnet-5-5",
      billingConsistent: true,
      imageActualPx: "1024x1024",
    });
    expect("billingRatio" in (cleaned ?? {})).toBe(false);
    const cleanedStr = JSON.stringify(cleaned);
    for (const forbidden of [S14_URL_LEAK, S14_SECRET_LEAK, S14_COOKIE_LEAK, S14_SIBLING_LEAK, S14_EXCERPT_LEAK]) {
      expect(cleanedStr).not.toContain(forbidden);
    }
  });

  it("queryMarketFromSnapshot and /api/v1/market support onlyCapVerified=1 and return accurate probeHighlights with zero leak", async () => {
    const { env } = makeS14Fixture();

    const snapRes = await queryMarketFromSnapshot(
      env,
      { model: "claude-sonnet-5-5", onlyCapVerified: "1" },
      1,
      20,
    );
    expect(snapRes).not.toBeNull();
    const snapRows = snapRes!.rows as Array<{ name: string; domain: string }>;
    const snapNames = snapRows.map((r) => r.name).sort();
    expect(snapNames).toEqual(["PassBilling", "PassImage", "PassRich"]);
    expect(snapNames).not.toContain("RiskErrCharge");
    expect(snapNames).not.toContain("RiskOverbill");
    expect(snapNames).not.toContain("RiskTool");
    expect(snapNames).not.toContain("Risk429");
    expect(snapNames).not.toContain("RiskCtx16k");
    expect(snapNames).not.toContain("Unprobed");

    expect(snapRes!.probeHighlights).toEqual({
      modelCapVerified: 3,
      globalProbed: 9,
      globalBillingPass: 6,
      globalImagePx: 3,
      globalPitfalls: 6,
    });

    // End-to-end HTTP route forwards onlyCapVerified and emits zero leaks
    const httpRes = await apiGet<{
      rows: Array<{ name: string; domain: string }>;
      probeHighlights: {
        modelCapVerified: number;
        globalProbed: number;
        globalBillingPass: number;
        globalImagePx: number;
        globalPitfalls: number;
      };
    }>(env, "market?model=claude-sonnet-5-5&onlyCapVerified=1", false);
    expect(httpRes.status).toBe(200);
    expect(() => MarketResponseSchema.parse(httpRes.json)).not.toThrow();
    const httpNames = httpRes.json.rows.map((r) => r.name).sort();
    expect(httpNames).toEqual(["PassBilling", "PassImage", "PassRich"]);
    expect(httpNames).not.toContain("RiskTool");
    expect(httpNames).not.toContain("Risk429");
    expect(httpNames).not.toContain("RiskCtx16k");
    expect(httpRes.json.probeHighlights).toEqual({
      modelCapVerified: 3,
      globalProbed: 9,
      globalBillingPass: 6,
      globalImagePx: 3,
      globalPitfalls: 6,
    });
    for (const forbidden of [
      "pass-rich.example",
      "risk-errcharge.example",
      S14_URL_LEAK,
      S14_SECRET_LEAK,
      S14_COOKIE_LEAK,
      S14_SIBLING_LEAK,
      S14_EXCERPT_LEAK,
      '"siblings"',
      '"excerpt"',
    ]) {
      expect(httpRes.rawText, `/market leaked ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("queryTrustFromSnapshot and /api/v1/trust tab=probe_risk sorts by severity, filters by kind, masks domains, and never leaks secrets", async () => {
    const { env } = makeS14Fixture();

    const riskAll = await queryTrustFromSnapshot(env, "probe_risk", 1, 25);
    expect(riskAll).not.toBeNull();
    expect(riskAll!.tab).toBe("probe_risk");
    expect(riskAll!.kind).toBe("all");
    const riskRows = riskAll!.rows as Array<{
      name: string;
      domain: string;
      siteToken: string;
      capability: Record<string, unknown> | null;
    }>;
    // Severity rank ASC: errcharge(1) -> overbill(2) -> mismatch(3) -> tool(4) -> rate429(5, score 90 then 40) -> ctx16k(6)
    expect(riskRows.map((r) => r.name)).toEqual([
      "RiskErrCharge",
      "RiskOverbill",
      "RiskMismatch",
      "RiskTool",
      "Risk429",
      "ClosedRisk",
      "RiskCtx16k",
    ]);

    for (const row of riskRows) {
      expect(row.domain).toContain("***");
      expect(row.domain).not.toMatch(/^(?:risk-|closed-)/);
      expect(row.siteToken).toBeTruthy();
      expect(row.capability).not.toBeNull();
    }

    const overbill = await queryTrustFromSnapshot(env, "probe_risk", 1, 25, undefined, "overbill");
    expect((overbill!.rows as Array<{ name: string }>).map((r) => r.name)).toEqual(["RiskOverbill"]);
    expect(overbill!.kind).toBe("overbill");

    const errcharge = await queryTrustFromSnapshot(env, "probe_risk", 1, 25, undefined, "errcharge");
    expect((errcharge!.rows as Array<{ name: string }>).map((r) => r.name)).toEqual(["RiskErrCharge"]);

    const rate429 = await queryTrustFromSnapshot(env, "probe_risk", 1, 25, undefined, "rate429");
    expect((rate429!.rows as Array<{ name: string }>).map((r) => r.name)).toEqual(["Risk429", "ClosedRisk"]);

    // End-to-end HTTP /api/v1/trust?tab=probe_risk&kind=errcharge
    const httpRisk = await apiGet<{
      ok: true;
      tab: string;
      kind: string;
      rows: Array<{ name: string; domain: string; siteToken: string; capability: Record<string, unknown> | null }>;
    }>(env, "trust?tab=probe_risk&kind=errcharge", false);
    expect(httpRisk.status).toBe(200);
    expect(httpRisk.json.tab).toBe("probe_risk");
    expect(httpRisk.json.kind).toBe("errcharge");
    expect(httpRisk.json.rows.map((r) => r.name)).toEqual(["RiskErrCharge"]);
    expect(httpRisk.json.rows[0]?.capability?.errorStillCharged).toBe(true);

    const rawAll = JSON.stringify(riskAll) + httpRisk.rawText;
    for (const forbidden of [
      "risk-errcharge.example",
      "risk-overbill.example",
      "risk-mismatch.example",
      S14_URL_LEAK,
      S14_SECRET_LEAK,
      S14_COOKIE_LEAK,
      S14_SIBLING_LEAK,
      S14_EXCERPT_LEAK,
      '"siblings"',
      '"excerpt"',
    ]) {
      expect(rawAll, `/trust probe_risk leaked ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("queryTrustFromSnapshot and /api/v1/trust tab=probe_pass sorts by proof richness, filters by kind, excludes severe fails, and returns accurate breakdowns", async () => {
    const { env } = makeS14Fixture();

    const passAll = await queryTrustFromSnapshot(env, "probe_pass", 1, 25);
    expect(passAll).not.toBeNull();
    const passRows = passAll!.rows as Array<{
      name: string;
      domain: string;
      siteToken: string;
      capability: Record<string, unknown> | null;
    }>;
    // Proof richness DESC: PassRich(9) > PassBilling(3) > PassImage(2, despite highest score 95)
    expect(passRows.map((r) => r.name)).toEqual(["PassRich", "PassBilling", "PassImage"]);
    // Any caught risk (including toolCallOk=false, rateLimited429=true, context16kOk=false) MUST be excluded from probe_pass even if billingConsistent=true
    expect(passRows.map((r) => r.name)).not.toContain("RiskErrCharge");
    expect(passRows.map((r) => r.name)).not.toContain("RiskOverbill");
    expect(passRows.map((r) => r.name)).not.toContain("RiskTool");
    expect(passRows.map((r) => r.name)).not.toContain("Risk429");
    expect(passRows.map((r) => r.name)).not.toContain("RiskCtx16k");

    // Null keys omitted from sanitized capability
    const imageRow = passRows.find((r) => r.name === "PassImage");
    expect(imageRow?.capability).toEqual({
      probedAt: "2026-12-20T18:05:00Z",
      model: "gpt-image-2.6-flare",
      imageModel: "gpt-image-2.6-flare",
      imageActualPx: "2048x2048",
      imageLatencyMs: 2800,
      source: "radar_cap_probe",
    });
    expect("billingConsistent" in (imageRow?.capability ?? {})).toBe(false);

    expect(passAll!.counts).toEqual({
      verified: 3,
      flagged: 1,
      free: 0,
      probeRisk: 7,
      probePass: 3,
      probeRiskBreakdown: {
        overbill: 1,
        errcharge: 1,
        rate429: 2,
        ctx16k: 1,
        tool: 1,
        mismatch: 1,
      },
      probePassBreakdown: {
        billing: 2,
        cache: 1,
        ctx16k: 1,
        image: 2,
      },
    });

    const imageOnly = await queryTrustFromSnapshot(env, "probe_pass", 1, 25, undefined, "image");
    expect((imageOnly!.rows as Array<{ name: string }>).map((r) => r.name)).toEqual(["PassRich", "PassImage"]);

    const billingOnly = await queryTrustFromSnapshot(env, "probe_pass", 1, 25, undefined, "billing");
    expect((billingOnly!.rows as Array<{ name: string }>).map((r) => r.name)).toEqual(["PassRich", "PassBilling"]);

    // End-to-end HTTP route for probe_pass?kind=image and legacy verified tab compatibility
    const httpImg = await apiGet<{
      ok: true;
      tab: string;
      kind: string;
      rows: Array<{ name: string; capability: Record<string, unknown> | null }>;
    }>(env, "trust?tab=probe_pass&kind=image", false);
    expect(httpImg.status).toBe(200);
    expect(httpImg.json.kind).toBe("image");
    expect(httpImg.json.rows.map((r) => r.name)).toEqual(["PassRich", "PassImage"]);

    const httpVerified = await apiGet<{
      ok: true;
      tab: string;
      rows: Array<{ name: string; capability: Record<string, unknown> | null }>;
    }>(env, "trust?tab=verified", false);
    expect(httpVerified.status).toBe(200);
    expect(httpVerified.json.tab).toBe("verified");
    expect(httpVerified.json.rows.map((r) => r.name)).toEqual(["RiskOverbill", "PassRich", "PassBilling"]);
    expect(httpVerified.json.rows.find((r) => r.name === "PassRich")?.capability?.billingConsistent).toBe(true);
  });
});

describe("S16 querySiteQuotesFromSnapshot & GET /api/v1/sites/:domain/quotes fallback", () => {
  const S16_DOMAIN = "b.apiyi-snap.example";

  function makeS16QuotesFixture(dbMode: "empty_d1" | "missing_db" | "quota_error") {
    const freshIso = "2026-12-20T12:00:00Z";
    const docs: Record<string, unknown> = {
      "core.json": {
        schema: 1,
        dataVersion: "s16",
        updatedAt: freshIso,
        corpus: {
          totalIndexed: 1,
          activeGateways: 1,
          pricedStations: 1,
          totalModels: 3,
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
            medianMonthlyCny: 22,
          },
          {
            slug: "gpt-6-astra",
            canonical: "gpt-6-astra",
            displayName: "GPT-6 Astra",
            family: "gpt",
            stationCount: 1,
            officialInCny: 20,
            officialOutCny: 80,
            officialCacheCny: 2,
            medianMonthlyCny: 40,
          },
          {
            slug: "deepseek-v4.1-flash",
            canonical: "deepseek-v4.1-flash",
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: 1,
            officialInCny: 2,
            officialOutCny: 8,
            officialCacheCny: 0.2,
            medianMonthlyCny: 10,
          },
        ],
        families: [
          { id: "claude", count: 1 },
          { id: "gpt", count: 1 },
          { id: "deepseek", count: 1 },
        ],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "stations.json": {
        schema: 1,
        rows: [
          [
            S16_DOMAIN,
            "ApiyiSnap",
            "B",
            78,
            1,
            "active",
            24,
            null,
            99.1,
            510,
            900,
            "oooooooooooo",
            50000,
            400,
            95,
            60,
            40,
            7.3,
            "L1",
            null,
            null,
            null,
            269,
            17,
            70,
            84.99,
            13.3,
            66.5,
            89.46,
            14,
            70,
            10.84,
            1.995,
            7.98,
            "90,90,90,90,90,90,90",
            freshIso,
            freshIso,
            null,
            0,
            null,
            `https://${S16_DOMAIN}`,
            "¥1 = $1 额度",
          ],
        ],
      },
      "models.json": {
        schema: 1,
        rows: [
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 13.34, 66.7, 0.667, 1, 22, 10, S16_DOMAIN, S16_DOMAIN],
          ["gpt-6-astra", "gpt-6-astra", "GPT-6 Astra", "gpt", 1, 20, 80, 2, 1, 40, 20, S16_DOMAIN, S16_DOMAIN],
          ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 1, 10, 5, S16_DOMAIN, S16_DOMAIN],
        ],
      },
      "market-claude-sonnet-5-5.json": {
        slug: "claude-sonnet-5-5",
        rows: [
          // standard official-direct group (monthly = 73.0 -> FX scaled 1/7.3 = 10.0)
          [0, "official-direct", 1, 0, 0, 14.6, 73.0, 1.46, null, 73.0, 50, 0],
          // caveat reverse group (monthly = 36.5 -> FX scaled 1/7.3 = 5.0)
          [0, "ClaudeCodeReverse", 0.5, 1, 0, 7.3, 36.5, 0.73, null, 36.5, 75, 0],
        ],
      },
      "market-gpt-6-astra.json": {
        slug: "gpt-6-astra",
        rows: [
          // standard default group (monthly = 146.0 -> FX scaled 1/7.3 = 20.0)
          [0, "default", 1, 0, 0, 29.2, 146.0, 2.92, null, 146.0, 40, 0],
        ],
      },
      "market-deepseek-v4.1-flash.json": {
        slug: "deepseek-v4.1-flash",
        rows: [
          // standard call-priced row (monthly = null -> sorts last with 999999; call_cny = 0.73 -> 0.1)
          [0, "default", 0.8, 0, 1, null, null, null, 0.73, null, null, 0],
        ],
      },
      "evidence-stations.json": {
        schema: 3,
        trackedModels: ["claude-sonnet-5-5", "gpt-6-astra", "deepseek-v4.1-flash"],
        s: {
          [S16_DOMAIN]: [
            5,
            freshIso,
            "OPEN",
            null,
            freshIso,
            "VERIFIED",
            1.0,
            "LOW_ENTRY",
            0,
            ["alipay"],
            "FULL",
            "文档",
            null,
            freshIso,
            1.0,
            0,
            0,
            null,
            null,
            null,
            [],
            [
              ["official-direct", 1, 0, "官转直连 高缓存命中"],
              ["ClaudeCodeReverse", 0.5, 0, "Claude 逆向特价渠道"],
            ],
            "1:1",
          ],
        },
      },
    };

    const emptyD1 = {
      prepare(_sql: string) {
        return {
          bind(..._args: unknown[]) {
            return this;
          },
          async first() {
            return { cnt: 0 };
          },
          async all() {
            return { results: [] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const quotaD1 = {
      prepare(_sql: string) {
        return {
          bind(..._args: unknown[]) {
            return this;
          },
          async first() {
            throw new Error("D1_ERROR: exceeded daily read limit");
          },
          async all() {
            throw new Error("D1_ERROR: exceeded daily read limit");
          },
          async run() {
            throw new Error("D1_ERROR: exceeded daily read limit");
          },
        };
      },
    } as unknown as D1Database;

    const env = {
      SHIELD_SECRET: "s16-quotes-secret",
      SITE_ORIGIN: ORIGIN,
      SITE_NAME: "RelayPrice",
      ASSETS: {
        async fetch(req: Request) {
          const pathname = new URL(req.url).pathname;
          const name = pathname.replace(/^\/_internal_snap\//, "");
          return docs[name] ? Response.json(docs[name]) : new Response(null, { status: 404 });
        },
      } as unknown as Fetcher,
      AUTH_KV: {
        async get() {
          return null;
        },
        async put() {},
        async delete() {},
      } as unknown as KVNamespace,
      ...(dbMode === "empty_d1" ? { DB: emptyD1 } : dbMode === "quota_error" ? { DB: quotaD1 } : {}),
    } as unknown as Env;

    return { env };
  }

  it("querySiteQuotesFromSnapshot applies q/lane/group filters, FX scaling, channelTags, deterministic sorting, and domain masking", async () => {
    const { env } = makeS16QuotesFixture("missing_db");

    const allRes = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20)) as {
      ok: boolean;
      domain: string;
      siteToken: string;
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
      rows: Array<{
        model_slug: string;
        canonical: string;
        display_name: string;
        lane: string;
        group_name: string;
        kind: string;
        input_cny: number | null;
        output_cny: number | null;
        cache_cny: number | null;
        call_cny: number | null;
        monthly_cny: number | null;
        channelTags: string[];
      }>;
    };

    expect(allRes).not.toBeNull();
    expect(allRes.ok).toBe(true);
    expect(allRes.domain).toContain("***");
    expect(allRes.domain).not.toContain(S16_DOMAIN);
    expect(allRes.siteToken).toBeTruthy();
    expect(allRes.pagination).toEqual({ page: 1, pageSize: 20, total: 4, totalPages: 1 });

    // Sorted by is_anomaly ASC, monthly_cny ?? 999999 ASC, model_slug ASC
    expect(allRes.rows.map((r) => `${r.model_slug}@${r.group_name}`)).toEqual([
      "claude-sonnet-5-5@ClaudeCodeReverse", // monthly 5.0
      "claude-sonnet-5-5@official-direct", // monthly 10.0
      "gpt-6-astra@default", // monthly 20.0
      "deepseek-v4.1-flash@default", // monthly null (999999)
    ]);

    // FX scaling (7.3 -> 1.0 => / 7.3) & channelTags
    const officialRow = allRes.rows.find((r) => r.group_name === "official-direct")!;
    expect(officialRow.input_cny).toBe(2);
    expect(officialRow.output_cny).toBe(10);
    expect(officialRow.cache_cny).toBe(0.2);
    expect(officialRow.monthly_cny).toBe(10);
    expect(officialRow.channelTags).toEqual(expect.arrayContaining(["official_direct", "high_cache"]));

    const callRow = allRes.rows.find((r) => r.model_slug === "deepseek-v4.1-flash")!;
    expect(callRow.kind).toBe("call");
    expect(callRow.call_cny).toBe(0.1);
    expect(callRow.monthly_cny).toBeNull();

    // Filter by lane
    const caveatOnly = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20, { lane: "caveat" })) as typeof allRes;
    expect(caveatOnly.pagination.total).toBe(1);
    expect(caveatOnly.rows[0]?.group_name).toBe("ClaudeCodeReverse");
    expect(caveatOnly.rows[0]?.monthly_cny).toBe(5);
    expect(caveatOnly.rows[0]?.channelTags).toContain("official_reverse");

    // Filter by group (case-insensitive)
    const groupOnly = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20, {
      group: "claudecodereverse",
    })) as typeof allRes;
    expect(groupOnly.pagination.total).toBe(1);
    expect(groupOnly.rows[0]?.group_name).toBe("ClaudeCodeReverse");

    // Filter by q (matches display_name / canonical / model_slug / group_name)
    const qByDisplay = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20, { q: "astra" })) as typeof allRes;
    expect(qByDisplay.pagination.total).toBe(1);
    expect(qByDisplay.rows[0]?.model_slug).toBe("gpt-6-astra");

    const qByGroup = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20, { q: "official-direct" })) as typeof allRes;
    expect(qByGroup.pagination.total).toBe(1);
    expect(qByGroup.rows[0]?.group_name).toBe("official-direct");

    // Combined filters + no-match case
    const noMatch = (await querySiteQuotesFromSnapshot(env, S16_DOMAIN, 1, 20, {
      lane: "standard",
      group: "ClaudeCodeReverse",
    })) as typeof allRes;
    expect(noMatch.pagination).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
    expect(noMatch.rows).toEqual([]);
  });

  it.each(["empty_d1", "missing_db", "quota_error"] as const)(
    "GET /api/v1/sites/:domain/quotes falls back to snapshot quotes with filters when dbMode=%s",
    async (dbMode) => {
      const { env } = makeS16QuotesFixture(dbMode);
      const token = await encodeSiteToken(S16_DOMAIN, env);

      const allRes = await apiGet<{
        ok: true;
        domain: string;
        siteToken: string;
        pagination: { page: number; pageSize: number; total: number; totalPages: number };
        rows: Array<{ model_slug: string; group_name: string; lane: string; monthly_cny: number | null; channelTags: string[] }>;
      }>(env, `sites/${encodeURIComponent(token)}/quotes`, false);

      expect(allRes.status).toBe(200);
      expect(allRes.json.ok).toBe(true);
      expect(allRes.json.domain).toContain("***");
      expect(allRes.rawText).not.toContain(S16_DOMAIN);
      expect(allRes.json.siteToken).toBeTruthy();
      expect(allRes.json.pagination.total).toBe(4);
      expect(allRes.json.rows.length).toBe(4);
      expect(allRes.json.rows.map((r) => `${r.model_slug}@${r.group_name}`)).toEqual([
        "claude-sonnet-5-5@ClaudeCodeReverse",
        "claude-sonnet-5-5@official-direct",
        "gpt-6-astra@default",
        "deepseek-v4.1-flash@default",
      ]);

      // Filters propagate through D1-empty / missing-DB / quota-error fallback
      const filtered = await apiGet<typeof allRes.json>(
        env,
        `sites/${encodeURIComponent(token)}/quotes?lane=caveat&group=ClaudeCodeReverse&q=sonnet`,
        false,
      );
      expect(filtered.status).toBe(200);
      expect(filtered.json.pagination.total).toBe(1);
      expect(filtered.json.rows[0]?.group_name).toBe("ClaudeCodeReverse");
      expect(filtered.json.rows[0]?.lane).toBe("caveat");
      expect(filtered.json.rows[0]?.monthly_cny).toBe(5);
      expect(filtered.json.rows[0]?.channelTags).toContain("official_reverse");
    },
  );
});
