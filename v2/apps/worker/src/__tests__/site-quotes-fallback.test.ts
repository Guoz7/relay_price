import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../env.js";
import {
  MAX_SITE_QUOTE_SHARDS,
  fnv1a32,
  loadSiteQuotesShard,
  querySiteDetailFromSnapshot,
  querySiteQuotesFromSnapshot,
  resetSnapshotCacheForTests,
  siteQuotesShardName,
  type SiteQuoteTuple,
} from "../lib/snapshot.js";
import { encodeSiteToken } from "../lib/shield.js";
import { siteRoutes } from "../routes/sites.js";

const FNV_PARITY_VECTORS: ReadonlyArray<readonly [string, number, string]> = [
  ["b.apiyi.com", 0xd512345a, "site-quotes-1a.json"],
  ["aiapi.world", 0x657c0f57, "site-quotes-17.json"],
  ["aiproapi.com", 0x18704fa9, "site-quotes-09.json"],
  ["go.sbgpt.site", 0xc8aeaa04, "site-quotes-04.json"],
  ["agentied.top", 0x0f688249, "site-quotes-09.json"],
];

const FRESH_ISO = "2026-12-21T08:00:00Z";
const TEST_DOMAIN = "b.apiyi.com";

function makeModelsRows() {
  return [
    ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 13.34, 66.7, 0.667, 500, 22, 10, TEST_DOMAIN, TEST_DOMAIN],
    ["gpt-6-astra", "gpt-6-astra", "GPT-6 Astra", "gpt", 1, 20, 80, 2, 480, 40, 20, TEST_DOMAIN, TEST_DOMAIN],
    ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 450, 10, 5, TEST_DOMAIN, TEST_DOMAIN],
    ["qwen4-max", "qwen4-max", "Qwen4 Max", "qwen", 0, 5, 20, 0.5, 320, 15, 8, TEST_DOMAIN, TEST_DOMAIN],
    ["gemini-4-argon", "gemini-4-argon", "Gemini 4 Argon", "gemini", 0, 8, 24, 0.8, 300, 18, 9, TEST_DOMAIN, TEST_DOMAIN],
    ["claude-haiku-5-5", "claude-haiku-5-5", "Claude Haiku 5.5", "claude", 0, 3, 12, 0.3, 280, 9, 4, TEST_DOMAIN, TEST_DOMAIN],
    ["glm-5-plus", "glm-5-plus", "GLM-5 Plus", "glm", 0, 4, 16, 0.4, 240, 11, 6, TEST_DOMAIN, TEST_DOMAIN],
    ["grok-4-beta", "grok-4-beta", "Grok 4 Beta", "grok", 0, 6, 18, 0.6, 200, 14, 7, TEST_DOMAIN, TEST_DOMAIN],
    ["qwen-image-3.0", "qwen-image-3.0", "Qwen Image 3.0", "qwen", 0, null, null, null, 190, null, null, TEST_DOMAIN, TEST_DOMAIN],
    ["minimax-m3", "minimax-m3", "MiniMax M3", "minimax", 0, 1, 4, 0.1, 150, 6, 3, TEST_DOMAIN, TEST_DOMAIN],
  ];
}

function makeEvidenceTuple(opts?: { withInfra?: boolean; withStatusPage?: boolean }): unknown[] {
  const row: unknown[] = Array(25).fill(null);
  row[0] = 5;
  row[1] = FRESH_ISO;
  row[2] = "OPEN";
  row[4] = FRESH_ISO;
  row[5] = "VERIFIED";
  row[6] = 1.0;
  row[7] = "LOW_ENTRY";
  row[8] = 3;
  row[9] = ["alipay"];
  row[10] = "FULL";
  row[11] = "文档齐全";
  row[12] = "https://status.secret-origin.example/internal";
  row[13] = FRESH_ISO;
  row[14] = 1.0; // correctedTopupCny=1.0 -> 7.3 -> 1.0 FX scale = 1/7.3
  row[15] = 0;
  row[16] = 0;
  row[17] = "New API";
  row[21] = [
    ["official-direct", 1, 0, "官转直连 高缓存命中"],
    ["reverse-deal", 0.5, 0, "逆向特价渠道"],
  ];
  row[22] = "1:1";
  if (opts?.withStatusPage !== false) {
    row[23] = [99.7, "operational", "uptime-kuma", FRESH_ISO];
  }
  if (opts?.withInfra !== false) {
    row[24] = ["美国", "Cloudflare", 1, 72, 1];
  }
  return row;
}

