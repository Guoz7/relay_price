import { beforeEach, describe, expect, it } from "vitest";
import {
  CHANNEL_TAG_BITS,
  CHANNEL_TAG_CATALOG,
  CHANNEL_TAG_MAP,
  FEATURE_FLAGS,
  MarketResponseSchema,
  REVERSE_AND_POOL_EXCLUDE_PRESET,
  REVERSE_AND_SUB_POOL_EXCLUDE_PRESET,
  SiteDetailResponseSchema,
  decodeChannelMask,
  encodeChannelMask,
  extractChannelMaskFromText,
  extractChannelTagsFromText,
  type ChannelTagId,
} from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import {
  buildStationDossier,
  decodeEvidenceStationTuple,
  loadEvidenceModel,
  loadEvidenceStations,
  resetCurationCacheForTests,
  resolveRowChannelTags,
  sanitizeDossierForPublic,
} from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  invalidatePriceShieldCache,
} from "../lib/price-shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createQuotaExceededDb(): D1Database {
  const err = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw err;
        },
        async all() {
          throw err;
        },
        async run() {
          throw err;
        },
      };
    },
  } as unknown as D1Database;
}

function createMemoryKv(initial?: Record<string, string>): KVNamespace {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    async get(key: string, type?: string) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list() {
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function makeStationRow(opts: {
  domain: string;
  name: string;
  score: number;
  claudeMon: number;
  verifLevel?: string;
  flags?: number;
}) {
  const ts = new Date(Date.now() - 2 * 3_600_000).toISOString();
  return [
    opts.domain, // 0
    opts.name, // 1
    "A", // 2
    opts.score, // 3
    1, // 4
    "active", // 5
    opts.flags ?? 16, // 6
    null, // 7
    99.5, // 8
    600, // 9
    900, // 10
    "oooooooooooo", // 11
    30000, // 12
    365, // 13
    96, // 14
    60, // 15
    75, // 16
    1.0, // 17
    opts.verifLevel ?? "L2+", // 18
    65, // 19
    420, // 20
    0.85, // 21
    120, // 22
    4, // 23
    80, // 24
    opts.claudeMon, // 25
    2.5, // 26
    12.5, // 27
    12.0, // 28
    1.8, // 29
    9.0, // 30
    3.0, // 31
    0.3, // 32
    1.2, // 33
    "88,88,88,88,88,88,88", // 34
    ts, // 35
    ts, // 36
    null, // 37
    5, // 38
    4.8, // 39
    `https://${opts.domain}`, // 40
    null, // 41
  ];
}

function buildSchema3Assets(): Fetcher {
  const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();

  // Station 0: direct-clean.example — official_direct + high_cache on Claude; station-wide ALSO has kiro (on another model!)
  //   Checkin enabled + GitHub + LinuxDO OAuth + status page + domain mentioned in notice (tests scrubbing!)
  // Station 1: kiro-only.example — kiro + promo_mix on Claude; no checkin, no OAuth
  // Station 2: aws-vertex.example — cloud_enterprise + anti_trunc on Claude; Telegram OAuth, no checkin
  // Station 3: shielded-cheap.example — ultra-low price (shielded when Price Shield active) + kiro
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "channels-dossier-test-v1",
      updatedAt: freshIso,
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 1,
        verifiedStations: 3,
        flaggedStations: 0,
        freeStations: 1,
      },
      flagships: [
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 4,
          officialInCny: 20,
          officialOutCny: 100,
          officialCacheCny: 2,
          medianMonthlyCny: 20.0,
        },
      ],
      families: [{ id: "claude", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {
        "direct-clean.example": [
          ["L2", "authentic", "claude-sonnet-5-5", 99.8, 410, 72, 0.9, 10, 10, "probe", "ok", null, freshIso],
        ],
        "aws-vertex.example": [
          ["L2", "authentic", "claude-sonnet-5-5", 99.4, 480, 68, 0.85, 10, 10, "probe", "ok", null, freshIso],
        ],
      },
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationRow({ domain: "direct-clean.example", name: "DirectClean", score: 92, claudeMon: 18.0 }),
        makeStationRow({ domain: "kiro-only.example", name: "KiroCheap", score: 78, claudeMon: 12.0, verifLevel: "L0" }),
        makeStationRow({ domain: "aws-vertex.example", name: "CloudEnterprise", score: 89, claudeMon: 22.0 }),
        makeStationRow({ domain: "shielded-cheap.example", name: "UltraCheapKiro", score: 70, claudeMon: 0.5, verifLevel: "L0" }),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        [
          "claude-sonnet-5-5",
          "claude-sonnet-5-5",
          "Claude Sonnet 5.5",
          "claude",
          1,
          20,
          100,
          2,
          4,
          20.0,
          0.5,
          "shielded-cheap.example",
          "direct-clean.example",
        ],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      slug: "claude-sonnet-5-5",
      rows: [
        [0, "官转直连", 1.0, 0, 0, 15.0, 75.0, 1.5, null, 18.0, 85, 0],
        [1, "正价kiro特惠", 0.5, 0, 0, 8.0, 40.0, null, null, 12.0, 90, 0],
        [2, "aws_bedrock", 1.1, 0, 0, 18.0, 90.0, 1.8, null, 22.0, 80, 0],
        [3, "kiro反代", 0.1, 0, 0, 0.4, 2.0, null, null, 0.5, 99, 0],
      ],
    },
    "/_internal_snap/evidence-stations.json": {
      schema: 3,
      updatedAt: freshIso,
      trackedModels: ["claude-sonnet-5-5"],
      s: {
        "direct-clean.example": [
          1, // 0 minTopupCny
          freshIso, // 1 fetchedAt
          "OPEN", // 2 gate1Policy
          "无嵌框拦截 (HTTP 200)", // 3 gate1Detail
          freshIso, // 4 gate1ProbedAt
          "VERIFIED", // 5 rateFlag
          1.0, // 6 rateExtracted
          "LOW_ENTRY", // 7 trialGrade
          3, // 8 regFlags (known + enabled)
          ["alipay", "wechat_pay"], // 9 payMethods
          "FULL", // 10 supportGrade
          "QQ群 · 文档 · 状态页", // 11 supportSummary
          "https://status.direct-clean.example/", // 12 statusPageUrl (MUST be nulled in public responses!)
          freshIso, // 13 enrichedAt
          null, // 14 correctedTopupCny
          CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.high_cache | CHANNEL_TAG_BITS.kiro, // 15 station-wide channelMask (includes kiro from another model!)
          FEATURE_FLAGS.githubOauth |
            FEATURE_FLAGS.linuxdoOauth |
            FEATURE_FLAGS.checkinEnabled |
            FEATURE_FLAGS.webPlayground |
            FEATURE_FLAGS.hasShot, // 16 featureFlags
          "New API v0.5.8", // 17 systemLabel
          "访问 https://direct-clean.example 查看最新公告，官转直连支持高缓存", // 18 noticeExcerpt (contains real domain -> must be scrubbed!)
          "2026-12-09", // 19 lastAnnouncementAt
          ["QQ群:123456", "TG:@direct_clean", "文档"], // 20 contactBadges
          [
            ["官转直连", 1.0, CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.high_cache, "原生官转高缓存"],
            ["kiro-other", 0.4, CHANNEL_TAG_BITS.kiro, "仅限其他模型"],
          ], // 21 groupSummary
          "1美元=1人民币", // 22 rateEvidence
          [99.95, "operational", "uptime-kuma", freshIso], // 23 statusPageMeta
          ["新加坡", "Cloudflare", 1, 82, 1], // 24 infra
        ],
        "kiro-only.example": [
          10,
          freshIso,
          "OPEN",
          "HTTP 200",
          freshIso,
          "CLAIMED",
          1.0,
          "LOW_ENTRY",
          3,
          ["alipay"],
          "BASIC",
          "TG",
          null,
          freshIso,
          null,
          CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.promo_mix,
          FEATURE_FLAGS.drawingEnabled,
          "One API",
          "正价kiro特惠混池通道",
          "2026-12-08",
          ["TG:@kiro_only"],
          [["正价kiro特惠", 0.5, CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.promo_mix, "特惠混池"]],
        ],
        "aws-vertex.example": [
          5,
          freshIso,
          "OPEN",
          "HTTP 200",
          freshIso,
          "MULTI_SOURCE",
          1.0,
          "LOW_ENTRY",
          7, // known + enabled + emailVerify
          ["alipay", "stripe"],
          "FULL",
          "Discord · 文档 · 状态页",
          "https://status.aws-vertex.example/",
          freshIso,
          null,
          CHANNEL_TAG_BITS.cloud_enterprise | CHANNEL_TAG_BITS.anti_trunc,
          FEATURE_FLAGS.telegramOauth | FEATURE_FLAGS.subscriptionEnabled,
          "RixAPI",
          "AWS Bedrock 与 Vertex 企业专线，抗截断无注入",
          "2026-12-10",
          ["Discord", "文档", "状态页"],
          [["aws_bedrock", 1.1, CHANNEL_TAG_BITS.cloud_enterprise | CHANNEL_TAG_BITS.anti_trunc, "AWS无注入"]],
        ],
        "shielded-cheap.example": [
          1,
          freshIso,
          "OPEN",
          "HTTP 200",
          freshIso,
          "CLAIMED",
          1.0,
          "LOW_ENTRY",
          3,
          ["alipay"],
          "NONE",
          "三无站点",
          null,
          freshIso,
          null,
          CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.official_reverse,
          FEATURE_FLAGS.checkinEnabled,
          "New API",
          "超低价逆向",
          "2026-12-07",
          [],
          [["kiro反代", 0.1, CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.official_reverse, "逆向"]],
        ],
      },
    },
    "/_internal_snap/evidence-m-claude-sonnet-5-5.json": {
      "direct-clean.example": [
        "claude-sonnet-5-5",
        1,
        ["openai", "anthropic"],
        CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.high_cache, // Strictly NO kiro on Claude!
        [["官转直连", 1.0, CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.high_cache, "原生官转高缓存"]],
      ],
      "kiro-only.example": [
        "claude-sonnet-5-5",
        1,
        ["openai"],
        CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.promo_mix,
        [["正价kiro特惠", 0.5, CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.promo_mix, "特惠混池"]],
      ],
      "aws-vertex.example": [
        "claude-sonnet-5-5",
        1,
        ["openai", "anthropic"],
        CHANNEL_TAG_BITS.cloud_enterprise | CHANNEL_TAG_BITS.anti_trunc,
        [["aws_bedrock", 1.1, CHANNEL_TAG_BITS.cloud_enterprise | CHANNEL_TAG_BITS.anti_trunc, "AWS无注入"]],
      ],
      "shielded-cheap.example": [
        "claude-sonnet-5-5",
        1,
        ["openai"],
        CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.official_reverse,
        [["kiro反代", 0.1, CHANNEL_TAG_BITS.kiro | CHANNEL_TAG_BITS.official_reverse, "逆向"]],
      ],
    },
  };

  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
      if (url.pathname in files) {
        return new Response(JSON.stringify(files[url.pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
}

async function getSessionCookie(env: Env): Promise<string> {
  const resp = await app.fetch(
    new Request("https://relay-price-v2.pages.dev/api/v1/session/ping", {
      method: "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Origin: "https://relay-price-v2.pages.dev",
      },
    }),
    env,
  );
  const rawCookie = resp.headers.get("set-cookie") || "";
  return rawCookie.split(";")[0] || "";
}

async function fetchApi(env: Env, path: string, cookie: string): Promise<Response> {
  return app.fetch(
    new Request(`https://relay-price-v2.pages.dev${path}`, {
      headers: {
        "User-Agent": BROWSER_UA,
        Cookie: cookie,
      },
    }),
    env,
  );
}

describe("Channel taxonomy bitmask & false-positive guards (@relay/shared)", () => {
  it("matches the locked 15-bit channel bitmask and 11-bit feature flags contract bit-for-bit", () => {
    const expectedBits: Array<[ChannelTagId, number]> = [
      ["official_direct", 1],
      ["cloud_enterprise", 2],
      ["aistudio", 4],
      ["ccmax_pool", 8],
      ["codex_pool", 16],
      ["kiro", 32],
      ["ide_proxy", 64],
      ["antigravity", 128],
      ["cli_channel", 256],
      ["official_reverse", 512],
      ["promo_mix", 1024],
      ["welfare_free", 2048],
      ["high_cache", 4096],
      ["anti_trunc", 8192],
      ["no_distill", 16384],
    ];
    expect(CHANNEL_TAG_CATALOG).toHaveLength(15);
    for (const [id, bitVal] of expectedBits) {
      expect(CHANNEL_TAG_BITS[id]).toBe(bitVal);
      expect(CHANNEL_TAG_MAP[id].mask).toBe(bitVal);
    }

    expect(FEATURE_FLAGS).toEqual({
      githubOauth: 1,
      linuxdoOauth: 2,
      telegramOauth: 4,
      wechatLogin: 8,
      checkinEnabled: 16,
      webPlayground: 32,
      drawingEnabled: 64,
      videoTaskEnabled: 128,
      subscriptionEnabled: 256,
      selfUseMode: 512,
      hasShot: 1024,
    });

    expect(REVERSE_AND_POOL_EXCLUDE_PRESET).toEqual([
      "kiro",
      "ide_proxy",
      "antigravity",
      "cli_channel",
      "official_reverse",
    ]);
    expect(REVERSE_AND_SUB_POOL_EXCLUDE_PRESET).toEqual([
      "kiro",
      "ide_proxy",
      "antigravity",
      "cli_channel",
      "official_reverse",
      "ccmax_pool",
      "codex_pool",
    ]);

    const fullMask = encodeChannelMask(expectedBits.map(([id]) => id));
    expect(fullMask).toBe((1 << 15) - 1);
    expect(decodeChannelMask(fullMask)).toEqual(expectedBits.map(([id]) => id));
    expect(decodeChannelMask(0)).toEqual([]);
    expect(decodeChannelMask(null)).toEqual([]);
  });

  it("extracts real-world nicknames, typos, and compound channel tags accurately", () => {
    expect(extractChannelTagsFromText("官方直连高缓存")).toEqual(["official_direct", "high_cache"]);
    expect(extractChannelTagsFromText("verter / az资源 / 谷歌云")).toEqual(["cloud_enterprise"]);
    expect(extractChannelTagsFromText("AI Studio / ais-1")).toEqual(["aistudio"]);
    expect(extractChannelTagsFromText("ccmax / claude-code-max")).toEqual(["ccmax_pool"]);
    expect(extractChannelTagsFromText("codex专属 / 账号池拼车")).toEqual(["codex_pool"]);
    expect(extractChannelTagsFromText("krio 渠道")).toEqual(["kiro"]);
    expect(extractChannelTagsFromText("cursor + cline-pro + roo_code")).toEqual(["ide_proxy"]);
    expect(extractChannelTagsFromText("anti和kiro渠道")).toEqual(["kiro", "antigravity"]);
    expect(extractChannelTagsFromText("gemini-cli / cli_1")).toEqual(["cli_channel"]);
    expect(extractChannelTagsFromText("官逆 web-proxy")).toEqual(["official_reverse"]);
    expect(extractChannelTagsFromText("特惠混池 promo-vip")).toEqual(["promo_mix"]);
    expect(extractChannelTagsFromText("公益免费福利 free_tier")).toEqual(["welfare_free"]);
    expect(extractChannelTagsFromText("90%缓存 / 原生缓存")).toEqual(["high_cache"]);
    expect(extractChannelTagsFromText("抗截断 无注入")).toEqual(["anti_trunc"]);
    expect(extractChannelTagsFromText("严禁蒸馏 / 反蒸馏")).toEqual(["no_distill"]);
  });

  it("enforces strict false-positive guards", () => {
    // MiniMax must NEVER trigger ccmax_pool
    expect(extractChannelTagsFromText("MiniMax-M2.5")).not.toContain("ccmax_pool");
    expect(extractChannelTagsFromText("minimax-abab6.5")).not.toContain("ccmax_pool");

    // 官逆 / 官方逆向 must NEVER trigger official_direct
    expect(extractChannelTagsFromText("官逆")).toEqual(["official_reverse"]);
    expect(extractChannelTagsFromText("官方逆向")).toEqual(["official_reverse"]);
    expect(extractChannelTagsFromText("official_reverse")).toEqual(["official_reverse"]);

    // 正价kiro must trigger kiro ONLY, NEVER official_direct
    expect(extractChannelTagsFromText("正价kiro")).toEqual(["kiro"]);
    expect(extractChannelTagsFromText("正价 krio")).toEqual(["kiro"]);

    // 可蒸馏 must NOT trigger no_distill
    expect(extractChannelTagsFromText("可蒸馏")).not.toContain("no_distill");
    expect(extractChannelMaskFromText("可蒸馏")).toBe(0);

    // 有注入 must NOT trigger anti_trunc
    expect(extractChannelTagsFromText("有注入")).not.toContain("anti_trunc");
    expect(extractChannelMaskFromText("有注入")).toBe(0);

    // Substring English words must not false-match
    expect(extractChannelTagsFromText("unofficial decline lazy praise")).toEqual([]);
  });
});

describe("Schema 1/2/3 evidence decoding, dossier sanitization & model-level isolation", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
  });

  it("remains 100% backward compatible with Schema 1 & Schema 2 tuples", () => {
    const s1 = decodeEvidenceStationTuple([5, "2026-12-09T00:00:00Z"]);
    expect(s1.hasSchema2).toBe(false);
    expect(s1.hasSchema3).toBe(false);
    expect(s1.minTopupCny).toBe(5);
    expect(s1.channelMask).toBe(0);
    expect(s1.featureFlags).toBe(0);
    expect(s1.groupSummary).toEqual([]);

    const s2 = decodeEvidenceStationTuple([
      1,
      "2026-12-09T00:00:00Z",
      "OPEN",
      "HTTP 200",
      "2026-12-09T00:00:00Z",
      "VERIFIED",
      1,
      "FREE",
      3,
      ["alipay"],
      "FULL",
      "QQ群 · 文档 · 状态页",
      "https://status.old.example/",
      "2026-12-09T00:00:00Z",
    ]);
    expect(s2.hasSchema2).toBe(true);
    expect(s2.hasSchema3).toBe(false);
    const d2 = sanitizeDossierForPublic(buildStationDossier(s2), "old.example");
    expect(d2).not.toBeNull();
    expect(d2!.statusPageUrl).toBeNull();
    expect(d2!.contactBadges).toContain("状态页");
    expect(d2!.channelTags).toEqual([]);
    expect(d2!.statusPageMeta).toBeNull();
    expect(d2!.infra).toBeNull();
  });

  it("decodes Schema 3 trailing statusPageMeta (idx 23) and infra (idx 24) while still scrubbing statusPageUrl", async () => {
    const assets = buildSchema3Assets();
    const env = { DB: createQuotaExceededDb(), ASSETS: assets } as unknown as Env;
    const evStations = await loadEvidenceStations(env);
    const rec = evStations.byDomain.get("direct-clean.example");
    expect(rec).toBeDefined();
    expect(rec?.statusPageMeta?.uptime24h).toBe(99.95);
    expect(rec?.statusPageMeta?.status).toBe("operational");
    expect(rec?.statusPageMeta?.engine).toBe("uptime-kuma");
    expect(rec?.infra).toEqual({
      country: "新加坡",
      cdn: "Cloudflare",
      tlsValid: true,
      tlsDays: 82,
      h3: true,
    });
    const pub = sanitizeDossierForPublic(buildStationDossier(rec), "direct-clean.example");
    expect(pub?.statusPageUrl).toBeNull();
    expect(pub?.statusPageMeta?.uptime24h).toBe(99.95);
    expect(pub?.infra?.country).toBe("新加坡");
  });

  it("decodes Schema 3 station dossiers, scrubs real domains/status URLs, and isolates model vs station channel tags", async () => {
    const assets = buildSchema3Assets();
    const env = { DB: createQuotaExceededDb(), ASSETS: assets } as unknown as Env;
    const evModel = await loadEvidenceModel(env, "claude-sonnet-5-5");
    const entry = evModel.get("direct-clean.example");
    expect(entry).toBeDefined();
    expect(entry?.[3]).toBe(CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.high_cache);
    expect(entry?.[4]).toHaveLength(1);
    expect(entry?.[4]?.[0]?.channelTags).toEqual(["official_direct", "high_cache"]);

    // Strict model-level isolation: stationChannelMask has kiro, but modelChannelMask + rowGroup do not!
    const rowTags = resolveRowChannelTags({
      modelChannelMask: entry?.[3],
      rowGroup: "官转直连",
      rawModelName: "claude-sonnet-5-5",
      stationChannelMask: CHANNEL_TAG_BITS.official_direct | CHANNEL_TAG_BITS.kiro,
    });
    expect(rowTags).toEqual(["official_direct", "high_cache"]);
    expect(rowTags).not.toContain("kiro");

    // Live runtime fallback works for models outside split evidence files
    const longTailTags = resolveRowChannelTags({
      modelChannelMask: 0,
      rowGroup: "ccmax_anti",
      rowGroupDesc: "无注入高缓存",
      rawModelName: "claude-longtail-1",
    });
    expect(longTailTags).toEqual(["ccmax_pool", "antigravity", "high_cache", "anti_trunc"]);
  });
});

