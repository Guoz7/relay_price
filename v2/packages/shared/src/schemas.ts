import { z } from "zod";

export const StationGroupSchema = z.object({
  name: z.string(),
  ratio: z.number(),
  selectable: z.boolean().default(true),
  caveats: z.array(z.string()).default([]),
  desc: z.string().default(""),
  channelTags: z.array(z.string()).optional(),
});

export const ChannelTagIdSchema = z.enum([
  "official_direct",
  "cloud_enterprise",
  "aistudio",
  "ccmax_pool",
  "codex_pool",
  "kiro",
  "ide_proxy",
  "antigravity",
  "cli_channel",
  "official_reverse",
  "promo_mix",
  "welfare_free",
  "high_cache",
  "anti_trunc",
  "no_distill",
]);

export const ModelGroupOfferSchema = z.object({
  group: z.string(),
  ratio: z.number().nullable(),
  channelTags: z.array(ChannelTagIdSchema),
  desc: z.string().nullable(),
});

export const StationStatusPageMetaSchema = z.object({
  uptime24h: z.number().nullable(),
  status: z.string().nullable(),
  engine: z.string().nullable(),
  checkedAt: z.string().nullable(),
});

export const StationInfraSummarySchema = z.object({
  country: z.string().nullable(),
  cdn: z.string().nullable(),
  tlsValid: z.boolean().nullable(),
  tlsDays: z.number().nullable(),
  h3: z.boolean().nullable(),
});

export const MarketPublicTelemetrySchema = z.object({
  observedAt: z.string().nullable().optional(),
  perf24hReqs: z.number().nullable().optional(),
  perf24hSr: z.number().nullable().optional(),
  weekTokens: z.number().nullable().optional(),
  modelWeekTokens: z.number().nullable().optional(),
  totalUsers: z.number().int().positive().nullable().optional(),
  modelPerf24h: z
    .object({
      model: z.string(),
      sr: z.number(),
      reqs: z.number().optional(),
      latMs: z.number().optional(),
    })
    .nullable()
    .optional(),
});
export type MarketPublicTelemetry = z.infer<typeof MarketPublicTelemetrySchema>;

export const ModelTrafficMetricsSchema = z.object({
  orWeeklyTokens: z.number().nullable().optional(),
  orWeeklyReqs: z.number().nullable().optional(),
  orSpendSharePct: z.number().nullable().optional(),
  orTokenSharePct: z.number().nullable().optional(),
  relayWeekTokens: z.number().nullable().optional(),
  relayWeekSites: z.number().int().nonnegative().nullable().optional(),
  relay24hSr: z.number().min(0).max(100).nullable().optional(),
  relay24hReqs: z.number().int().nonnegative().nullable().optional(),
  relay24hLatMs: z.number().int().nonnegative().nullable().optional(),
  relay24hSites: z.number().int().nonnegative().nullable().optional(),
  keyVerifiedStations: z.number().int().nonnegative().nullable().optional(),
  verifStations: z.number().int().nonnegative().nullable().optional(),
  verifPassRate: z.number().min(0).max(100).nullable().optional(),
  verifMedianTtftMs: z.number().int().nonnegative().nullable().optional(),
  verifMedianTps: z.number().nonnegative().nullable().optional(),
  heatScore: z.number().min(0).max(100).nullable().optional(),
});
export type ModelTrafficMetrics = z.infer<typeof ModelTrafficMetricsSchema>;

export const PipelineManifestSchema = z.object({
  schema: z.string(),
  generatedAt: z.string(),
  overallStatus: z.enum(["healthy", "degraded", "failed"]),
  stages: z.array(
    z.object({
      name: z.string(),
      status: z.enum(["ok", "skipped", "failed"]),
      durationSec: z.number().optional(),
      note: z.string().optional(),
    }),
  ),
  datasets: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      count: z.number().int().nonnegative(),
      updatedAt: z.string().nullable().optional(),
      status: z.enum(["ok", "warn", "stale", "missing"]),
    }),
  ),
  guards: z.array(
    z.object({
      name: z.string(),
      passed: z.boolean(),
      detail: z.string().optional(),
    }),
  ),
});
export type PipelineManifest = z.infer<typeof PipelineManifestSchema>;

export const StationSignupBonusSchema = z.object({
  observedUsd: z.number().positive().nullable(),
  declaredUsd: z.number().positive().nullable(),
  checkinEnabled: z.boolean().optional(),
  observedAt: z.string().nullable(),
});
export type StationSignupBonus = z.infer<typeof StationSignupBonusSchema>;

export const CharityFreeProofSchema = z.object({
  freeModels: z.array(z.string()),
  freeGroups: z.array(z.string()),
});
export type CharityFreeProof = z.infer<typeof CharityFreeProofSchema>;

export const StationOverallStabilitySchema = z.object({
  uptime7d: z.number().min(0).max(100).nullable(),
  samples30d: z.number().int().nonnegative().nullable(),
  stableDays: z.number().int().nonnegative().nullable(),
  liveStatusMs: z.number().int().positive().nullable(),
  cfChallenged: z.boolean().optional(),
});
export type StationOverallStability = z.infer<typeof StationOverallStabilitySchema>;

