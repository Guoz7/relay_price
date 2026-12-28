import { beforeEach, describe, expect, it } from "vitest";
import { FEATURE_FLAGS } from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import {
  evaluateCharityEligibility,
  loadCharityProofSnapshot,
  resetSnapshotCacheForTests,
  type CharityCategoryCounts,
} from "../lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createQuotaExceededDb(): D1Database {
  const err = new Error("D1_ERROR: quota exceeded");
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

function makeStationTuple(opts: {
  domain: string;
  name: string;
  score: number;
  hasFree: boolean;
}) {
  const ts = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const flags = (opts.hasFree ? 1 << 1 : 0) | (1 << 4);
  return [
    opts.domain, // 0
    opts.name, // 1
    "A", // 2
    opts.score, // 3
    1, // 4
    "active", // 5
    flags, // 6
    null, // 7
    99.5, // 8
    450, // 9
    700, // 10
    "oooooooooooo", // 11
    120000, // 12
    400, // 13
    95, // 14
    55, // 15
    70, // 16
    1.0, // 17
    "L2+", // 18
    60, // 19
    400, // 20
    0.8, // 21
    80, // 22
    3, // 23
    75, // 24
    18.0, // 25 claude_mon
    2.5, // 26
    12.5, // 27
    10.0, // 28 gpt_mon
    1.5, // 29
    7.5, // 30
    2.0, // 31 ds_mon
    0.2, // 32
    0.8, // 33
    "85,85,85,85,85,85,85", // 34
    ts, // 35
    ts, // 36
    null, // 37
    3, // 38
    4.6, // 39
    `https://${opts.domain}`, // 40
    null, // 41
  ];
}

function makeEvidenceTuple(opts: {
  regFlags: number;
  featureFlags: number;
  groups?: Array<[string, number | null, number, string | null]>;
  signupBonus?: [number | null, number | null, number, string | null] | null;
}) {
  const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  return [
    1, // 0 minTopupCny
    freshIso, // 1 fetchedAt
    "OPEN", // 2 gate1Policy
    "HTTP 200", // 3
    freshIso, // 4
    "VERIFIED", // 5 rateFlag
    1.0, // 6 rateExtracted
    "LOW_ENTRY", // 7 trialGrade
    opts.regFlags, // 8 regFlags (bit 0 = known, bit 1 = enabled)
    ["alipay"], // 9 payMethods
    "BASIC", // 10 supportGrade
    "文档", // 11
    null, // 12
    freshIso, // 13
    null, // 14
    0, // 15 channelMask
    opts.featureFlags, // 16 featureFlags
    "New API", // 17 systemLabel
    null, // 18 noticeExcerpt
    null, // 19 lastAnnouncementAt
    [], // 20 contactBadges
    opts.groups ?? [], // 21 groupSummary
    null, // 22 rateEvidence
    null, // 23 statusPageMeta
    null, // 24 infra
    null, // 25 postLoginGroupsCount
    null, // 26 keyVerifiedModels
    opts.signupBonus ?? null, // 27 signupBonus
  ];
}

