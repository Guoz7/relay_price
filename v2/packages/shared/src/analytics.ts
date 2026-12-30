import { z } from "zod";
import { PipelineManifestSchema } from "./schemas.js";

export const AnalyticsFreshnessSchema = z.object({
  builtAt: z.string(),
  marketAt: z.string().nullable(),
  timeseriesRange: z.string().nullable(),
  verificationsAt: z.string().nullable(),
  trafficAt: z.string().nullable(),
  liveBenchAt: z.string().nullable(),
  stressAt: z.string().nullable(),
  postloginAt: z.string().nullable(),
  deliveryAt: z.string().nullable(),
  livenessAt: z.string().nullable().optional(),
  noticesAt: z.string().nullable().optional(),
  configChangesAt: z.string().nullable().optional(),
});
export type AnalyticsFreshness = z.infer<typeof AnalyticsFreshnessSchema>;

export const AnalyticsFrontierPointSchema = z.object({
  slug: z.string(),
  label: z.string(),
  fam: z.string(),
  cur: z.string(),
  note: z.string(),
  offIn: z.number(),
  p25: z.number(),
  p50: z.number(),
  n: z.number().int().nonnegative(),
  aa: z.number().nullable(),
  coding: z.number().nullable(),
  vals: z.number().nullable(),
  saveP50: z.number(),
  saveP25: z.number(),
});
export type AnalyticsFrontierPoint = z.infer<typeof AnalyticsFrontierPointSchema>;

/** [YYYY-MM-DD, p25, p50, p75, sampleCount] — nulls preserved on unsampled days */
export const AnalyticsTimeseriesTupleSchema = z.tuple([
  z.string(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().nullable(),
  z.number().int().nonnegative().nullable(),
]);

export const AnalyticsTimeseriesSeriesSchema = z.object({
  label: z.string(),
  offIn: z.number(),
  cur: z.string(),
  note: z.string(),
  calDays: z.number().int().nonnegative(),
  sampledDays: z.number().int().nonnegative(),
  pts: z.array(AnalyticsTimeseriesTupleSchema),
});
export type AnalyticsTimeseriesSeries = z.infer<typeof AnalyticsTimeseriesSeriesSchema>;

export const AnalyticsMarketVoteItemSchema = z.object({
  slug: z.string(),
  rwT: z.number(),
  orT: z.number().nullable(),
  sr24: z.number().nullable(),
  req24M: z.number(),
  sites: z.number().int().nonnegative(),
});
export type AnalyticsMarketVoteItem = z.infer<typeof AnalyticsMarketVoteItemSchema>;

export const AnalyticsStressWaveSchema = z.object({
  n: z.number().int().positive(),
  pass: z.number().int().nonnegative(),
  tested: z.number().int().nonnegative(),
});

export const AnalyticsStressTopItemSchema = z.object({
  d: z.string(),
  model: z.string(),
  tpm: z.number().int().nonnegative(),
  aggTps: z.number(),
  conc: z.number().int().nonnegative(),
  p50Ms: z.number().int().nonnegative(),
  wallS: z.number().nullable(),
  totTok: z.number().int().nonnegative(),
  ad: z.string(),
  inCny: z.number().nullable(),
});
export type AnalyticsStressTopItem = z.infer<typeof AnalyticsStressTopItemSchema>;

export const AnalyticsCacheRunSchema = z.object({
  d: z.string(),
  model: z.string(),
  lane: z.string(),
  pct: z.number(),
  ptok: z.number().int().nonnegative(),
  ctok: z.number().int().nonnegative(),
});
export type AnalyticsCacheRun = z.infer<typeof AnalyticsCacheRunSchema>;

export const AnalyticsNamedBenchItemSchema = z.object({
  d: z.string(),
  rawM: z.string(),
  inCny: z.number().nullable(),
  grp: z.string(),
  pMatch: z.enum(["exact_group", "station_min", "unmatched"]),
  tps: z.number().nullable(),
  ttft: z.number().nullable(),
  lat: z.number().nullable(),
  pass12: z.number().nullable(),
  consTxt: z.string().nullable(),
  up24: z.number().nullable(),
  cachePct: z.number().nullable(),
  hasLocal: z.boolean(),
  verdict: z.string(),
});
export type AnalyticsNamedBenchItem = z.infer<typeof AnalyticsNamedBenchItemSchema>;

export const AnalyticsNamedBenchGroupSchema = z.object({
  label: z.string(),
  offIn: z.number(),
  cur: z.string(),
  rows: z.array(AnalyticsNamedBenchItemSchema),
});
export type AnalyticsNamedBenchGroup = z.infer<typeof AnalyticsNamedBenchGroupSchema>;

export const AnalyticsUpsetRowSchema = z.object({
  bits: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]),
  n: z.number().int().nonnegative(),
  lbl: z.string(),
});