export const StationDossierSchema = z.object({
  systemLabel: z.string().nullable(),
  registrationEnabled: z.boolean().nullable(),
  emailVerify: z.boolean().nullable(),
  turnstile: z.boolean().nullable(),
  oauthProviders: z.array(z.string()),
  checkinEnabled: z.boolean(),
  webPlayground: z.boolean(),
  drawingEnabled: z.boolean(),
  videoTaskEnabled: z.boolean(),
  subscriptionEnabled: z.boolean(),
  selfUseMode: z.boolean(),
  hasShot: z.boolean(),
  payMethods: z.array(z.string()),
  minTopupCny: z.number().nullable(),
  supportGrade: z.enum(["FULL", "BASIC", "DOCS_ONLY", "NONE"]).nullable(),
  supportSummary: z.string().nullable(),
  contactBadges: z.array(z.string()),
  statusPageUrl: z.string().nullable(),
  statusPageMeta: StationStatusPageMetaSchema.nullable().optional(),
  infra: StationInfraSummarySchema.nullable().optional(),
  noticeExcerpt: z.string().nullable(),
  lastAnnouncementAt: z.string().nullable(),
  channelTags: z.array(ChannelTagIdSchema),
  groupSummary: z.array(ModelGroupOfferSchema),
  postLoginGroupsCount: z.number().int().positive().nullable().optional(),
  keyVerifiedModels: z.object({
    count: z.number().int().positive(),
    protocols: z.array(z.string()),
    probedAt: z.string().nullable(),
  }).nullable().optional(),
  signupBonus: StationSignupBonusSchema.nullable().optional(),
  overallStability: StationOverallStabilitySchema.nullable().optional(),
});

// Keep the hand-written dossier interface in sync with the optional wire fields.
type PostLoginDossier = Pick<
  z.infer<typeof StationDossierSchema>,
  "postLoginGroupsCount" | "keyVerifiedModels" | "signupBonus" | "overallStability"
>;
declare module "./channels.js" {
  interface StationDossier extends PostLoginDossier {}
}

export const StationDimSchema = z.object({
  key: z.string(),
  label: z.string(),
  score: z.number(),
  known: z.boolean().default(true),
  note: z.string().default(""),
});

export const PriceZoneSchema = z.enum([
  "extreme-low-risk",
  "low-watch",
  "mainstream",
  "premium",
  "free",
]);

export const EvidenceGradeSchema = z.enum(["L-A", "L-B", "L-C", "L-D"]);
export type EvidenceGrade = z.infer<typeof EvidenceGradeSchema>;

export const Gate1PolicySchema = z.enum([
  "OPEN",
  "COMPANION",
  "BLOCKED",
  "CF_SHIELD",
  "REDIRECT",
  "TIMEOUT",
  "UNKNOWN",
]);
export type Gate1Policy = z.infer<typeof Gate1PolicySchema>;

export const RateFlagSchema = z.enum([
  "VERIFIED",
  "MULTI_SOURCE",
  "CLAIMED",
  "SUSPECTED_DEFAULT_73",
  "AMBIGUOUS_73",
  "LIKELY_TRUE_USD",
  "USD_FX_CONFLICT",
  "NULL_RATE",
  // Anchor-inferred true-USD 7.3 (never L-B; only pushes toward the more expensive reading) -> L-C
  "ANCHOR_INFERRED_73",
  // Rate stated verbatim in the station notice / top-up page -> L-B with interface corroboration, else L-C
  "NOTICE_EXPLICIT_RATE",
]);
export type RateFlag = z.infer<typeof RateFlagSchema>;

export const SupportGradeSchema = z.enum(["FULL", "BASIC", "DOCS_ONLY", "NONE"]);
export type SupportGrade = z.infer<typeof SupportGradeSchema>;

export const TrialGradeSchema = z.enum([
  "FREE",
  "CARD_KEY",
  "LOW_ENTRY",
  "MID_ENTRY",
  "HIGH_ENTRY",
  "UNKNOWN",
]);
export type TrialGrade = z.infer<typeof TrialGradeSchema>;

export const GateStatusItemSchema = z.object({
  gate: z.number().int().min(1).max(7),
  key: z.enum(["window", "model", "rate", "activity", "perf", "trial", "support"]),
  label: z.string(),
  grade: EvidenceGradeSchema,
  status: z.enum(["pass", "warn", "fail", "unknown"]),
  summary: z.string(),
  detail: z.string().nullable().optional(),
  probedAt: z.string().nullable().optional(),
  ttlHours: z.number(),
  expired: z.boolean().default(false),
});
export type GateStatusItem = z.infer<typeof GateStatusItemSchema>;