function buildCharityAssets(opts?: { includeCoreAndStations?: boolean }): Fetcher {
  const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const includeSnap = opts?.includeCoreAndStations !== false;

  const files: Record<string, unknown> = {
    "/_internal_snap/evidence-stations.json": {
      schema: 3,
      updatedAt: freshIso,
      trackedModels: ["claude-sonnet-5-5"],
      s: {
        // 1. Closed registration: regFlags = 1 (known=1, enabled=0) — MUST be excluded everywhere
        "closed-reg.example": makeEvidenceTuple({
          regFlags: 1,
          featureFlags: FEATURE_FLAGS.checkinEnabled,
          signupBonus: [5.0, 5.0, 1, freshIso],
        }),
        // 2. Self-use mode: MUST be excluded everywhere
        "self-use.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: FEATURE_FLAGS.selfUseMode | FEATURE_FLAGS.checkinEnabled,
          signupBonus: [5.0, 5.0, 1, freshIso],
        }),
        // 3. Commercial paid station with a paid group named "测试" (1.8x) & fake $0 media plugin (not in charity-proof.json)
        "commercial-test-grp.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: 0,
          groups: [["测试", 1.8, 0, "高价测试线路"]],
          signupBonus: null,
        }),
        // 4. Open station with checkinEnabled ONLY (no bonus, no charity proof)
        "checkin-only.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: FEATURE_FLAGS.checkinEnabled,
          signupBonus: null,
        }),
        // 5. Priority 0: observed bonus + real free chat LLM + 0-ratio group (even if stale hasFree=false!)
        "both-proof.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: FEATURE_FLAGS.checkinEnabled,
          groups: [["fairuse", 0, 0, "公益免费分组"]],
          signupBonus: [1.5, null, 1, freshIso],
        }),
        // 6. Priority 1: observed bonus only (even if stale hasFree=false!)
        "obs-bonus-only.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: 0,
          signupBonus: [0.5, null, 0, freshIso],
        }),
        // 7. Priority 2: explicit $0 token chat LLM only
        "free-llm-only.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: 0,
          signupBonus: null,
        }),
        // 8. Priority 3: 0-ratio charity group only
        "free-grp-only.example": makeEvidenceTuple({
          regFlags: 3,
          featureFlags: 0,
          groups: [["公益免费", 0, 0, "社区公益免费组"]],
          signupBonus: null,
        }),
      },
    },
    "/_internal_snap/charity-proof.json": {
      schema: 1,
      updatedAt: freshIso,
      byDomain: {
        "closed-reg.example": [["deepseek-v3.2"], ["free"]],
        "self-use.example": [["deepseek-v3.2"], ["free"]],
        "both-proof.example": [["deepseek-v3.2", "qwen3.5-35b-a3b"], ["fairuse"]],
        "free-llm-only.example": [["deepseek-v4.1-flash"], []],
        "free-grp-only.example": [[], ["公益免费"]],
      },
    },
  };

  if (includeSnap) {
    files["/_internal_snap/core.json"] = {
      schema: 1,
      dataVersion: "charity-admission-test-v1",
      updatedAt: freshIso,
      corpus: {
        totalIndexed: 8,
        activeGateways: 8,
        pricedStations: 8,
        totalModels: 1,
        verifiedStations: 8,
        flaggedStations: 0,
        freeStations: 6,
      },
      flagships: [],
      families: [],
      adSlots: [],
      changes: [],
      verifications: {},
    };
    files["/_internal_snap/stations.json"] = {
      schema: 1,
      rows: [
        // Deliberately give commercial/lower-priority stations HIGHER raw score to verify charityPriority wins!
        makeStationTuple({ domain: "closed-reg.example", name: "ClosedReg", score: 99, hasFree: true }),
        makeStationTuple({ domain: "self-use.example", name: "SelfUse", score: 98, hasFree: true }),
        makeStationTuple({ domain: "commercial-test-grp.example", name: "CommercialTestGrp", score: 97, hasFree: true }),
        makeStationTuple({ domain: "checkin-only.example", name: "CheckinOnly", score: 96, hasFree: true }),
        makeStationTuple({ domain: "free-grp-only.example", name: "FreeGrpOnly", score: 95, hasFree: true }),
        makeStationTuple({ domain: "free-llm-only.example", name: "FreeLlmOnly", score: 94, hasFree: true }),
        makeStationTuple({ domain: "obs-bonus-only.example", name: "ObsBonusOnly", score: 85, hasFree: false }),
        makeStationTuple({ domain: "both-proof.example", name: "BothProof", score: 80, hasFree: false }),
      ],
    };
  }

  return {
    async fetch(input: RequestInfo | URL) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url).pathname;
      if (Object.prototype.hasOwnProperty.call(files, pathname)) {
        return new Response(JSON.stringify(files[pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
}

function createMockLeaderboardD1(): D1Database {
  const rows = [
    { domain: "closed-reg.example", name: "ClosedReg", score: 99, has_free: 1 },
    { domain: "self-use.example", name: "SelfUse", score: 98, has_free: 1 },
    { domain: "commercial-test-grp.example", name: "CommercialTestGrp", score: 97, has_free: 1 },
    { domain: "checkin-only.example", name: "CheckinOnly", score: 96, has_free: 1 },
    { domain: "free-grp-only.example", name: "FreeGrpOnly", score: 95, has_free: 1 },
    { domain: "free-llm-only.example", name: "FreeLlmOnly", score: 94, has_free: 1 },
    { domain: "obs-bonus-only.example", name: "ObsBonusOnly", score: 85, has_free: 0 },
    { domain: "both-proof.example", name: "BothProof", score: 80, has_free: 0 },
  ].map((s) => ({
    domain: s.domain,
    name: s.name,
    grade: "A",
    score: s.score,
    verif_level: "L2+",
    verif_tps: 60,
    verif_ttft_ms: 400,
    verif_cache_rate: 0.8,
    uptime_30d: 99.5,
    median_ms: 450,
    stability_score: 95,
    traffic_rank: 120000,
    topup_price: 1.0,
    off_pct: 55,
    model_count: 80,
    group_count: 3,
    has_free: s.has_free,
    has_web_chat: 0,
    has_caveat_groups: 0,
    has_anthropic: 1,
    cache_coverage: 75,
    claude_mon: 18.0,
    claude_in: 2.5,
    claude_out: 12.5,
    gpt_mon: 10.0,
    gpt_in: 1.5,
    gpt_out: 7.5,
    ds_mon: 2.0,
    ds_in: 0.2,
    ds_out: 0.8,
    dims_compact: "85,85,85,85,85,85,85",
    review_count: 3,
    review_avg: 4.6,
  }));

  return {
    prepare(sql: string) {
      return {
        bind() {
          return this;
        },
        async first() {
          if (sql.includes("FROM meta")) return { value: "2026-12-23T16:00:00Z" };
          if (sql.includes("total_indexed")) {
            return { total_indexed: rows.length, gateway_only_cnt: 0, flagged_cnt: 0, verified_all_cnt: rows.length };
          }
          if (sql.includes("total_stations")) {
            return {
              total_stations: rows.length,
              verified_cnt: rows.length,
              ranked_scale_cnt: rows.length,
              cache_ready_cnt: rows.length,
              stable_cnt: rows.length,
            };
          }
          return { cnt: rows.length };
        },
        async all() {
          if (sql.includes("FROM stations s")) {
            return { results: rows };
          }
          return { results: [] };
        },
        async run() {
          return { success: true };
        },
      };
    },
  } as unknown as D1Database;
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

async function fetchLeaderboardApi(env: Env, path: string, cookie: string) {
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

describe("Strict /free (公益站) admission & charity-proof enforcement", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePriceShieldCache();
    invalidatePartnerCache();
  });

  it("evaluateCharityEligibility enforces closed-reg, self-use, checkin-only, and priority rules", () => {
    const baseDossier = {
      systemLabel: "New API",
      registrationEnabled: true,
      emailVerify: false,
      turnstile: false,
      oauthProviders: [],
      checkinEnabled: false,
      webPlayground: false,
      drawingEnabled: false,
      videoTaskEnabled: false,
      subscriptionEnabled: false,
      selfUseMode: false,
      hasShot: false,
      payMethods: [],
      minTopupCny: null,
      supportGrade: null,
      supportSummary: null,
      contactBadges: [],
      statusPageUrl: null,
      noticeExcerpt: null,
      lastAnnouncementAt: null,
      channelTags: [],
      groupSummary: [],
      signupBonus: null,
    };

    // Closed registration rejected even with observed bonus, free models, and checkin
    const closedDefault = evaluateCharityEligibility(
      { ...baseDossier, registrationEnabled: false, checkinEnabled: true, signupBonus: { observedUsd: 2, declaredUsd: 2, observedAt: null } },
      null,
      { freeModels: ["deepseek-v3.2"], freeGroups: ["free"] },
      false,
    );
    expect(closedDefault.eligible).toBe(false);
    const closedCheckin = evaluateCharityEligibility(
      { ...baseDossier, registrationEnabled: false, checkinEnabled: true },
      null,
      null,
      true,
    );
    expect(closedCheckin.eligible).toBe(false);

    // Self-use mode rejected even with observed bonus, free models, and checkin
    const selfDefault = evaluateCharityEligibility(
      { ...baseDossier, selfUseMode: true, checkinEnabled: true, signupBonus: { observedUsd: 2, declaredUsd: null, observedAt: null } },
      null,
      { freeModels: ["deepseek-v3.2"], freeGroups: [] },
      false,
    );
    expect(selfDefault.eligible).toBe(false);
    const selfCheckin = evaluateCharityEligibility(
      { ...baseDossier, selfUseMode: true, checkinEnabled: true },
      null,
      null,
      true,
    );
    expect(selfCheckin.eligible).toBe(false);

    // Checkin-only station: excluded from default /free, admitted when onlyCheckin=true
    const checkinDefault = evaluateCharityEligibility({ ...baseDossier, checkinEnabled: true }, null, null, false);
    expect(checkinDefault.eligible).toBe(false);
    const checkinTab = evaluateCharityEligibility({ ...baseDossier, checkinEnabled: true }, null, null, true);
    expect(checkinTab.eligible).toBe(true);
    expect(checkinTab.charityPriority).toBe(4);

    // Priorities 0..3: Flagship free + (group|bonus) = 0, Flagship/0-ratio-group = 1, Mid-tier or >=$1 bonus = 2, Tiny/small = 3
    const p0 = evaluateCharityEligibility(
      { ...baseDossier, signupBonus: { observedUsd: 1, declaredUsd: null, observedAt: null } },
      null,
      { freeModels: ["deepseek-v3.2"], freeGroups: [] },
      false,
    );
    expect(p0.eligible).toBe(true);
    expect(p0.charityPriority).toBe(0);

    const p1 = evaluateCharityEligibility(
      baseDossier,
      null,
      { freeModels: ["deepseek-v4.1-flash"], freeGroups: [] },
      false,
    );
    expect(p1.eligible).toBe(true);
    expect(p1.charityPriority).toBe(1);

    const p2 = evaluateCharityEligibility(
      { ...baseDossier, signupBonus: { observedUsd: 1, declaredUsd: null, observedAt: null } },
      null,
      null,
      false,
    );
    expect(p2.eligible).toBe(true);
    expect(p2.charityPriority).toBe(2);

    const p3 = evaluateCharityEligibility(
      baseDossier,
      null,
      { freeModels: ["glm-4-flash", "glm-4.5-flash", "qwen3-8b"], freeGroups: [] },
      false,
    );
    expect(p3.eligible).toBe(true);
    expect(p3.charityPriority).toBe(3);
    // Tiny official-free models alone MUST NOT claim full_charity badge!
    expect(p3.categories.full_charity).toBe(false);
  });

  it("enforces strict /free admission, priority ranking, freeProof payload, and onlyCheckin toggle on snapshot leaderboard", async () => {
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: buildCharityAssets({ includeCoreAndStations: true }),
      SHIELD_SECRET: "test-secret-charity",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    // 1. Default onlyFree=1 (onlyCheckin omitted)
    const res = await fetchLeaderboardApi(env, "/api/v1/leaderboard?tier=priced&onlyFree=1&sort=recommend", cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      pagination: { total: number };
      rows: Array<{
        name: string;
        freeProof?: { freeModels: string[]; freeGroups: string[] } | null;
      }>;
    };
    expect(body.ok).toBe(true);
    expect(body.pagination.total).toBe(4);

    // Exact priority order: BothProof (0) > Priority-1 [FreeGrpOnly, FreeLlmOnly by score] > ObsBonusOnly (2)
    // ClosedReg, SelfUse, CommercialTestGrp, and CheckinOnly MUST ALL be excluded!
    expect(body.rows.map((r) => r.name)).toEqual([
      "BothProof",
      "FreeGrpOnly",
      "FreeLlmOnly",
      "ObsBonusOnly",
    ]);

    expect(body.rows[0]?.freeProof).toEqual({
      freeModels: ["deepseek-v3.2", "qwen3.5-35b-a3b"],
      freeGroups: ["fairuse"],
    });
    expect(body.rows[1]?.freeProof).toEqual({
      freeModels: [],
      freeGroups: ["公益免费"],
    });
    expect(body.rows[2]?.freeProof).toEqual({
      freeModels: ["deepseek-v4.1-flash"],
      freeGroups: [],
    });
    expect(body.rows[3]?.freeProof).toBeNull();

    // 2. onlyFree=1&onlyCheckin=1 includes open CheckinOnly + BothProof, still excludes ClosedReg & SelfUse!
    const resCheckin = await fetchLeaderboardApi(
      env,
      "/api/v1/leaderboard?tier=priced&onlyFree=1&onlyCheckin=1&sort=recommend",
      cookie,
    );
    expect(resCheckin.status).toBe(200);
    const bodyCheckin = (await resCheckin.json()) as {
      ok: boolean;
      pagination: { total: number };
      rows: Array<{ name: string }>;
    };
    expect(bodyCheckin.ok).toBe(true);
    expect(bodyCheckin.pagination.total).toBe(2);
    expect(bodyCheckin.rows.map((r) => r.name)).toEqual(["BothProof", "CheckinOnly"]);
  });

  it("enforces identical strict /free admission & freeProof on the D1 fallback path", async () => {
    const env = {
      DB: createMockLeaderboardD1(),
      ASSETS: buildCharityAssets({ includeCoreAndStations: false }),
      SHIELD_SECRET: "test-secret-charity-d1",
    } as unknown as Env;
    const cookie = await getSessionCookie(env);

    const res = await fetchLeaderboardApi(env, "/api/v1/leaderboard?tier=priced&onlyFree=1&sort=recommend", cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      pagination: { total: number };
      rows: Array<{
        name: string;
        freeProof?: { freeModels: string[]; freeGroups: string[] } | null;
      }>;
    };
    expect(body.ok).toBe(true);
    expect(body.pagination.total).toBe(4);
    expect(body.rows.map((r) => r.name)).toEqual([
      "BothProof",
      "FreeGrpOnly",
      "FreeLlmOnly",
      "ObsBonusOnly",
    ]);
    expect(body.rows[0]?.freeProof).toEqual({
      freeModels: ["deepseek-v3.2", "qwen3.5-35b-a3b"],
      freeGroups: ["fairuse"],
    });

    const resCheckin = await fetchLeaderboardApi(
      env,
      "/api/v1/leaderboard?tier=priced&onlyFree=1&onlyCheckin=1&sort=recommend",
      cookie,
    );
    expect(resCheckin.status).toBe(200);
    const bodyCheckin = (await resCheckin.json()) as {
      rows: Array<{ name: string }>;
    };
    expect(bodyCheckin.rows.map((r) => r.name)).toEqual(["BothProof", "CheckinOnly"]);
  });

  it("negative-caches missing charity-proof.json per ASSETS instance and resets when ASSETS swaps", async () => {
    let callsA = 0;
    const assetsA = {
      async fetch() {
        callsA++;
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as Fetcher;
    const envA = { ASSETS: assetsA } as unknown as Env;

    const first = await loadCharityProofSnapshot(envA);
    const second = await loadCharityProofSnapshot(envA);
    expect(first.byDomain.size).toBe(0);
    expect(second.byDomain.size).toBe(0);
    expect(callsA).toBe(1);

    let callsB = 0;
    const assetsB = {
      async fetch() {
        callsB++;
        return new Response(
          JSON.stringify({ schema: 1, updatedAt: "2026-12-23T00:00:00Z", byDomain: { "a.test": [["deepseek-v3.2"], []] } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    } as unknown as Fetcher;
    const envB = { ASSETS: assetsB } as unknown as Env;
    const loadedB = await loadCharityProofSnapshot(envB);
    expect(loadedB.byDomain.get("a.test")?.freeModels).toEqual(["deepseek-v3.2"]);
    expect(callsB).toBe(1);
  });

  it("classifies deterministic charity tiers (full_charity, model_free, signup_bonus, low_price_deal, checkin) accurately", () => {
    const baseDossier = {
      systemLabel: "New API",
      registrationEnabled: true,
      emailVerify: false,
      turnstile: false,
      oauthProviders: [],
      checkinEnabled: false,
      webPlayground: false,
      drawingEnabled: false,
      videoTaskEnabled: false,
      subscriptionEnabled: false,
      selfUseMode: false,
      hasShot: false,
      payMethods: [],
      minTopupCny: 10,
      supportGrade: null,
      supportSummary: null,
      contactBadges: [],
      statusPageUrl: null,
      noticeExcerpt: null,
      lastAnnouncementAt: null,
      channelTags: [],
      groupSummary: [],
      signupBonus: null,
    };
    const expensivePricing = { dsIn: 2.0, claudeIn: 20.0, gptIn: 12.0, offPct: 20 };

    // 1. full_charity via 3+ free models & minTopupCny === 0 (or null)
    const threeFreeZeroTopup = evaluateCharityEligibility(
      { ...baseDossier, minTopupCny: 0 },
      null,
      { freeModels: ["deepseek-v3.2", "qwen3.5", "glm-5"], freeGroups: [] },
      false,
      expensivePricing,
      "full_charity",
    );
    expect(threeFreeZeroTopup.eligible).toBe(true);
    expect(threeFreeZeroTopup.categories.full_charity).toBe(true);
    expect(threeFreeZeroTopup.categories.model_free).toBe(true);
    expect(threeFreeZeroTopup.categories.low_price_deal).toBe(false);
    expect(threeFreeZeroTopup.primaryCategory).toBe("full_charity");

    // 3+ free models with non-zero minTopupCny (10) does NOT qualify for full_charity
    const threeFreePaidTopup = evaluateCharityEligibility(
      { ...baseDossier, minTopupCny: 10 },
      null,
      { freeModels: ["deepseek-v3.2", "qwen3.5", "glm-5"], freeGroups: [] },
      false,
      expensivePricing,
      "full_charity",
    );
    expect(threeFreePaidTopup.eligible).toBe(false);
    expect(threeFreePaidTopup.categories.full_charity).toBe(false);
    expect(threeFreePaidTopup.categories.model_free).toBe(true);
    expect(threeFreePaidTopup.primaryCategory).toBe("model_free");

    // 2. low_price_deal triggers on eligible charity/checkin station with ultra-low pricing, NEVER on commercial station
    const commercialUltraLow = evaluateCharityEligibility(
      { ...baseDossier, minTopupCny: 0.5 },
      null,
      null,
      false,
      { dsIn: 0.1, claudeIn: 2.0, gptIn: 1.0, offPct: 90 },
      "low_price_deal",
    );
    expect(commercialUltraLow.eligible).toBe(false);
    expect(commercialUltraLow.categories.low_price_deal).toBe(false);

    const checkinUltraLow = evaluateCharityEligibility(
      { ...baseDossier, checkinEnabled: true, minTopupCny: 10 },
      null,
      null,
      false,
      { dsIn: 0.45, claudeIn: 20.0, gptIn: 12.0, offPct: 20 },
      "low_price_deal",
    );
    expect(checkinUltraLow.eligible).toBe(true);
    expect(checkinUltraLow.categories.low_price_deal).toBe(true);
    expect(checkinUltraLow.categories.checkin).toBe(true);
    expect(checkinUltraLow.isDefaultCharity).toBe(false);

    const bonusWithOneYuanTopup = evaluateCharityEligibility(
      { ...baseDossier, minTopupCny: 1, signupBonus: { observedUsd: null, declaredUsd: 1, observedAt: null } },
      null,
      null,
      false,
      expensivePricing,
      "low_price_deal",
    );
    expect(bonusWithOneYuanTopup.eligible).toBe(true);
    expect(bonusWithOneYuanTopup.categories.signup_bonus).toBe(true);
    expect(bonusWithOneYuanTopup.categories.low_price_deal).toBe(true);

    const bonusExpensive = evaluateCharityEligibility(
      { ...baseDossier, minTopupCny: 20, signupBonus: { observedUsd: 1, declaredUsd: null, observedAt: null } },
      null,
      null,
      false,
      expensivePricing,
      "low_price_deal",
    );
    expect(bonusExpensive.eligible).toBe(false);
    expect(bonusExpensive.categories.signup_bonus).toBe(true);
    expect(bonusExpensive.categories.low_price_deal).toBe(false);
  });

  it("filters freeCategory tiers and returns identical corpus freeCategoryCounts on both snapshot and D1 fallback", async () => {
    const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();

    const makeCustomStationTuple = (opts: {
      domain: string;
      name: string;
      score: number;
      dsIn: number | null;
      claudeIn: number | null;
      gptIn: number | null;
      offPct: number | null;
    }) => {
      const tup = makeStationTuple({ domain: opts.domain, name: opts.name, score: opts.score, hasFree: true });
      tup[15] = opts.offPct;
      tup[26] = opts.claudeIn;
      tup[29] = opts.gptIn;
      tup[32] = opts.dsIn;
      return tup;
    };

    const makeCustomEvidence = (opts: {
      regFlags: number;
      featureFlags: number;
      minTopupCny: number | null;
      groups?: Array<[string, number | null, number, string | null]>;
      signupBonus?: [number | null, number | null, number, string | null] | null;
    }) => {
      const tup = makeEvidenceTuple({
        regFlags: opts.regFlags,
        featureFlags: opts.featureFlags,
        groups: opts.groups,
        signupBonus: opts.signupBonus,
      });
      tup[0] = opts.minTopupCny;
      return tup;
    };

    const stationDefs = [
      // Closed & self-use: always excluded from all categories & counts
      { domain: "closed.test", name: "Closed", score: 99, dsIn: 0.1, claudeIn: 2, gptIn: 1, offPct: 90 },
      { domain: "self.test", name: "Self", score: 98, dsIn: 0.1, claudeIn: 2, gptIn: 1, offPct: 90 },
      // Commercial ultra-low: excluded from all categories & counts (not free, not checkin)
      { domain: "commercial-cheap.test", name: "CommercialCheap", score: 97, dsIn: 0.1, claudeIn: 2, gptIn: 1, offPct: 90 },
      // Tier: full_charity (0-ratio group) + model_free + signup_bonus + checkin + NOT low_price (expensive & minTopup 20)
      { domain: "full-grp.test", name: "FullGrp", score: 80, dsIn: 2.0, claudeIn: 20, gptIn: 12, offPct: 30 },
      // Tier: full_charity (3 free models & minTopup 0) + model_free + NOT signup_bonus + NOT low_price
      { domain: "full-3models.test", name: "Full3Models", score: 85, dsIn: 2.0, claudeIn: 20, gptIn: 12, offPct: 30 },
      // Tier: model_free (1 model) + low_price_deal (dsIn 0.4 <= 0.5)
      { domain: "model-cheap.test", name: "ModelCheap", score: 88, dsIn: 0.4, claudeIn: 20, gptIn: 12, offPct: 30 },
      // Tier: signup_bonus (observed) + NOT low_price
      { domain: "bonus-only.test", name: "BonusOnly", score: 86, dsIn: 2.0, claudeIn: 20, gptIn: 12, offPct: 30 },
      // Tier: checkin ONLY + low_price_deal (offPct 80 >= 75)
      { domain: "checkin-cheap.test", name: "CheckinCheap", score: 90, dsIn: 2.0, claudeIn: 20, gptIn: 12, offPct: 80 },
    ];

    const evidenceMap = {
      "closed.test": makeCustomEvidence({ regFlags: 1, featureFlags: FEATURE_FLAGS.checkinEnabled, minTopupCny: 0, signupBonus: [2, 2, 1, freshIso] }),
      "self.test": makeCustomEvidence({ regFlags: 3, featureFlags: FEATURE_FLAGS.selfUseMode | FEATURE_FLAGS.checkinEnabled, minTopupCny: 0, signupBonus: [2, 2, 1, freshIso] }),
      "commercial-cheap.test": makeCustomEvidence({ regFlags: 3, featureFlags: 0, minTopupCny: 0.5, signupBonus: null }),
      "full-grp.test": makeCustomEvidence({ regFlags: 3, featureFlags: FEATURE_FLAGS.checkinEnabled, minTopupCny: 20, groups: [["fairuse", 0, 0, "公益"]], signupBonus: [1.0, null, 1, freshIso] }),
      "full-3models.test": makeCustomEvidence({ regFlags: 3, featureFlags: 0, minTopupCny: 0, signupBonus: null }),
      "model-cheap.test": makeCustomEvidence({ regFlags: 3, featureFlags: 0, minTopupCny: 10, signupBonus: null }),
      "bonus-only.test": makeCustomEvidence({ regFlags: 3, featureFlags: 0, minTopupCny: 10, signupBonus: [0.5, null, 0, freshIso] }),
      "checkin-cheap.test": makeCustomEvidence({ regFlags: 3, featureFlags: FEATURE_FLAGS.checkinEnabled, minTopupCny: 10, signupBonus: null }),
    };

    const charityProofByDomain = {
      "closed.test": [["deepseek-v3.2"], ["free"]],
      "self.test": [["deepseek-v3.2"], ["free"]],
      "full-grp.test": [["deepseek-v3.2"], ["fairuse"]],
      "full-3models.test": [["deepseek-v3.2", "qwen3.5", "glm-5"], []],
      "model-cheap.test": [["deepseek-v4.1-flash"], []],
    };

    const expectedCounts: CharityCategoryCounts = {
      all: 4, // FullGrp, Full3Models, ModelCheap, BonusOnly
      full_charity: 2, // FullGrp, Full3Models
      model_free: 3, // FullGrp, Full3Models, ModelCheap
      signup_bonus: 2, // FullGrp, BonusOnly
      low_price_deal: 2, // ModelCheap (dsIn 0.4), CheckinCheap (offPct 80)
      checkin: 2, // FullGrp, CheckinCheap
    };

    const makeCustomAssets = (includeSnap: boolean): Fetcher => {
      const files: Record<string, unknown> = {
        "/_internal_snap/evidence-stations.json": {
          schema: 3,
          updatedAt: freshIso,
          trackedModels: ["claude-sonnet-5-5"],
          s: evidenceMap,
        },
        "/_internal_snap/charity-proof.json": {
          schema: 1,
          updatedAt: freshIso,
          byDomain: charityProofByDomain,
        },
      };
      if (includeSnap) {
        files["/_internal_snap/core.json"] = {
          schema: 1,
          dataVersion: "charity-tiers-test-v1",
          updatedAt: freshIso,
          corpus: {
            totalIndexed: stationDefs.length,
            activeGateways: stationDefs.length,
            pricedStations: stationDefs.length,
            totalModels: 1,
            verifiedStations: stationDefs.length,
            flaggedStations: 0,
            freeStations: 5,
          },
          flagships: [],
          families: [],
          adSlots: [],
          changes: [],
          verifications: {},
        };
        files["/_internal_snap/stations.json"] = {
          schema: 1,
          rows: stationDefs.map(makeCustomStationTuple),
        };
      }
      return {
        async fetch(input: RequestInfo | URL) {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          const pathname = new URL(url).pathname;
          if (Object.prototype.hasOwnProperty.call(files, pathname)) {
            return new Response(JSON.stringify(files[pathname]), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      } as unknown as Fetcher;
    };

    const makeCustomD1 = (): D1Database => {
      const dbRows = [...stationDefs]
        .sort((a, b) => b.score - a.score)
        .map((s) => ({
        domain: s.domain,
        name: s.name,
        grade: "A",
        score: s.score,
        verif_level: "L2+",
        verif_tps: 60,
        verif_ttft_ms: 400,
        verif_cache_rate: 0.8,
        uptime_30d: 99.5,
        median_ms: 450,
        stability_score: 95,
        traffic_rank: 120000,
        topup_price: 1.0,
        off_pct: s.offPct,
        model_count: 80,
        group_count: 3,
        has_free: 1,
        has_web_chat: 0,
        has_caveat_groups: 0,
        has_anthropic: 1,
        cache_coverage: 75,
        claude_mon: 18.0,
        claude_in: s.claudeIn,
        claude_out: 25.0,
        gpt_mon: 10.0,
        gpt_in: s.gptIn,
        gpt_out: 20.0,
        ds_mon: 2.0,
        ds_in: s.dsIn,
        ds_out: 4.0,
        dims_compact: "85,85,85,85,85,85,85",
        review_count: 3,
        review_avg: 4.6,
      }));
      return {
        prepare(sql: string) {
          return {
            bind() {
              return this;
            },
            async first() {
              if (sql.includes("FROM meta")) return { value: freshIso };
              if (sql.includes("total_indexed")) {
                return { total_indexed: dbRows.length, gateway_only_cnt: 0, flagged_cnt: 0, verified_all_cnt: dbRows.length };
              }
              if (sql.includes("total_stations")) {
                return {
                  total_stations: dbRows.length,
                  verified_cnt: dbRows.length,
                  ranked_scale_cnt: dbRows.length,
                  cache_ready_cnt: dbRows.length,
                  stable_cnt: dbRows.length,
                };
              }
              return { cnt: dbRows.length };
            },
            async all() {
              if (sql.includes("FROM stations s")) return { results: dbRows };
              return { results: [] };
            },
            async run() {
              return { success: true };
            },
          };
        },
      } as unknown as D1Database;
    };

    const verifyMode = async (env: Env) => {
      resetSnapshotCacheForTests();
      resetCurationCacheForTests();
      resetDataVersionCacheForTests();
      const cookie = await getSessionCookie(env);

      const cases: Array<{ qs: string; expectedNames: string[] }> = [
        { qs: "onlyFree=1", expectedNames: ["FullGrp", "ModelCheap", "Full3Models", "BonusOnly"] },
        { qs: "onlyFree=1&freeCategory=full_charity", expectedNames: ["FullGrp", "Full3Models"] },
        { qs: "onlyFree=1&freeCategory=model_free", expectedNames: ["FullGrp", "ModelCheap", "Full3Models"] },
        { qs: "onlyFree=1&freeCategory=signup_bonus", expectedNames: ["FullGrp", "BonusOnly"] },
        { qs: "onlyFree=1&freeCategory=low_price_deal", expectedNames: ["ModelCheap", "CheckinCheap"] },
        { qs: "onlyFree=1&freeCategory=checkin", expectedNames: ["FullGrp", "CheckinCheap"] },
        { qs: "onlyFree=1&onlyCheckin=1", expectedNames: ["FullGrp", "CheckinCheap"] },
      ];

      for (const tc of cases) {
        const res = await fetchLeaderboardApi(env, `/api/v1/leaderboard?tier=priced&sort=recommend&${tc.qs}`, cookie);
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          ok: boolean;
          freeCategoryCounts?: CharityCategoryCounts;
          pagination: { total: number };
          rows: Array<{ name: string; charityTier?: string | null; charityCategories?: string[] }>;
        };
        expect(body.ok).toBe(true);
        expect(body.freeCategoryCounts).toEqual(expectedCounts);
        expect(body.pagination.total).toBe(tc.expectedNames.length);
        expect(body.rows.map((r) => r.name)).toEqual(tc.expectedNames);
      }

      // Explicit non-checkin freeCategory combined with legacy onlyCheckin=1 keeps counts & rows 100% consistent
      const comboRes = await fetchLeaderboardApi(
        env,
        "/api/v1/leaderboard?tier=priced&sort=recommend&onlyFree=1&freeCategory=signup_bonus&onlyCheckin=1",
        cookie,
      );
      expect(comboRes.status).toBe(200);
      const comboBody = (await comboRes.json()) as {
        ok: boolean;
        freeCategoryCounts?: CharityCategoryCounts;
        pagination: { total: number };
        rows: Array<{ name: string }>;
      };
      expect(comboBody.ok).toBe(true);
      expect(comboBody.rows.map((r) => r.name)).toEqual(["FullGrp"]);
      expect(comboBody.pagination.total).toBe(1);
      expect(comboBody.freeCategoryCounts?.signup_bonus).toBe(1);
      expect(comboBody.freeCategoryCounts?.checkin).toBe(2);

      // Non-free leaderboard omits freeCategoryCounts
      const nonFreeRes = await fetchLeaderboardApi(env, "/api/v1/leaderboard?tier=priced&sort=recommend", cookie);
      expect(nonFreeRes.status).toBe(200);
      const nonFreeBody = (await nonFreeRes.json()) as { freeCategoryCounts?: CharityCategoryCounts };
      expect(nonFreeBody.freeCategoryCounts).toBeUndefined();
    };

    // Snapshot path
    await verifyMode({
      DB: createQuotaExceededDb(),
      ASSETS: makeCustomAssets(true),
      SHIELD_SECRET: "test-secret-tiers-snap",
    } as unknown as Env);

    // D1 fallback path
    await verifyMode({
      DB: makeCustomD1(),
      ASSETS: makeCustomAssets(false),
      SHIELD_SECRET: "test-secret-tiers-d1",
    } as unknown as Env);
  });
});