export const AnalyticsOpsOutageRowSchema = z.object({
  d: z.string(),
  cf: z.number().int().nonnegative(),
  err: z.string(),
  statusHttp: z.number().int().nullable(),
  pricingHttp: z.number().int().nullable(),
  models: z.number().int().nonnegative(),
  lastAttemptAt: z.string(),
  lastOkAt: z.string().nullable(),
  isActive: z.boolean(),
});
export type AnalyticsOpsOutageRow = z.infer<typeof AnalyticsOpsOutageRowSchema>;

export const AnalyticsOpsProbeRowSchema = z.object({
  d: z.string(),
  sr: z.number(),
  ok: z.number().int().nonnegative(),
  tot: z.number().int().nonnegative(),
  ttftMs: z.number().nullable(),
  cachePct: z.number().nullable(),
  driftPct: z.number().nullable(),
});
export type AnalyticsOpsProbeRow = z.infer<typeof AnalyticsOpsProbeRowSchema>;

export const AnalyticsOpsConfigChangeRowSchema = z.object({
  at: z.string(),
  d: z.string(),
  kind: z.enum(["groupRatio", "topupRate", "fxRate"]),
  text: z.string(),
  isActive: z.boolean(),
});
export type AnalyticsOpsConfigChangeRow = z.infer<typeof AnalyticsOpsConfigChangeRowSchema>;

export const AnalyticsOpsNoticeUpdateRowSchema = z.object({
  at: z.string(),
  d: z.string(),
  changeType: z.enum(["updated", "new"]),
  tags: z.array(z.string()),
  oldExcerpt: z.string().nullable(),
  newExcerpt: z.string(),
  isActive: z.boolean(),
});
export type AnalyticsOpsNoticeUpdateRow = z.infer<typeof AnalyticsOpsNoticeUpdateRowSchema>;

export const AnalyticsOpsSignalNoticeRowSchema = z.object({
  at: z.string(),
  d: z.string(),
  tags: z.array(z.string()),
  excerpt: z.string(),
  isActive: z.boolean(),
});
export type AnalyticsOpsSignalNoticeRow = z.infer<typeof AnalyticsOpsSignalNoticeRowSchema>;

export const AnalyticsOpsSchema = z.object({
  lastRunAt: z.string().nullable(),
  lastRunMode: z.string().nullable(),
  lastRunOk: z.number().int().nonnegative(),
  lastRunFail: z.number().int().nonnegative(),
  lastRunDomains: z.number().int().nonnegative(),
  universeTotal: z.number().int().nonnegative(),
  universeHealth: z.object({
    ok: z.number().int().nonnegative(),
    warn1_2: z.number().int().nonnegative(),
    degraded3_5: z.number().int().nonnegative(),
    down6_15: z.number().int().nonnegative(),
    deadGt15: z.number().int().nonnegative(),
  }),
  activeTotal: z.number().int().nonnegative(),
  activeHealth: z.object({
    ok: z.number().int().nonnegative(),
    warn1_2: z.number().int().nonnegative(),
    degraded3_5: z.number().int().nonnegative(),
    downGt5: z.number().int().nonnegative(),
  }),
  probeDaily: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
  errorReasons: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
  recentOutages: z.array(AnalyticsOpsOutageRowSchema),
  statusPages: z.object({
    total: z.number().int().nonnegative(),
    operational: z.number().int().nonnegative(),
    degraded: z.number().int().nonnegative(),
    observed: z.number().int().nonnegative(),
    updatedAt: z.string().nullable(),
  }),
  activeProbes: z.object({
    total: z.number().int().nonnegative(),
    healthy: z.number().int().nonnegative(),
    degraded: z.number().int().nonnegative(),
    down: z.number().int().nonnegative(),
    updatedAt: z.string().nullable(),
    rows: z.array(AnalyticsOpsProbeRowSchema),
  }),
  configChanges: z.object({
    totalDomains: z.number().int().nonnegative(),
    totalEvents: z.number().int().nonnegative(),
    byType: z.object({
      groupRatio: z.number().int().nonnegative(),
      topupRate: z.number().int().nonnegative(),
      fxRate: z.number().int().nonnegative(),
    }),
    daily: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
    recent: z.array(AnalyticsOpsConfigChangeRowSchema),
  }),
  notices: z.object({
    trackedStations: z.number().int().nonnegative(),
    updatedTotal: z.number().int().nonnegative(),
    newTotal: z.number().int().nonnegative(),
    signalCounts: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
    daily: z.array(z.tuple([z.string(), z.number().int().nonnegative(), z.number().int().nonnegative()])),
    recentUpdates: z.array(AnalyticsOpsNoticeUpdateRowSchema),
    highSignal: z.array(AnalyticsOpsSignalNoticeRowSchema),
  }),
});
export type AnalyticsOps = z.infer<typeof AnalyticsOpsSchema>;