export const SevenGatePassportSchema = z.object({
  gate1Policy: Gate1PolicySchema,
  gate1Detail: z.string().nullable().optional(),
  rateGrade: EvidenceGradeSchema,
  rateFlag: RateFlagSchema,
  rateExtracted: z.number().nullable().optional(),
  rateEvidence: z.string().nullable().optional(),
  rateExpired: z.boolean().optional(),
  supportGrade: SupportGradeSchema,
  supportSummary: z.string().nullable().optional(),
  trialGrade: TrialGradeSchema,
  registrationEnabled: z.boolean().nullable().optional(),
  emailVerify: z.boolean().nullable().optional(),
  turnstile: z.boolean().nullable().optional(),
  payMethods: z.array(z.string()).default([]),
  hasStatusPage: z.boolean().default(false),
  statusPageUrl: z.string().nullable().optional(),
  strictVerified: z.boolean().default(false),
  passCount: z.number().int().min(0).max(7),
  failCount: z.number().int().min(0).max(7),
  gates: z.array(GateStatusItemSchema),
});
export type SevenGatePassport = z.infer<typeof SevenGatePassportSchema>;

export const TrialBadgeSchema = z.enum([
  "free_trial",
  "low_min_topup",
  "mid_min_topup",
  "high_min_topup",
  "unknown",
]);
export type TrialBadge = z.infer<typeof TrialBadgeSchema>;

export const Activity24hSchema = z.enum(["active", "idle_24h", "unknown"]);
export type Activity24h = z.infer<typeof Activity24hSchema>;

export const CurationTierSchema = z.enum([
  "tier1_verified",
  "tier2_indexed",
  "tier3_caution",
]);
export type CurationTier = z.infer<typeof CurationTierSchema>;

export const ModelVerifSummarySchema = z.object({
  level: z.enum(["model_verified", "station_only", "unverified"]),
  verdict: z.string().nullable(),
  verifiedAt: z.string().nullable(),
  ttftMs: z.number().nullable(),
  tps: z.number().nullable(),
  uptime24h: z.number().nullable(),
  sourceName: z.string().nullable(),
});
export type ModelVerifSummary = z.infer<typeof ModelVerifSummarySchema>;

export const VerifReportItemSchema = z.object({
  tier: z.string().nullable(),
  verdict: z.string(),
  modelSlug: z.string().nullable(),
  scope: z.enum(["model", "station"]).optional(),
  groupName: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  testMethod: z.string().nullable().optional(),
  ttlHours: z.number().nullable().optional(),
  checks: z.array(z.string()).optional(),
  uptime24h: z.number().nullable(),
  ttftMs: z.number().nullable(),
  tps: z.number().nullable(),
  cacheHitRate: z.number().nullable().optional(),
  iqPassed: z.number().nullable().optional(),
  iqTotal: z.number().nullable().optional(),
  sourceName: z.string().nullable(),
  summary: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  verifiedAt: z.string().nullable(),
});
export type VerifReportItem = z.infer<typeof VerifReportItemSchema>;

export const StationPolicyFlagsSchema = z.object({
  redlines: z.array(z.string()).optional(),
  perks: z.array(z.string()).optional(),
  excerpt: z.string().max(180).nullable().optional(),
});
export type StationPolicyFlags = z.infer<typeof StationPolicyFlagsSchema>;

export const StationOwnerClusterSchema = z.object({
  clusterId: z.string(),
  size: z.number().int().min(2),
  signals: z.array(z.string()).optional(),
  siblings: z.array(z.string()).optional(),
});
export type StationOwnerCluster = z.infer<typeof StationOwnerClusterSchema>;

export const StationTimeOfDayStabilitySchema = z.object({
  peakRate: z.number().min(0).max(100).nullable().optional(),
  peakSamples: z.number().int().nonnegative().optional(),
  peakMedianMs: z.number().int().nonnegative().nullable().optional(),
  dayRate: z.number().min(0).max(100).nullable().optional(),
  daySamples: z.number().int().nonnegative().optional(),
  offpeakRate: z.number().min(0).max(100).nullable().optional(),
  offpeakSamples: z.number().int().nonnegative().optional(),
  priceHikes90d: z.number().int().nonnegative().optional(),
  priceDrops90d: z.number().int().nonnegative().optional(),
  modelsRemoved90d: z.number().int().nonnegative().optional(),
});
export type StationTimeOfDayStability = z.infer<typeof StationTimeOfDayStabilitySchema>;

export const StationCapabilityFingerprintSchema = z.object({
  probedAt: z.string(),
  model: z.string(),
  modelMatch: z.boolean().nullable().optional(),
  toolCallOk: z.boolean().nullable().optional(),
  promptCacheHit: z.boolean().nullable().optional(),
  thinkingOk: z.boolean().nullable().optional(),
  billingConsistent: z.boolean().nullable().optional(),
  billingRatio: z.number().nonnegative().nullable().optional(),
  errorStillCharged: z.boolean().nullable().optional(),
  concurrencyOk: z.boolean().nullable().optional(),
  rateLimited429: z.boolean().nullable().optional(),
  context16kOk: z.boolean().nullable().optional(),
  imageModel: z.string().nullable().optional(),
  imageActualPx: z.string().nullable().optional(),
  imageLatencyMs: z.number().int().nonnegative().nullable().optional(),
  ttftMs: z.number().int().nonnegative().nullable().optional(),
  tps: z.number().nonnegative().nullable().optional(),
  source: z.string().optional(),
});
export type StationCapabilityFingerprint = z.infer<typeof StationCapabilityFingerprintSchema>;