function makeBaseDocs(opts?: { includeShard?: boolean; shardRows?: SiteQuoteTuple[]; withInfra?: boolean; withStatusPage?: boolean }) {
  const docs: Record<string, unknown> = {
    "core.json": {
      schema: 1,
      dataVersion: "s17-test",
      updatedAt: FRESH_ISO,
      corpus: {
        totalIndexed: 1,
        activeGateways: 1,
        pricedStations: 1,
        totalModels: 10,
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
          stationCount: 500,
          officialInCny: 13.34,
          officialOutCny: 66.7,
          officialCacheCny: 0.667,
          medianMonthlyCny: 22,
        },
      ],
      families: [{ id: "claude", count: 2 }],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "stations.json": {
      schema: 1,
      rows: [
        [
          TEST_DOMAIN,
          "ApiyiTest",
          "A",
          86,
          1,
          "active",
          24,
          null,
          99.5,
          420,
          790,
          "oooooooooooo",
          15000,
          450,
          98,
          50,
          75,
          7.3,
          "L2+",
          62,
          410,
          0.88,
          269,
          8,
          80,
          73,
          14.6,
          73,
          null,
          null,
          null,
          null,
          null,
          null,
          "90,90,90,90,90,90,90",
          FRESH_ISO,
          FRESH_ISO,
          null,
          3,
          4.8,
          "",
          "¥1 = $1",
        ],
      ],
    },
    "models.json": {
      schema: 1,
      rows: makeModelsRows(),
    },
    "market-claude-sonnet-5-5.json": {
      slug: "claude-sonnet-5-5",
      rows: [
        [0, "official-direct", 1, 0, 0, 14.6, 73.0, 1.46, null, 73.0, 50, 0],
      ],
    },
    "evidence-stations.json": {
      schema: 3,
      trackedModels: ["claude-sonnet-5-5"],
      s: {
        [TEST_DOMAIN]: makeEvidenceTuple({ withInfra: opts?.withInfra, withStatusPage: opts?.withStatusPage }),
      },
    },
  };

  if (opts?.includeShard !== false) {
    const shardName = siteQuotesShardName(TEST_DOMAIN);
    const shardHex = shardName.slice("site-quotes-".length, -".json".length);
    docs[shardName] = {
      schema: 1,
      shard: shardHex,
      byDomain: {
        [TEST_DOMAIN]: opts?.shardRows ?? [
          // idx 0: flagship claude-sonnet-5-5 (standard + caveat)
          [0, "official-direct", 1.0, 0, 0, 14.6, 73.0, 1.46, null, 73.0, 50.0, 0],
          [0, "reverse-deal", 0.5, 1, 0, 7.3, 36.5, 0.73, null, 36.5, 75.0, 0],
          // idx 1: flagship gpt-6-astra (2 standard groups to verify cheapest group chosen for top-up)
          [1, "vip", 1.2, 0, 0, 29.2, 146.0, 2.92, null, 146.0, 30.0, 0],
          [1, "default", 1.0, 0, 0, 21.9, 109.5, 2.19, null, 109.5, 45.0, 0],
          // idx 2: flagship deepseek-v4.1-flash
          [2, "default", 1.0, 0, 0, 3.65, 14.6, 0.365, null, 21.9, 60.0, 0],
          // Non-flagship standard token models
          [3, "default", 1.0, 0, 0, 7.3, 29.2, 0.73, null, 43.8, 40.0, 0],
          [4, "default", 1.0, 0, 0, 10.95, 36.5, 1.095, null, 58.4, 35.0, 0],
          [5, "default", 1.0, 0, 0, 4.38, 17.52, 0.438, null, 29.2, 55.0, 0],
          [6, "default", 1.0, 0, 0, 5.84, 23.36, 0.584, null, 36.5, 50.0, 0],
          // Caveat-only non-flagship (must NOT enter flagshipQuotes top-up)
          [7, "reverse-deal", 0.5, 1, 0, 2.92, 11.68, null, null, 14.6, 70.0, 0],
          // Standard call-priced non-flagship (must NOT enter flagshipQuotes top-up, sorts by call_cny)
          [8, "default", 1.0, 0, 1, null, null, null, 0.73, null, null, 0],
          // Standard token with null monthly_cny, falls back to input_cny for sorting
          [9, "default", 1.0, 0, 0, 1.46, 5.84, null, null, null, null, 0],
        ],
      },
    };
  }
  return docs;
}