describe("Worker API endpoints: channel filters, counts, zero-open dossiers & Price Shield safety", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePartnerCache();
    invalidatePriceShieldCache();
  });

  it("wires channelTagCounts, include/exclude filters, checkin/oauth toggles & sanitized dossiers on /api/v1/market", async () => {
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildSchema3Assets(),
      SHIELD_SECRET: "test-secret-channels",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    // 1. Unfiltered market query
    const resAll = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5", cookie);
    expect(resAll.status).toBe(200);
    const dataAll = MarketResponseSchema.parse(await resAll.json());
    expect(dataAll.rows).toHaveLength(4);
    expect(dataAll.channelTagCounts?.official_direct).toBe(1);
    expect(dataAll.channelTagCounts?.kiro).toBe(2); // kiro-only + shielded-cheap (NOT direct-clean!)
    expect(dataAll.channelTagCounts?.cloud_enterprise).toBe(1);

    const directRow = dataAll.rows.find((r) => r.name === "DirectClean")!;
    expect(directRow.channelTags).toEqual(["official_direct", "high_cache"]);
    expect(directRow.modelGroups).toHaveLength(1);
    expect(directRow.dossier).toBeDefined();
    expect(directRow.dossier?.systemLabel).toBe("New API v0.5.8");
    expect(directRow.dossier?.oauthProviders).toEqual(["GitHub", "LinuxDO"]);
    expect(directRow.dossier?.checkinEnabled).toBe(true);
    expect(directRow.dossier?.hasShot).toBe(true);
    expect(directRow.dossier?.channelTags).toContain("kiro"); // station-wide dossier DOES show kiro
    // Security: statusPageUrl must be null & noticeExcerpt must not leak unmasked real domain!
    expect(directRow.dossier?.statusPageUrl).toBeNull();
    expect(directRow.dossier?.noticeExcerpt).not.toContain("direct-clean.example");
    expect(directRow.dossier?.contactBadges).toContain("状态页");

    // 2. Include filter `channel=kiro`: MUST NOT match DirectClean (model-level isolation!)
    const resKiro = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5&channel=kiro", cookie);
    const dataKiro = MarketResponseSchema.parse(await resKiro.json());
    expect(dataKiro.rows.map((r) => r.name).sort()).toEqual(["KiroCheap", "UltraCheapKiro"]);
    // channelTagCounts stays populated from scene rows BEFORE applying channel filter!
    expect(dataKiro.channelTagCounts?.official_direct).toBe(1);
    expect(dataKiro.channelTagCounts?.kiro).toBe(2);

    // 3. Exclude filter `excludeChannel=kiro,official_reverse`
    const resExcl = await fetchApi(
      env,
      "/api/v1/market?model=claude-sonnet-5-5&excludeChannel=kiro,official_reverse",
      cookie,
    );
    const dataExcl = MarketResponseSchema.parse(await resExcl.json());
    expect(dataExcl.rows.map((r) => r.name).sort()).toEqual(["CloudEnterprise", "DirectClean"]);

    // 4. Feature toggles `onlyCheckin=1` and `onlyOauth=1`
    const resCheckin = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5&onlyCheckin=1", cookie);
    const dataCheckin = MarketResponseSchema.parse(await resCheckin.json());
    expect(dataCheckin.rows.map((r) => r.name).sort()).toEqual(["DirectClean", "UltraCheapKiro"]);

    const resOauth = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5&onlyOauth=1", cookie);
    const dataOauth = MarketResponseSchema.parse(await resOauth.json());
    expect(dataOauth.rows.map((r) => r.name).sort()).toEqual(["CloudEnterprise", "DirectClean"]);
  });

  it("enforces blacklist Price Shield before channelTagCounts & never leaks blacklisted stations", async () => {
    const kv = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        enabled: true,
        blacklistDomains: ["shielded-cheap.example"], // hard shield: ONLY explicit blacklist hides a station
        updatedAt: "test-shield-channels",
      }),
    });
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildSchema3Assets(),
      AUTH_KV: kv,
      SHIELD_SECRET: "test-secret-channels",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    const res = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5", cookie);
    const data = MarketResponseSchema.parse(await res.json());
    expect(data.rows.map((r) => r.name)).not.toContain("UltraCheapKiro");
    // Only KiroCheap (1) remains in channelTagCounts.kiro, NOT UltraCheapKiro!
    expect(data.channelTagCounts?.kiro).toBe(1);
    expect(data.priceShield?.shieldedCount).toBe(1);
  });

  it("keeps market-floor hits visible as low-price watch rows (never hidden, never counted as shielded)", async () => {
    const kv = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        enabled: true,
        marketFloorEnabled: true,
        marketMedianRatio: 0.25, // median=20 -> floor=5.0 -> flags UltraCheapKiro (0.5) as watch only
        updatedAt: "test-watch-channels",
      }),
    });
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildSchema3Assets(),
      AUTH_KV: kv,
      SHIELD_SECRET: "test-secret-channels",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    const res = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5", cookie);
    const data = MarketResponseSchema.parse(await res.json());
    const names = data.rows.map((r) => r.name);
    expect(names).toContain("UltraCheapKiro");
    expect(data.channelTagCounts?.kiro).toBe(2);
    expect(data.priceShield?.shieldedCount).toBe(0);
    expect(data.priceShield?.lowPriceWatchCount).toBeGreaterThanOrEqual(1);
    const ultra = data.rows.find((r) => r.name === "UltraCheapKiro") as { lowPriceWatch?: boolean } | undefined;
    expect(ultra?.lowPriceWatch).toBe(true);
  });

  it("wires station-wide channel filtering, counts, dossiers & passports on /api/v1/leaderboard", async () => {
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildSchema3Assets(),
      SHIELD_SECRET: "test-secret-channels",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    const res = await fetchApi(env, "/api/v1/leaderboard?tier=priced&channel=kiro", cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      channelTagCounts: Record<string, number>;
      rows: Array<{
        name: string;
        channelTags: string[];
        dossier: { statusPageUrl: string | null; oauthProviders: string[] } | null;
        passport: { passCount: number } | null;
      }>;
    };
    expect(body.ok).toBe(true);
    // Station-wide leaderboard filter matches DirectClean (has station-wide kiro), KiroCheap, and UltraCheapKiro!
    expect(body.rows.map((r) => r.name).sort()).toEqual(["DirectClean", "KiroCheap", "UltraCheapKiro"]);
    expect(body.channelTagCounts.kiro).toBe(3);
    expect(body.channelTagCounts.cloud_enterprise).toBe(1);
    for (const row of body.rows) {
      expect(row.dossier).not.toBeNull();
      expect(row.dossier?.statusPageUrl).toBeNull();
      expect(row.passport).not.toBeNull();
      expect(row.channelTags).toContain("kiro");
    }

    const resExcl = await fetchApi(env, "/api/v1/leaderboard?tier=priced&excludeChannel=kiro", cookie);
    const bodyExcl = (await resExcl.json()) as { rows: Array<{ name: string }> };
    expect(bodyExcl.rows.map((r) => r.name)).toEqual(["CloudEnterprise"]);
  });

  it("attaches dossier & channelTags across /sites/:domain, /sites/:domain/quotes, /compare, and /models/:slug", async () => {
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildSchema3Assets(),
      SHIELD_SECRET: "test-secret-channels",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    // Get siteTokens from /market
    const marketRes = await fetchApi(env, "/api/v1/market?model=claude-sonnet-5-5", cookie);
    const marketData = MarketResponseSchema.parse(await marketRes.json());
    const directToken = marketData.rows.find((r) => r.name === "DirectClean")!.siteToken!;
    const awsToken = marketData.rows.find((r) => r.name === "CloudEnterprise")!.siteToken!;

    // 1. /api/v1/sites/:domain
    const siteRes = await fetchApi(env, `/api/v1/sites/${encodeURIComponent(directToken)}`, cookie);
    expect(siteRes.status).toBe(200);
    const siteData = SiteDetailResponseSchema.parse(await siteRes.json());
    expect(siteData.station.dossier?.systemLabel).toBe("New API v0.5.8");
    expect(siteData.station.dossier?.statusPageUrl).toBeNull();
    expect(siteData.station.dossier?.noticeExcerpt).not.toContain("direct-clean.example");
    expect(siteData.station.channelTags).toContain("official_direct");
    expect(siteData.flagshipQuotes[0]?.channelTags).toEqual(["official_direct", "high_cache"]);

    // 2. /api/v1/sites/:domain/quotes
    const quotesRes = await fetchApi(env, `/api/v1/sites/${encodeURIComponent(directToken)}/quotes`, cookie);
    expect(quotesRes.status).toBe(200);
    const quotesBody = (await quotesRes.json()) as {
      ok: boolean;
      rows: Array<{ group_name: string; channelTags: string[] }>;
    };
    expect(quotesBody.ok).toBe(true);
    expect(quotesBody.rows.length).toBeGreaterThan(0);
    expect(quotesBody.rows[0]?.channelTags).toEqual(["official_direct", "high_cache"]);

    // 3. /api/v1/compare
    const compareRes = await fetchApi(
      env,
      `/api/v1/compare?s=${encodeURIComponent(directToken)},${encodeURIComponent(awsToken)}`,
      cookie,
    );
    expect(compareRes.status).toBe(200);
    const compareBody = (await compareRes.json()) as {
      ok: boolean;
      stations: Array<{
        name: string;
        channelTags: string[];
        dossier: { systemLabel: string | null; statusPageUrl: string | null } | null;
        passport: { passCount: number } | null;
      }>;
    };
    expect(compareBody.ok).toBe(true);
    expect(compareBody.stations).toHaveLength(2);
    expect(compareBody.stations[0]?.dossier?.systemLabel).toBe("New API v0.5.8");
    expect(compareBody.stations[0]?.dossier?.statusPageUrl).toBeNull();
    expect(compareBody.stations[0]?.passport).not.toBeNull();
    expect(compareBody.stations[1]?.channelTags).toEqual(["cloud_enterprise", "anti_trunc"]);

    // 4. /api/v1/models/:slug
    const modelRes = await fetchApi(
      env,
      "/api/v1/models/claude-sonnet-5-5?excludeChannel=kiro&onlyOauth=1",
      cookie,
    );
    expect(modelRes.status).toBe(200);
    const modelBody = (await modelRes.json()) as {
      ok: boolean;
      channelTagCounts: Record<string, number>;
      rows: Array<{ name: string; channelTags: string[]; dossier: { oauthProviders: string[] } | null }>;
    };
    expect(modelBody.ok).toBe(true);
    expect(modelBody.channelTagCounts.kiro).toBe(2);
    expect(modelBody.rows.map((r) => r.name).sort()).toEqual(["CloudEnterprise", "DirectClean"]);
    expect(modelBody.rows[0]?.dossier?.oauthProviders.length).toBeGreaterThan(0);
  });
});