export const MarketIntelSignalsSchema = z.object({
  redlines: z.array(z.string()).optional(),
  perks: z.array(z.string()).optional(),
  peakRate: z.number().min(0).max(100).nullable().optional(),
  peakSamples: z.number().int().nonnegative().optional(),
  peakDropPct: z.number().nullable().optional(),
  clusterSize: z.number().int().min(2).nullable().optional(),
  priceHikes90d: z.number().int().nonnegative().optional(),
  capability: StationCapabilityFingerprintSchema.nullable().optional(),
});
export type MarketIntelSignals = z.infer<typeof MarketIntelSignalsSchema>;

export const LiveBenchGroupRepSchema = z.object({
  prefR: z.number(),
  prefG: z.string(),
  minR: z.number(),
  maxR: z.number(),
});

export const LiveBenchParrotRoundSchema = z.tuple([
  z.string(),
  z.string(),
  z.string(),
  z.number(),
  z.string(),
  z.number().nullable(),
  z.number().nullable(),
]);

export const LiveBenchParrotFamilySchema = z.object({
  pass: z.number(),
  tot: z.number(),
  slots: z.string(),
  model: z.string(),
  rounds: z.array(LiveBenchParrotRoundSchema),
});

export const LiveBenchProbeMetricsSchema = z.object({
  n7d: z.number(),
  sr7d: z.number(),
  bars: z.string(),
  ttftLast: z.number().nullable(),
  ttftAvg: z.number().nullable(),
  tps: z.number().nullable(),
  hhmm: z.string(),
  lastAt: z.string(),
  cacheGpt: z.number().nullable(),
  cacheClaude: z.number().nullable(),
  cacheDs: z.number().nullable().optional(),
  pGpt: LiveBenchParrotFamilySchema.nullable().optional(),
  pClaude: LiveBenchParrotFamilySchema.nullable().optional(),
  pDs: LiveBenchParrotFamilySchema.nullable().optional(),
});

export const LiveBenchStationRecordSchema = z.object({
  sys: z.string().optional(),
  gpt: LiveBenchGroupRepSchema.optional(),
  claude: LiveBenchGroupRepSchema.optional(),
  ds: LiveBenchGroupRepSchema.optional(),
  lowR: z.number().optional(),
  fxTxt: z.string().optional(),
  ent: z.string().optional(),
  inv: z.boolean().optional(),
  probe: LiveBenchProbeMetricsSchema.optional(),
});