function makeEnv(docs: Record<string, unknown>, db?: D1Database): { env: Env; assetFetches: string[] } {
  const assetFetches: string[] = [];
  const env = {
    SHIELD_SECRET: "s17-test-secret",
    SITE_ORIGIN: "https://relay.example.test",
    SITE_NAME: "RelayPrice",
    ASSETS: {
      async fetch(req: Request) {
        const name = new URL(req.url).pathname.replace(/^\/_internal_snap\//, "");
        assetFetches.push(name);
        return Object.prototype.hasOwnProperty.call(docs, name)
          ? Response.json(docs[name])
          : new Response(null, { status: 404 });
      },
    } as unknown as Fetcher,
    AUTH_KV: {
      async get() {
        return null;
      },
      async put() {},
      async delete() {},
    } as unknown as KVNamespace,
    ...(db ? { DB: db } : {}),
  } as unknown as Env;
  return { env, assetFetches };
}

beforeEach(() => {
  resetSnapshotCacheForTests();
});

describe("Sprint #17 FNV-1a 32-bit shard hashing & bounded LRU cache", () => {
  it("matches exact Python FNV-1a 32-bit hashes and shard names across all 5 parity domains", () => {
    expect(fnv1a32("")).toBe(0x811c9dc5);
    for (const [dom, expectedHash, expectedShard] of FNV_PARITY_VECTORS) {
      expect(fnv1a32(dom)).toBe(expectedHash);
      expect(siteQuotesShardName(dom)).toBe(expectedShard);
      expect(siteQuotesShardName(`  ${dom.toUpperCase()}  `)).toBe(expectedShard);
    }
  });

  it("evicts least-recently-used shards once cache exceeds MAX_SITE_QUOTE_SHARDS (6)", async () => {
    expect(MAX_SITE_QUOTE_SHARDS).toBe(6);
    // Find 7 domains mapping to 7 distinct shards
    const domainsByShard = new Map<string, string>();
    for (let i = 0; domainsByShard.size < 7 && i < 500; i++) {
      const dom = `lru-host-${i}.example`;
      const shard = siteQuotesShardName(dom);
      if (!domainsByShard.has(shard)) domainsByShard.set(shard, dom);
    }
    const entries = Array.from(domainsByShard.entries());
    expect(entries).toHaveLength(7);

    const docs: Record<string, unknown> = {};
    for (const [shardName, dom] of entries) {
      docs[shardName] = {
        schema: 1,
        shard: shardName.slice("site-quotes-".length, -".json".length),
        byDomain: { [dom]: [] },
      };
    }
    const { env, assetFetches } = makeEnv(docs);

    // Fill cache with shards 0..5 (6 fetches)
    for (let i = 0; i < 6; i++) {
      const loaded = await loadSiteQuotesShard(env, entries[i]![1]);
      expect(loaded).not.toBeNull();
    }
    expect(assetFetches).toHaveLength(6);

    // Touch shard 0 -> cache hit, refreshes recency so shard 1 becomes LRU
    await loadSiteQuotesShard(env, entries[0]![1]);
    expect(assetFetches).toHaveLength(6);

    // Load shard 6 -> triggers fetch #7 and evicts shard 1
    await loadSiteQuotesShard(env, entries[6]![1]);
    expect(assetFetches).toHaveLength(7);

    // Shard 0 must still be cached (no new fetch)
    await loadSiteQuotesShard(env, entries[0]![1]);
    expect(assetFetches).toHaveLength(7);

    // Shard 1 was evicted -> triggers fetch #8
    await loadSiteQuotesShard(env, entries[1]![1]);
    expect(assetFetches).toHaveLength(8);
  });
});

describe("Sprint #17 shard-first site quotes & D1 fallback preservation", () => {
  it("decodes full shard catalog via models.json, applies FX scaling, filters, channelTags, and shard sort", async () => {
    const docs = makeBaseDocs({ includeShard: true });
    const { env } = makeEnv(docs);

    const res = (await querySiteQuotesFromSnapshot(env, TEST_DOMAIN, 1, 50)) as {
      ok: boolean;
      domain: string;
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
      rows: Array<{
        model_slug: string;
        group_name: string;
        lane: string;
        kind: string;
        input_cny: number | null;
        output_cny: number | null;
        call_cny: number | null;
        monthly_cny: number | null;
        channelTags: string[];
      }>;
    };

    expect(res).not.toBeNull();
    expect(res.ok).toBe(true);
    expect(res.domain).toContain("***");
    expect(res.pagination.total).toBe(12);

    // Exact sort: isFlagship DESC, is_anomaly ASC, monthly_cny ?? call_cny ?? input_cny ?? 999999 ASC, model_slug ASC, group_name ASC
    // Flagships (all FX-scaled by 1/7.3):
    //   deepseek-v4.1-flash@default (3.0), claude-sonnet-5-5@reverse-deal (5.0),
    //   claude-sonnet-5-5@official-direct (10.0), gpt-6-astra@default (15.0), gpt-6-astra@vip (20.0)
    // Non-flagships:
    //   qwen-image-3.0@default (call 0.1), minimax-m3@default (input 0.2), grok-4-beta@reverse-deal (2.0),
    //   claude-haiku-5-5@default (4.0), glm-5-plus@default (5.0), qwen4-max@default (6.0), gemini-4-argon@default (8.0)
    expect(res.rows.map((r) => `${r.model_slug}@${r.group_name}`)).toEqual([
      "deepseek-v4.1-flash@default",
      "claude-sonnet-5-5@reverse-deal",
      "claude-sonnet-5-5@official-direct",
      "gpt-6-astra@default",
      "gpt-6-astra@vip",
      "qwen-image-3.0@default",
      "minimax-m3@default",
      "grok-4-beta@reverse-deal",
      "claude-haiku-5-5@default",
      "glm-5-plus@default",
      "qwen4-max@default",
      "gemini-4-argon@default",
    ]);

    const official = res.rows.find((r) => r.group_name === "official-direct")!;
    expect(official.input_cny).toBe(2);
    expect(official.output_cny).toBe(10);
    expect(official.monthly_cny).toBe(10);
    expect(official.channelTags).toEqual(expect.arrayContaining(["official_direct", "high_cache"]));

    const imgRow = res.rows.find((r) => r.model_slug === "qwen-image-3.0")!;
    expect(imgRow.kind).toBe("call");
    expect(imgRow.call_cny).toBe(0.1);

    // Search non-flagship model via q filter
    const qRes = (await querySiteQuotesFromSnapshot(env, TEST_DOMAIN, 1, 20, { q: "qwen4" })) as typeof res;
    expect(qRes.pagination.total).toBe(1);
    expect(qRes.rows[0]?.model_slug).toBe("qwen4-max");

    // Empty filter match on existing shard returns ok with total=0 (NOT null)
    const zeroMatch = (await querySiteQuotesFromSnapshot(
      env,
      TEST_DOMAIN,
      1,
      20,
      { q: "no-such-model" },
      { shardOnly: true },
    )) as typeof res;
    expect(zeroMatch).not.toBeNull();
    expect(zeroMatch.pagination.total).toBe(0);
    expect(zeroMatch.rows).toEqual([]);
  });

  it("GET /sites/:domain/quotes serves shard with 0 D1 reads when shard exists, and falls through to D1 when shard is absent", async () => {
    let dbCalls = 0;
    const spyDb = {
      prepare(_sql: string) {
        dbCalls++;
        return {
          bind(..._args: unknown[]) {
            return this;
          },
          async first() {
            return { cnt: 1, topup_price: 1.0, groups_json: "[]" };
          },
          async all() {
            return {
              results: [
                {
                  model_slug: "d1-only-model",
                  canonical: "d1-only-model",
                  display_name: "D1 Only Model",
                  family: "other",
                  lane: "standard",
                  group_name: "default",
                  group_ratio: 1,
                  kind: "token",
                  input_cny: 1,
                  output_cny: 4,
                  cache_cny: null,
                  call_cny: null,
                  monthly_cny: 7,
                  savings_pct: 50,
                  is_free: 0,
                  is_anomaly: 0,
                },
              ],
            };
          },
        };
      },
    } as unknown as D1Database;

    // 1. With shard present -> 0 D1 reads!
    const { env: envWithShard } = makeEnv(makeBaseDocs({ includeShard: true }), spyDb);
    const token = await encodeSiteToken(TEST_DOMAIN, envWithShard);
    const shardResp = await siteRoutes.request(`/sites/${encodeURIComponent(token)}/quotes`, {}, envWithShard);
    expect(shardResp.status).toBe(200);
    const shardBody = (await shardResp.json()) as { ok: boolean; pagination: { total: number }; rows: Array<{ model_slug: string }> };
    expect(shardBody.ok).toBe(true);
    expect(shardBody.pagination.total).toBe(12);
    expect(dbCalls).toBe(0);

    // 2. Without shard -> shardOnly returns null -> D1 serves!
    resetSnapshotCacheForTests();
    const { env: envNoShard } = makeEnv(makeBaseDocs({ includeShard: false }), spyDb);
    expect(
      await querySiteQuotesFromSnapshot(envNoShard, TEST_DOMAIN, 1, 20, undefined, { shardOnly: true }),
    ).toBeNull();

    const d1Resp = await siteRoutes.request(`/sites/${encodeURIComponent(token)}/quotes`, {}, envNoShard);
    expect(d1Resp.status).toBe(200);
    const d1Body = (await d1Resp.json()) as { ok: boolean; pagination: { total: number }; rows: Array<{ model_slug: string }> };
    expect(d1Body.ok).toBe(true);
    expect(d1Body.rows[0]?.model_slug).toBe("d1-only-model");
    expect(dbCalls).toBeGreaterThan(0);
  });
});

describe("Sprint #17 deepProfile.infra / statusPage hydration & flagshipQuotes shard top-up", () => {
  it("hydrates deepProfile.infra, capabilities.http3, statusPage (no raw URL leak) and tops up flagshipQuotes to 6 distinct standard token models in snapshot detail", async () => {
    const { env } = makeEnv(makeBaseDocs({ includeShard: true }));
    const detail = (await querySiteDetailFromSnapshot(env, TEST_DOMAIN)) as {
      ok: boolean;
      station: {
        deepProfile: {
          capabilities?: { http3?: boolean };
          infra?: {
            countryLabel?: string;
            cdn?: string;
            tlsValid?: boolean;
            tlsDays?: number;
            h3?: boolean;
            statusPage?: {
              url?: string;
              uptime24h?: number;
              status?: string;
              engine?: string;
              checkedAt?: string;
            };
          };
          support?: { statusPageUrl?: string | null };
        };
      };
      flagshipQuotes: Array<{
        modelSlug: string;
        groupName: string;
        monthlyCny: number | null;
        channelTags: string[];
      }>;
    };

    expect(detail.ok).toBe(true);
    const dp = detail.station.deepProfile;
    expect(dp.capabilities?.http3).toBe(true);
    expect(dp.infra?.countryLabel).toBe("美国");
    expect(dp.infra?.cdn).toBe("Cloudflare");
    expect(dp.infra?.tlsValid).toBe(true);
    expect(dp.infra?.tlsDays).toBe(72);
    expect(dp.infra?.h3).toBe(true);
    expect(dp.infra?.statusPage).toEqual({
      uptime24h: 99.7,
      status: "operational",
      engine: "uptime-kuma",
      checkedAt: FRESH_ISO,
    });
    expect(dp.infra?.statusPage?.url).toBeUndefined();
    expect(dp.support?.statusPageUrl).toBeNull();
    expect(JSON.stringify(detail)).not.toContain("secret-origin.example");

    // 1 flagship from core.flagships + topped up to 6 distinct standard token models from shard
    expect(detail.flagshipQuotes).toHaveLength(6);
    const slugs = detail.flagshipQuotes.map((q) => q.modelSlug);
    expect(new Set(slugs).size).toBe(6);
    expect(slugs).toEqual([
      "claude-sonnet-5-5",
      "gpt-6-astra",
      "deepseek-v4.1-flash",
      "qwen4-max",
      "gemini-4-argon",
      "claude-haiku-5-5",
    ]);
    // gpt-6-astra picked cheaper `default` group (15.0) over `vip` (20.0)
    const gptQ = detail.flagshipQuotes.find((q) => q.modelSlug === "gpt-6-astra")!;
    expect(gptQ.groupName).toBe("default");
    expect(gptQ.monthlyCny).toBe(15);
    // Caveat-only grok-4-beta and call-only qwen-image-3.0 were excluded
    expect(slugs).not.toContain("grok-4-beta");
    expect(slugs).not.toContain("qwen-image-3.0");
  });

  it("merges missing infra fields from evSt.infra into D1 GET /sites/:domain without overwriting existing D1 fields or leaking raw URLs", async () => {
    const d1Db = {
      prepare(sql: string) {
        return {
          bind(..._args: unknown[]) {
            return this;
          },
          async first() {
            if (sql.includes("FROM stations s")) {
              return {
                domain: TEST_DOMAIN,
                name: "ApiyiTest",
                score: 86,
                grade: "A",
                stage: 1,
                status: "active",
                is_flagged: 0,
                flag_reason: null,
                uptime_30d: 99.5,
                median_ms: 420,
                p90_ms: 790,
                hb_strip: "oooooooooooo",
                traffic_rank: 15000,
                domain_age_days: 450,
                stability_score: 98,
                off_pct: 50,
                cheaper_pct: 75,
                topup_price: 7.3,
                topup_note: "¥1 = $1",
                verif_level: "L2+",
                verif_tps: 62,
                verif_ttft_ms: 410,
                verif_cache_rate: 0.88,
                model_count: 269,
                group_count: 8,
                has_free: 0,
                has_web_chat: 1,
                has_caveat_groups: 1,
                endpoints_json: "[]",
                tags_json: "[]",
                groups_json: "[]",
                dims_json: "[]",
                // D1 already has cdn="Akamai" & asn="AS20940", but is missing countryLabel, tlsDays, tlsValid, statusPage
                contacts_json: JSON.stringify({
                  capabilities: { http3: false },
                  infra: {
                    cdn: "Akamai",
                    asn: "AS20940",
                    countryLabel: null,
                    tlsDays: null,
                  },
                }),
                server_address: null,
                docs_url: null,
                fetched_at: FRESH_ISO,
              };
            }
            if (sql.includes("FROM reviews")) {
              return { cnt: 0, avg_rating: null };
            }
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;

    const { env } = makeEnv(makeBaseDocs({ includeShard: false }), d1Db);
    const token = await encodeSiteToken(TEST_DOMAIN, env);
    const resp = await siteRoutes.request(`/sites/${encodeURIComponent(token)}`, {}, env);
    expect(resp.status).toBe(200);
    const rawText = await resp.text();
    expect(rawText).not.toContain("secret-origin.example");

    const body = JSON.parse(rawText) as {
      ok: boolean;
      station: {
        deepProfile: {
          capabilities?: { http3?: boolean };
          infra?: {
            cdn?: string;
            asn?: string;
            countryLabel?: string;
            tlsValid?: boolean;
            tlsDays?: number;
            h3?: boolean;
            statusPage?: { uptime24h?: number; status?: string; engine?: string; url?: string };
          };
        };
      };
    };

    expect(body.ok).toBe(true);
    // Preserved existing D1 values
    expect(body.station.deepProfile.infra?.cdn).toBe("Akamai");
    expect(body.station.deepProfile.infra?.asn).toBe("AS20940");
    // Merged missing non-sensitive values from evSt.infra & statusPageMeta
    expect(body.station.deepProfile.infra?.countryLabel).toBe("美国");
    expect(body.station.deepProfile.infra?.tlsValid).toBe(true);
    expect(body.station.deepProfile.infra?.tlsDays).toBe(72);
    expect(body.station.deepProfile.infra?.h3).toBe(true);
    expect(body.station.deepProfile.capabilities?.http3).toBe(true);
    expect(body.station.deepProfile.infra?.statusPage).toEqual({
      uptime24h: 99.7,
      status: "operational",
      engine: "uptime-kuma",
      checkedAt: FRESH_ISO,
    });
    expect(body.station.deepProfile.infra?.statusPage?.url).toBeUndefined();
  });
});