export const AnalyticsAtlasSnapshotSchema = z.object({
  schema: z.literal("analytics_atlas_v1"),
  generatedAt: z.string(),
  dataVersion: z.string().nullable(),
  freshness: AnalyticsFreshnessSchema,
  meta: z.object({
    activeStations: z.number().int().nonnegative(),
    totalStations: z.number().int().nonnegative(),
    modelP50: z.number().int().nonnegative().nullable(),
    modelP90: z.number().int().nonnegative().nullable(),
    tsCalDays: z.number().int().nonnegative(),
    tsSampledDays: z.number().int().nonnegative(),
    lbRuns: z.number().int().nonnegative(),
    vEvents: z.number().int().nonnegative(),
    vStations: z.number().int().nonnegative(),
    vSources: z.number().int().nonnegative(),
  }),
  verdicts: z.object({
    authentic: z.number().int().nonnegative(),
    verified_live: z.number().int().nonnegative(),
    suspect: z.number().int().nonnegative(),
    downgraded: z.number().int().nonnegative(),
    fake: z.number().int().nonnegative(),
  }),
  allSources: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
  frontier: z.array(AnalyticsFrontierPointSchema),
  timeseries: z.record(z.string(), AnalyticsTimeseriesSeriesSchema),
  namedBench: z.record(z.string(), AnalyticsNamedBenchGroupSchema).default({}),
  marketVote: z.array(AnalyticsMarketVoteItemSchema),
  stress: z.object({
    probed: z.number().int().nonnegative(),
    waves: z.array(AnalyticsStressWaveSchema),
    rl429: z.number().int().nonnegative(),
    billOk: z.number().int().nonnegative(),
    billMeas: z.number().int().nonnegative(),
    billOver: z.number().int().nonnegative(),
    errFalse: z.number().int().nonnegative(),
    errTrue: z.number().int().nonnegative(),
    errUnk: z.number().int().nonnegative(),
    top: z.array(AnalyticsStressTopItemSchema),
  }),
  cache: z.object({
    total: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    ge90Runs: z.number().int().nonnegative(),
    ge90Doms: z.number().int().nonnegative(),
    zeroRuns: z.number().int().nonnegative(),
    runs: z.array(AnalyticsCacheRunSchema),
    top: z.array(AnalyticsCacheRunSchema),
  }),
  supply: z.object({
    union4: z.number().int().nonnegative(),
    all4: z.number().int().nonnegative(),
    upset: z.array(AnalyticsUpsetRowSchema),
    onlineN: z.number().int().nonnegative(),
    offlineTopupN: z.number().int().nonnegative(),
    onLe1: z.number().int().nonnegative(),
    onLe10: z.number().int().nonnegative(),
    onLe50: z.number().int().nonnegative(),
    onGt50: z.number().int().nonnegative(),
    payN: z.number().int().nonnegative(),
    pays: z.object({
      alipay: z.number().int().nonnegative(),
      wechat: z.number().int().nonnegative(),
      card: z.number().int().nonnegative(),
      crypto: z.number().int().nonnegative(),
    }),
    bonusN: z.number().int().nonnegative(),
    bonusObs: z.number().int().nonnegative(),
    checkin: z.number().int().nonnegative(),
    peakN: z.number().int().nonnegative(),
    peak99: z.number().int().nonnegative(),
    peak70: z.number().int().nonnegative(),
    peakLow: z.number().int().nonnegative(),
    ageN: z.number().int().nonnegative(),
    age2y: z.number().int().nonnegative(),
    age1y: z.number().int().nonnegative(),
    age6m: z.number().int().nonnegative(),
    ageNew: z.number().int().nonnegative(),
  }),
  ops: AnalyticsOpsSchema.optional(),
});
export type AnalyticsAtlasSnapshot = z.infer<typeof AnalyticsAtlasSnapshotSchema>;

export const AdminAnalyticsResponseSchema = z.object({
  ok: z.literal(true),
  atlas: AnalyticsAtlasSnapshotSchema,
  pipeline: PipelineManifestSchema.nullable(),
});
export type AdminAnalyticsResponse = z.infer<typeof AdminAnalyticsResponseSchema>;