export const MarketRowSchema = z.object({
  domain: z.string(),
  siteToken: z.string().optional(),
  domainMasked: z.string().optional(),
  name: z.string(),
  grade: z.string(),
  score: z.number(),
  valueScore: z.number().optional(),
  verifLevel: z.string(),
  isFlagged: z.boolean(),
  isSelfOperated: z.boolean().optional(),
  isAffiliatePartner: z.boolean().optional(),
  partnerTier: z.enum(["self", "certified", "affiliate", "standard"]).optional(),
  supportsInvoice: z.boolean().optional(),
  supportsContract: z.boolean().optional(),
  supportsSla: z.boolean().optional(),
  /** In the public low-price risk observation zone: still visible and expandable for everyone. */
  lowPriceWatch: z.boolean().optional(),
  uptime30d: z.number().nullable(),
  medianMs: z.number().nullable(),
  p90Ms: z.number().nullable().optional(),
  hbStrip: z.string(),
  publicTelemetry: MarketPublicTelemetrySchema.nullable().optional(),
  trafficRank: z.number().nullable(),
  domainAgeDays: z.number().nullable(),
  modelCount: z.number(),
  groupCount: z.number(),
  hasFree: z.boolean(),
  hasWebChat: z.boolean(),
  hasCaveatGroups: z.boolean(),
  hasAnthropic: z.boolean().optional(),
  topupPrice: z.number().nullable().optional(),
  minTopupCny: z.number().nullable().optional(),
  trialBadge: TrialBadgeSchema.optional(),
  modelVerif: ModelVerifSummarySchema.optional(),
  verifReports: z.array(VerifReportItemSchema).optional(),
  activity24h: Activity24hSchema.optional(),
  /** Website answered recently (scrape success + live heartbeat). NOT proof that this model works. */
  siteReachableRecent: z.boolean().optional(),
  // ---- Table-truth fields (computed by the Worker; no tuple change needed) ----
  rateEvidence: z.string().nullable().optional(),
  rateExpired: z.boolean().optional(),
  rawUsdIn: z.number().nullable().optional(),
  rawUsdOut: z.number().nullable().optional(),
  cnyInRange: z.tuple([z.number(), z.number()]).nullable().optional(),
  cnyOutRange: z.tuple([z.number(), z.number()]).nullable().optional(),
  /** True only when THIS model produced a TTFT in a model-level probe. */
  hasModelProbedTtft: z.boolean().optional(),
  modelProbedTtftMs: z.number().nullable().optional(),
  modelProbedTps: z.number().nullable().optional(),
  modelProbeSource: z.string().nullable().optional(),
  /** Station-level external latency (model=unknown ping); never a model TTFT. */
  externalStationLatencyMs: z.number().nullable().optional(),
  externalProbeSource: z.string().nullable().optional(),
  /** Valid heartbeat samples in `hbStrip` (sample depth behind `uptime30d`). */
  uptimeSamples: z.number().nullable().optional(),
  /** Price relative to the official API (2.4 = 2.4 fold = 24%); null when no official price or L-D rate. */
  officialDiscountFold: z.number().nullable().optional(),
  curationTier: CurationTierSchema.optional(),
  curationReasons: z.array(z.string()).optional(),
  passport: SevenGatePassportSchema.optional(),
  channelTags: z.array(ChannelTagIdSchema).optional(),
  modelGroups: z.array(ModelGroupOfferSchema).optional(),
  dossier: StationDossierSchema.nullable().optional(),
  intelSignals: MarketIntelSignalsSchema.nullable().optional(),
  cacheCoverage: z.number().nullable().optional(),
  mirrorCount: z.number().optional(),
  mirrorDomains: z.array(z.string()).optional(),
  verifTps: z.number().nullable(),
  verifTtftMs: z.number().nullable(),
  verifCacheRate: z.number().nullable(),
  liveBench: LiveBenchStationRecordSchema.nullable().optional(),
  dims: z.array(z.number()),
  reviewCount: z.number(),
  reviewAvg: z.number().nullable(),
  quote: z.object({
    modelSlug: z.string(),
    rawModelName: z.string().nullable().optional(),
    rawModelAliasMismatch: z.boolean().optional(),
    defaultGroupAvailable: z.boolean().nullable().optional(),
    protocols: z.array(z.string()).optional(),
    fetchedAt: z.string().nullable().optional(),
    groupName: z.string(),
    groupRatio: z.number().optional(),
    lane: z.string(),
    kind: z.string().optional(),
    priceZone: PriceZoneSchema.optional(),
    inputCny: z.number().nullable(),
    outputCny: z.number().nullable(),
    cacheCny: z.number().nullable(),
    callCny: z.number().nullable().optional(),
    monthlyCny: z.number().nullable(),
    savingsPct: z.number().nullable(),
    isFree: z.boolean().optional(),
  }),
});

export type MarketRow = z.infer<typeof MarketRowSchema>;

export const MarketModelTabSchema = z.object({
  slug: z.string(),
  canonical: z.string(),
  displayName: z.string(),
  family: z.string(),
  stationCount: z.number(),
  officialInCny: z.number().nullable(),
  officialOutCny: z.number().nullable(),
  officialCacheCny: z.number().nullable(),
  /** Monthly estimate of the OFFICIAL API for the same workload (savings baseline). */
  officialMonthlyCny: z.number().nullable().optional(),
  medianMonthlyCny: z.number().nullable(),
});

export type MarketModelTab = z.infer<typeof MarketModelTabSchema>;

