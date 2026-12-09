import { z } from "zod";

export const StationGroupSchema = z.object({
  name: z.string(),
  ratio: z.number(),
  selectable: z.boolean().default(true),
  caveats: z.array(z.string()).default([]),
  desc: z.string().default(""),
});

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
  uptime30d: z.number().nullable(),
  medianMs: z.number().nullable(),
  hbStrip: z.string(),
  trafficRank: z.number().nullable(),
  domainAgeDays: z.number().nullable(),
  modelCount: z.number(),
  groupCount: z.number(),
  hasFree: z.boolean(),
  hasWebChat: z.boolean(),
  hasCaveatGroups: z.boolean(),
  hasAnthropic: z.boolean().optional(),
  topupPrice: z.number().nullable().optional(),
  cacheCoverage: z.number().nullable().optional(),
  mirrorCount: z.number().optional(),
  mirrorDomains: z.array(z.string()).optional(),
  verifTps: z.number().nullable(),
  verifTtftMs: z.number().nullable(),
  verifCacheRate: z.number().nullable(),
  dims: z.array(z.number()),
  reviewCount: z.number(),
  reviewAvg: z.number().nullable(),
  quote: z.object({
    modelSlug: z.string(),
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
      mode: z.enum(["aggregate", "masked_rows", "silent"]),
      showShieldedCount: z.boolean(),
      shieldedCount: z.number(),
      floorBasis: z.enum(["benchmark", "market_median", "mixed", "none"]),
      effectiveFloorCny: z.number().nullable(),
      benchmarkDomain: z.string().nullable(),
      isSubscriber: z.boolean(),
      unfilteredActive: z.boolean(),
      businessContact: z.object({
        headline: z.string(),
        subline: z.string(),
        subscriptionLabel: z.string(),
        enterpriseLabel: z.string().optional(),
        businessLabel: z.string(),
        email: z.string(),
        qqGroup: z.string(),
        wechat: z.string(),
        telegram: z.string(),
        subscriptionNote: z.string(),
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
});

export type PriceShieldMeta = NonNullable<z.infer<typeof MarketResponseSchema>["priceShield"]>;
export type MaskedPreviewRow = NonNullable<z.infer<typeof MarketResponseSchema>["maskedPreviewRows"]>[number];
export type MarketResponse = z.infer<typeof MarketResponseSchema>;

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
    supportsInvoice: z.boolean().optional(),
    supportsContract: z.boolean().optional(),
    supportsSla: z.boolean().optional(),
    priceZone: PriceZoneSchema.optional(),
  }),
  steadyAlternatives: z
    .array(
      z.object({
        domain: z.string(),
        siteToken: z.string().optional(),
        name: z.string(),
        isSelfOperated: z.boolean(),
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