export const MarketResponseSchema = z.object({
  ok: z.literal(true),
  model: MarketModelTabSchema,
  flagships: z.array(MarketModelTabSchema),
  families: z.array(z.object({ id: z.string(), label: z.string(), count: z.number() })),
  kpis: z.object({
    totalMatched: z.number(),
    medianMonthlyCny: z.number().nullable(),
    medianSavingsPct: z.number().nullable(),
    topTrafficName: z.string().nullable(),
    topTrafficRank: z.number().nullable(),
    verifiedCount: z.number(),
    freeCount: z.number(),
    flaggedCount: z.number(),
  }),
  corpus: z
    .object({
      totalIndexed: z.number(),
      activeGateways: z.number(),
      pricedStations: z.number(),
      gatewayWithGroups: z.number().optional(),
      totalModels: z.number(),
      verifiedStations: z.number(),
      flaggedStations: z.number(),
    })
    .optional(),
  pagination: z.object({
    page: z.number(),
    pageSize: z.number(),
    total: z.number(),
    totalPages: z.number(),
  }),
  rows: z.array(MarketRowSchema),
  marqueeStations: z
    .array(
      z.object({
        domain: z.string(),
        siteToken: z.string().optional(),
        name: z.string(),
        score: z.number(),
        grade: z.string(),
        verifLevel: z.string(),
        uptime30d: z.number().nullable(),
        medianMs: z.number().nullable(),
        topupPrice: z.number().nullable(),
        hasFree: z.boolean(),
        modelCount: z.number(),
        monthlyCny: z.number().nullable(),
        savingsPct: z.number().nullable(),
        inputCny: z.number().nullable(),
        outputCny: z.number().nullable(),
      }),
    )
    .optional(),
  recentDeals: z
    .array(
      z.object({
        stationDomain: z.string(),
        siteToken: z.string().optional(),
        stationName: z.string(),
        modelSlug: z.string(),
        modelName: z.string(),
        oldInCny: z.number().nullable(),
        newInCny: z.number().nullable(),
        pctDelta: z.number().nullable(),
        occurredAt: z.string(),
      }),
    )
    .optional(),
  updatedAt: z.string().nullable(),
  curationSummary: z
    .object({
      tier1Count: z.number(),
      tier2Count: z.number(),
      tier3Count: z.number(),
      activeTier: z.enum(["all", "tier1", "tier2", "tier3"]),
      modelVerifiedCount: z.number(),
      aliasMismatchCount: z.number(),
    })
    .optional(),
  authGate: z
    .object({
      required: z.boolean(),
      previewLimit: z.number(),
      totalAvailable: z.number(),
    })
    .optional(),
  priceShield: z
    .object({
      enabled: z.boolean(),
      active: z.boolean(),
      mode: z.enum(["aggregate", "masked_rows"]),
      showShieldedCount: z.boolean(),
      shieldedCount: z.number(),
      lowPriceWatchCount: z.number().optional(),
      floorBasis: z.enum(["market_median", "none"]),
      effectiveFloorCny: z.number().nullable(),
      isMember: z.boolean().optional(),
      businessContact: z.object({
        headline: z.string(),
        subline: z.string(),
        enterpriseLabel: z.string().optional(),
        businessLabel: z.string(),
        email: z.string(),
        qqGroup: z.string(),
        wechat: z.string(),
        telegram: z.string(),
        enterpriseNote: z.string().optional(),
      }),
    })
    .optional(),
  maskedPreviewRows: z
    .array(
      z.object({
        label: z.string(),
        grade: z.string(),
        priceBand: z.string(),
        reason: z.string(),
      }),
    )
    .optional(),
  sceneApplied: z.string().optional(),
  priceZoneCounts: z
    .object({
      "extreme-low-risk": z.number(),
      "low-watch": z.number(),
      mainstream: z.number(),
      premium: z.number(),
      free: z.number(),
    })
    .optional(),
  channelTagCounts: z.record(z.number()).optional(),
});

export type PriceShieldMeta = NonNullable<z.infer<typeof MarketResponseSchema>["priceShield"]>;
export type MaskedPreviewRow = NonNullable<z.infer<typeof MarketResponseSchema>["maskedPreviewRows"]>[number];
export type MarketResponse = z.infer<typeof MarketResponseSchema>;

export const SanitizedSupplyPoolSchema = z.object({
  projectCount: z.number(),
  evaluatedSuppliersCount: z.number(),
  verifiedSuppliersCount: z.number(),
  onlineLinesCount: z.number(),
  rejectedTrapsCount: z.number(),
  tracks: z.array(
    z.object({
      id: z.string(),
      modelSlug: z.string(),
      title: z.string(),
      category: z.enum(["image", "video", "text"]),
      unitLabel: z.string(),
      officialBenchmarkCny: z.number().nullable(),
      lowestVerifiedUnitCny: z.number().nullable(),
      verifiedCount: z.number(),
      primaryCount: z.number(),
      backupCount: z.number(),
      rejectedCount: z.number(),
    }),
  ),
  anonymizedNodes: z.array(
    z.object({
      alias: z.string(),
      category: z.enum(["image", "video", "text"]),
      modelSlug: z.string(),
      stageLabel: z.string(),
      stageKind: z.enum(["primary", "backup", "pilot", "verified"]),
      effectiveUnitCny: z.number().nullable(),
      unitLabel: z.string(),
      uptime30d: z.number().nullable(),
      medianMs: z.number().nullable(),
      rateGrade: z.string(),
      billVerdict: z.string().nullable(),
    }),
  ),
});

export type SanitizedSupplyPool = z.infer<typeof SanitizedSupplyPoolSchema>;

export const StationDossierExtraSchema = z.object({
  fullNotice: z.string().max(700).nullable().optional(),
  hasFullNotice: z.boolean().optional(),
  docsUrl: z.string().nullable().optional(),
  shopUrl: z.string().nullable().optional(),
  supportUrl: z.string().nullable().optional(),
  qqGroups: z.array(z.string()).optional(),
  telegram: z.array(z.string()).optional(),
  wechat: z.array(z.string()).optional(),
  discord: z.string().nullable().optional(),
  loginMethods: z.array(z.string()).optional(),
  tokenPath: z.string().nullable().optional(),
  contactCounts: z
    .object({
      docs: z.number().int().nonnegative(),
      shop: z.number().int().nonnegative(),
      support: z.number().int().nonnegative(),
      community: z.number().int().nonnegative(),
    })
    .optional(),
  policy: StationPolicyFlagsSchema.nullable().optional(),
  ownerCluster: StationOwnerClusterSchema.nullable().optional(),
  timeOfDay: StationTimeOfDayStabilitySchema.nullable().optional(),
  capability: StationCapabilityFingerprintSchema.nullable().optional(),
});
export type StationDossierExtra = z.infer<typeof StationDossierExtraSchema>;

export const SiteDetailResponseSchema = z.object({
  ok: z.literal(true),
  station: z.object({
    domain: z.string(),
    siteToken: z.string().optional(),
    isDomainMasked: z.boolean().optional(),
    name: z.string(),
    score: z.number(),
    grade: z.string(),
    stage: z.number(),
    status: z.string(),
    isFlagged: z.boolean(),
    flagReason: z.string().nullable(),
    uptime30d: z.number().nullable(),
    medianMs: z.number().nullable(),
    p90Ms: z.number().nullable(),
    hbStrip: z.string(),
    trafficRank: z.number().nullable(),
    domainAgeDays: z.number().nullable(),
    stabilityScore: z.number(),
    offPct: z.number().nullable(),
    cheaperPct: z.number().nullable(),
    topupPrice: z.number().nullable(),
    topupNote: z.string().nullable(),
    verifLevel: z.string(),
    verifTps: z.number().nullable(),
    verifTtftMs: z.number().nullable(),
    verifCacheRate: z.number().nullable(),
    modelCount: z.number(),
    groupCount: z.number(),
    hasFree: z.boolean(),
    hasWebChat: z.boolean(),
    hasCaveatGroups: z.boolean(),
    endpoints: z.array(z.string()),
    tags: z.array(z.string()),
    groups: z.array(StationGroupSchema),
    dims: z.array(StationDimSchema),
    deepProfile: z.record(z.any()).optional(),
    serverAddress: z.string().nullable(),
    docsUrl: z.string().nullable(),
    fetchedAt: z.string(),
    isSelfOperated: z.boolean().optional(),
    isAffiliatePartner: z.boolean().optional(),
    partnerTier: z.enum(["self", "certified", "affiliate", "standard"]).optional(),
    supportsInvoice: z.boolean().optional(),
    supportsContract: z.boolean().optional(),
    supportsSla: z.boolean().optional(),
    priceZone: PriceZoneSchema.optional(),
    channelTags: z.array(ChannelTagIdSchema).optional(),
    dossier: StationDossierSchema.nullable().optional(),
  }),
  steadyAlternatives: z
    .array(
      z.object({
        domain: z.string(),
        siteToken: z.string().optional(),
        name: z.string(),
        isSelfOperated: z.boolean(),
        /** Dedicated self-operated recommendation slot (rendered apart from the organic pick). */
        isSelfOpPlacement: z.boolean().optional(),
        uptime30d: z.number().nullable(),
        medianMs: z.number().nullable(),
        score: z.number(),
        verifLevel: z.string(),
        monthlyCny: z.number().nullable(),
        modelSlug: z.string().nullable(),
        supportsInvoice: z.boolean(),
      }),
    )
    .optional(),
  flagshipQuotes: z.array(
    z.object({
      modelSlug: z.string(),
      canonical: z.string(),
      displayName: z.string(),
      groupName: z.string(),
      inputCny: z.number().nullable(),
      outputCny: z.number().nullable(),
      cacheCny: z.number().nullable(),
      monthlyCny: z.number().nullable(),
      savingsPct: z.number().nullable(),
      channelTags: z.array(ChannelTagIdSchema).optional(),
    }),
  ),
  latestVerification: z
    .object({
      tier: z.string(),
      verdict: z.string(),
      modelSlug: z.string(),
      uptime24h: z.number().nullable(),
      ttftMs: z.number().nullable(),
      tps: z.number().nullable(),
      cacheHitRate: z.number().nullable(),
      iqPassed: z.number().nullable(),
      iqTotal: z.number().nullable(),
      sourceName: z.string(),
      summary: z.string().nullable(),
      proofUrl: z.string().nullable().optional(),
      verifiedAt: z.string(),
    })
    .nullable(),
  verifications: z
    .array(
      z.object({
        tier: z.string(),
        verdict: z.string(),
        modelSlug: z.string(),
        uptime24h: z.number().nullable(),
        ttftMs: z.number().nullable(),
        tps: z.number().nullable(),
        cacheHitRate: z.number().nullable(),
        iqPassed: z.number().nullable(),
        iqTotal: z.number().nullable(),
        sourceName: z.string(),
        summary: z.string().nullable(),
        proofUrl: z.string().nullable().optional(),
        verifiedAt: z.string(),
      }),
    )
    .optional(),
  recentHealthDays: z.array(
    z.object({
      dayUtc: z.string(),
      checksOk: z.number(),
      checksTotal: z.number(),
      p50Ms: z.number().nullable(),
      p90Ms: z.number().nullable(),
    }),
  ),
  reviewSummary: z.object({
    count: z.number(),
    avg: z.number().nullable(),
  }),
  passport: SevenGatePassportSchema.optional(),
  supplyPool: SanitizedSupplyPoolSchema.optional(),
  observations: z.record(z.any()).optional(),
  dossierExtra: StationDossierExtraSchema.nullable().optional(),
});

export type SiteDetailResponse = z.infer<typeof SiteDetailResponseSchema>;

export const ReviewCreateSchema = z.object({
  rating: z.number().int().min(1).max(5),
  authorLabel: z.string().trim().min(1).max(24).default("匿名用户"),
  tags: z.array(z.string().max(20)).max(5).default([]),
  comment: z.string().trim().min(4).max(400),
});

export const RADAR_TICKET_RE = /^[A-Za-z0-9._-]{8,256}$/;

export const KeyVerifyRequestSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string().min(6).max(256),
  model: z.string().min(1).max(120).default("gpt-4o-mini"),
  protocol: z.enum(["openai", "anthropic"]).default("openai"),
  radarTicket: z.string().trim().max(256).optional(),
});

export const IntelSubmissionCreateSchema = z.object({
  category: z.enum(["pricing", "console", "speed", "issue", "other"]).default("pricing"),
  topupActual: z.string().trim().max(40).optional().default(""),
  minTopup: z.string().trim().max(40).optional().default(""),
  payments: z.array(z.string().max(16)).max(6).default([]),
  registerGate: z.string().trim().max(40).optional().default(""),
  trialBonus: z.string().trim().max(40).optional().default(""),
  lineTags: z.array(z.string().max(20)).max(6).default([]),
  notes: z.string().trim().max(400).optional().default(""),
  screenshotWebp: z.string().max(260_000).optional().nullable(),
  walletRedacted: z.boolean().default(true),
});

export const PlaygroundTemplateIdSchema = z.enum(["code_debug", "tech_translate", "json_extract"]);
export type PlaygroundTemplateId = z.infer<typeof PlaygroundTemplateIdSchema>;

export const PlaygroundChannelInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  domain: z.string(),
  isSelfOperated: z.boolean(),
  badge: z.string(),
  models: z.array(z.string()),
  inputCnyPerM: z.number().nullable(),
  outputCnyPerM: z.number().nullable(),
  dailyBudgetCny: z.number(),
  remainingBudgetCny: z.number(),
  ready: z.boolean(),
});
export type PlaygroundChannelInfo = z.infer<typeof PlaygroundChannelInfoSchema>;

export const PlaygroundConfigResponseSchema = z.object({
  ok: z.literal(true),
  liveReady: z.boolean(),
  turnstileRequired: z.boolean(),
  turnstileSitekey: z.string().nullable(),
  hourlyLimitPerIp: z.number(),
  dailyBudgetPerChannelCny: z.number(),
  models: z.array(
    z.object({
      slug: z.string(),
      displayName: z.string(),
      note: z.string(),
    }),
  ),
  templates: z.array(
    z.object({
      id: PlaygroundTemplateIdSchema,
      label: z.string(),
      description: z.string(),
      defaultSnippet: z.string(),
      maxSnippetChars: z.number(),
    }),
  ),
  channels: z.array(PlaygroundChannelInfoSchema),
});
export type PlaygroundConfigResponse = z.infer<typeof PlaygroundConfigResponseSchema>;

export const PlaygroundByokChannelSchema = z.object({
  label: z.string().trim().min(1).max(40),
  baseUrl: z.string().url(),
  apiKey: z.string().trim().min(6).max(256),
  modelName: z.string().trim().min(1).max(120),
  protocol: z.enum(["openai", "anthropic"]).default("openai"),
  inputCnyPerM: z.number().min(0).max(5000).optional().nullable(),
  outputCnyPerM: z.number().min(0).max(5000).optional().nullable(),
});

export const PlaygroundRunRequestSchema = z.object({
  model: z.string().trim().min(1).max(120),
  templateId: PlaygroundTemplateIdSchema,
  snippet: z.string().trim().min(4).max(600),
  channelIds: z.array(z.string().trim().min(1).max(40)).max(3).optional(),
  turnstileToken: z.string().trim().max(4096).optional(),
  byokChannels: z.array(PlaygroundByokChannelSchema).max(3).optional(),
});
export type PlaygroundRunRequest = z.infer<typeof PlaygroundRunRequestSchema>;

export const PlaygroundChannelResultSchema = z.object({
  channelId: z.string(),
  label: z.string(),
  domain: z.string(),
  isSelfOperated: z.boolean(),
  ok: z.boolean(),
  httpStatus: z.number(),
  ttftMs: z.number().nullable(),
  totalMs: z.number(),
  tps: z.number().nullable(),
  promptTokens: z.number().nullable(),
  completionTokens: z.number().nullable(),
  estCostCny: z.number().nullable(),
  rawModelEcho: z.string().nullable(),
  outputPreview: z.string(),
  error: z.string().nullable(),
});
export type PlaygroundChannelResult = z.infer<typeof PlaygroundChannelResultSchema>;

export const PlaygroundRunResponseSchema = z.object({
  ok: z.literal(true),
  mode: z.enum(["platform_pool", "byok"]),
  model: z.string(),
  templateId: PlaygroundTemplateIdSchema,
  testedAt: z.string(),
  hourlyRemaining: z.number().nullable(),
  results: z.array(PlaygroundChannelResultSchema),
});
export type PlaygroundRunResponse = z.infer<typeof PlaygroundRunResponseSchema>;
