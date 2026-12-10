import {
  computeHourBucketIso,
  normalizeCanonicalGroup,
  normalizeCanonicalModel,
  VERIFY_PACKAGE_SPECS,
  VERIFY_TIER_SPECS,
  type ExecutableVerifyTierId,
  type FinalVerifyVerdict,
  type VerifyCommonsEntry,
  type VerifyReportV2,
} from "@relay/shared";
import { safeJsonParse, type Env } from "../env.js";
import { sha256Hex, verifyReportSignature } from "./report-signer.js";

export const COMMONS_RISK_BOUNDARY_NOTE =
  "仅代表同站点同公共分组 24 小时内基准实测，不保证专属定制组或高并发峰值下的路由一致";

const PUBLISH_RATE_LIMIT_PER_HOUR = 5;
const PUBLISH_RATE_TTL_SEC = 3600;
const POOL_MAX_SHARE_RATIO = 0.8;

export interface BuildPoolKeyParams {
  stationDomain: string;
  model: string;
  canonicalGroup?: string | null;
  protocol: string;
  timeBucket?: string | null;
}

export interface CommonsLookupResult {
  matchedCount: number;
  entry: VerifyCommonsEntry | null;
}

export interface ListCommonsFilters {
  stationDomain?: string | null;
  model?: string | null;
  canonicalGroup?: string | null;
  protocol?: string | null;
  limit?: number;
  includeExpired?: boolean;
  nowIso?: string;
}

export interface PublishReportResult {
  ok: boolean;
  published: boolean;
  status: 200 | 400 | 403 | 409 | 429 | 503;
  code:
    | "published"
    | "invalid_report"
    | "invalid_signature"
    | "verdict_not_eligible"
    | "tier_not_eligible"
    | "report_expired"
    | "duplicate_self_flood"
    | "rate_limited"
    | "db_unavailable";
  poolKey: string;
  entry: VerifyCommonsEntry | null;
  error?: string;
}

interface PoolJoinedRow {
  pool_key: string;
  report_id: string;
  station_domain: string;
  canonical_model: string;
  canonical_group: string;
  protocol: string;
  tier: string;
  authoritative_level: string;
  final_verdict: string;
  reuse_count: number | null;
  expires_at: string;
  created_at: string;
  model?: string | null;
  test_mode?: string | null;
  auth_score?: number | null;
  iq_score?: number | null;
  overall_score?: number | null;
  actual_fx_cny?: number | null;
  billing_deviation_pct?: number | null;
  prompt_seed?: string | null;
  report_json?: string | null;
}

/**
 * Normalizes a relay station domain or URL into a canonical lowercase hostname.
 */
export function normalizeStationDomain(raw: string | null | undefined): string {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname.toLowerCase();
    } catch {
      s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    }
  }
  s = s.replace(/^\[|\]$/g, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  return s;
}

function getUsableDb(env: Env): D1Database | null {
  const db = env?.DB as unknown as { prepare?: unknown } | undefined;
  if (!db || typeof db.prepare !== "function") return null;
  return env.DB;
}

function resolveAuthoritativeLevel(report: Pick<VerifyReportV2, "testMode">): "A" | "B" {
  return report.testMode === "platform_blind" ? "A" : "B";
}

function resolveTierMaxCreditsCny(tier: ExecutableVerifyTierId): number {
  const tierSpec = VERIFY_TIER_SPECS.find((item) => item.id === tier);
  if (!tierSpec || tierSpec.estimatedHostedPriceCny <= 0) return 0;
  const maxSubsidyPct = VERIFY_PACKAGE_SPECS.reduce(
    (max, pkg) => Math.max(max, pkg.firstTestShareSubsidyPct),
    0,
  );
  const effectiveRatio = maxSubsidyPct > 0 ? POOL_MAX_SHARE_RATIO : 0;
  return Number((tierSpec.estimatedHostedPriceCny * effectiveRatio).toFixed(2));
}

function isExecutableTier(tier: string): tier is ExecutableVerifyTierId {
  return tier === "l0" || tier === "l1" || tier === "l2" || tier === "l3";
}

const TIER_RANK: Record<string, number> = { l0: 0, l1: 1, l2: 2, l3: 3 };

function asVerdict(raw: string): FinalVerifyVerdict {
  if (raw === "PASS" || raw === "PARTIAL" || raw === "FAIL" || raw === "SUSPECTED_CHEATING") {
    return raw;
  }
  return "PARTIAL";
}

/**
 * Computes the deterministic SHA-256 reuse-pool key from canonical relay tuple dimensions.
 */
export async function buildPoolKey(params: BuildPoolKeyParams): Promise<string>;
export async function buildPoolKey(
  stationDomain: string,
  model: string,
  canonicalGroup?: string | null,
  protocol?: string,
  timeBucket?: string | null,
): Promise<string>;
export async function buildPoolKey(
  paramsOrDomain: BuildPoolKeyParams | string,
  modelArg?: string,
  canonicalGroupArg?: string | null,
  protocolArg?: string,
  timeBucketArg?: string | null,
): Promise<string> {
  const input: BuildPoolKeyParams =
    typeof paramsOrDomain === "string"
      ? {
          stationDomain: paramsOrDomain,
          model: modelArg ?? "",
          canonicalGroup: canonicalGroupArg,
          protocol: protocolArg ?? "openai",
          timeBucket: timeBucketArg,
        }
      : paramsOrDomain;

  const domain = normalizeStationDomain(input.stationDomain);
  const canonicalModel = normalizeCanonicalModel(input.model);
  const canonicalGroup = normalizeCanonicalGroup(input.canonicalGroup);
  const protocol = String(input.protocol || "openai").trim().toLowerCase() || "openai";
  const timeBucket = String(input.timeBucket || "").trim() || computeHourBucketIso();
  return sha256Hex(`${domain}|${canonicalModel}|${canonicalGroup}|${protocol}|${timeBucket}`);
}

async function mapJoinedRowToCommonsEntry(
  row: PoolJoinedRow,
  env: Env,
): Promise<VerifyCommonsEntry> {
  const parsedReport = row.report_json
    ? safeJsonParse<VerifyReportV2 | null>(row.report_json, null)
    : null;
  let signatureValid = false;
  if (parsedReport && typeof parsedReport === "object" && parsedReport.signature) {
    try {
      const check = await verifyReportSignature(parsedReport, env);
      signatureValid = check.verified;
    } catch {
      signatureValid = false;
    }
  }

  const tier: ExecutableVerifyTierId = isExecutableTier(row.tier) ? row.tier : "l2";
  const testMode =
    parsedReport?.testMode === "platform_blind" || row.test_mode === "platform_blind"
      ? "platform_blind"
      : "byok";
  const authoritativeLevel: "A" | "B" =
    row.authoritative_level === "A" || testMode === "platform_blind" ? "A" : "B";

  return {
    poolKey: row.pool_key,
    reportId: row.report_id,
    stationDomain: row.station_domain,
    model: parsedReport?.model || row.model || row.canonical_model,
    canonicalModel: row.canonical_model,
    canonicalGroup: row.canonical_group,
    protocol: row.protocol,
    tier,
    testMode,
    authoritativeLevel,
    finalVerdict: asVerdict(parsedReport?.finalVerdict || row.final_verdict),
    authScore: Number(parsedReport?.authScore ?? row.auth_score ?? 0),
    iqScore: Number(parsedReport?.iqScore ?? row.iq_score ?? 0),
    overallScore: Number(parsedReport?.overallScore ?? row.overall_score ?? 0),
    ttftP50Ms: parsedReport?.ttftP50Ms ?? null,
    tpsMedian: parsedReport?.tpsMedian ?? null,
    actualFxCny: parsedReport?.actualFxCny ?? row.actual_fx_cny ?? null,
    billingDeviationPct: parsedReport?.billingDeviationPct ?? row.billing_deviation_pct ?? null,
    promptSeed: parsedReport?.promptSeed || row.prompt_seed || "",
    testedAt: parsedReport?.testedAt || row.created_at,
    ttlExpiresAt: parsedReport?.ttlExpiresAt || row.expires_at,
    reuseCount: Number(row.reuse_count ?? 0),
    signatureValid,
    riskBoundaryNote: COMMONS_RISK_BOUNDARY_NOTE,
  };
}

function buildEntryFromReport(
  report: VerifyReportV2,
  poolKey: string,
  authoritativeLevel: "A" | "B",
  signatureValid: boolean,
  reuseCount = 0,
): VerifyCommonsEntry {
  return {
    poolKey,
    reportId: report.reportId,
    stationDomain: normalizeStationDomain(report.stationDomain),
    model: report.model,
    canonicalModel: normalizeCanonicalModel(report.canonicalModel || report.model),
    canonicalGroup: normalizeCanonicalGroup(report.canonicalGroup),
    protocol: String(report.protocol).trim().toLowerCase(),
    tier: report.tier,
    testMode: report.testMode,
    authoritativeLevel,
    finalVerdict: report.finalVerdict,
    authScore: report.authScore,
    iqScore: report.iqScore,
    overallScore: report.overallScore,
    ttftP50Ms: report.ttftP50Ms,
    tpsMedian: report.tpsMedian,
    actualFxCny: report.actualFxCny,
    billingDeviationPct: report.billingDeviationPct,
    promptSeed: report.promptSeed,
    testedAt: report.testedAt,
    ttlExpiresAt: report.ttlExpiresAt,
    reuseCount,
    signatureValid,
    riskBoundaryNote: COMMONS_RISK_BOUNDARY_NOTE,
  };
}

/**
 * Persists a signed VerifyReportV2 into D1 `verify_reports` without storing raw keys.
 * Gracefully returns `false` if D1 is unavailable or unmigrated.
 */
export async function saveVerifyReport(
  env: Env,
  report: VerifyReportV2,
  options?: { isPublicPool?: boolean },
): Promise<boolean> {
  const db = getUsableDb(env);
  if (!db) return false;

  const stationDomain = normalizeStationDomain(report.stationDomain);
  const canonicalModel = normalizeCanonicalModel(report.canonicalModel || report.model);
  const canonicalGroup = normalizeCanonicalGroup(report.canonicalGroup);
  const protocol = String(report.protocol || "openai").trim().toLowerCase();
  const timeBucket = report.timeBucket || computeHourBucketIso();
  const poolKey =
    report.poolKey ||
    (await buildPoolKey({
      stationDomain,
      model: canonicalModel,
      canonicalGroup,
      protocol,
      timeBucket,
    }));
  const authoritativeLevel = resolveAuthoritativeLevel(report);
  const isPublicPool =
    options?.isPublicPool !== undefined ? (options.isPublicPool ? 1 : 0) : report.isPublicPool ? 1 : 0;
  const createdAt = report.testedAt || new Date().toISOString();

  try {
    await db
      .prepare(
        `INSERT OR REPLACE INTO verify_reports (
          report_id, schema_version, station_domain, model, canonical_model, canonical_group,
          protocol, tier, test_mode, authoritative_level, time_bucket, prompt_seed,
          model_fingerprint, final_verdict, auth_score, iq_score, overall_score,
          actual_fx_cny, billing_deviation_pct, pool_key, is_public_pool, key_hash_prefix,
          ttl_expires_at, report_json, signature_alg, signature_prefix, signature_value, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        report.reportId,
        report.schemaVersion || "2.0",
        stationDomain,
        report.model,
        canonicalModel,
        canonicalGroup,
        protocol,
        report.tier,
        report.testMode || "byok",
        authoritativeLevel,
        timeBucket,
        report.promptSeed || "",
        report.modelFingerprint || "",
        report.finalVerdict,
        Number(report.authScore ?? 0),
        Number(report.iqScore ?? 0),
        Number(report.overallScore ?? 0),
        report.actualFxCny ?? null,
        report.billingDeviationPct ?? null,
        poolKey,
        isPublicPool,
        report.keyHashPrefix || "",
        report.ttlExpiresAt,
        JSON.stringify(report),
        report.signature?.alg || "none",
        report.signature?.sigPrefix || "",
        report.signature?.value || "",
        createdAt,
      )
      .run();
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads a VerifyReportV2 by ID from D1, degrading cleanly to `null` if D1 fails.
 */
export async function getVerifyReportById(env: Env, reportId: string): Promise<VerifyReportV2 | null> {
  const cleanId = String(reportId || "").trim();
  if (!cleanId || cleanId.length > 128) return null;

  const db = getUsableDb(env);
  if (!db) return null;

  try {
    const row = await db
      .prepare("SELECT report_json FROM verify_reports WHERE report_id = ? LIMIT 1")
      .bind(cleanId)
      .first<{ report_json?: string | null }>();
    if (!row?.report_json) return null;
    const parsed = safeJsonParse<VerifyReportV2 | null>(row.report_json, null);
    if (!parsed || typeof parsed !== "object" || typeof parsed.reportId !== "string" || !parsed.signature) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Looks up active non-expired commons pool entries matching station/model/group/protocol.
 */
export async function lookupFreshCommonsReport(
  env: Env,
  query: {
    stationDomain: string;
    model: string;
    canonicalGroup?: string | null;
    protocol?: string | null;
    nowIso?: string;
  },
): Promise<CommonsLookupResult> {
  const db = getUsableDb(env);
  if (!db) return { matchedCount: 0, entry: null };

  const stationDomain = normalizeStationDomain(query.stationDomain);
  const canonicalModel = normalizeCanonicalModel(query.model);
  const canonicalGroup = normalizeCanonicalGroup(query.canonicalGroup);
  const rawProto = String(query.protocol || "").trim().toLowerCase();
  const filterProto = rawProto && rawProto !== "auto" && rawProto !== "all" ? rawProto : null;
  const nowIso = query.nowIso || new Date().toISOString();

  if (!stationDomain || !canonicalModel || canonicalModel === "unknown") {
    return { matchedCount: 0, entry: null };
  }

  try {
    const binds: unknown[] = [stationDomain, canonicalModel, canonicalGroup];
    let protoClause = "";
    if (filterProto) {
      protoClause = " AND p.protocol = ?";
      binds.push(filterProto);
    }
    binds.push(nowIso);

    const res = await db
      .prepare(
        `SELECT
           p.pool_key, p.report_id, p.station_domain, p.canonical_model, p.canonical_group,
           p.protocol, p.tier, p.authoritative_level, p.final_verdict, p.reuse_count,
           p.expires_at, p.created_at,
           r.model, r.test_mode, r.auth_score, r.iq_score, r.overall_score,
           r.actual_fx_cny, r.billing_deviation_pct, r.prompt_seed, r.report_json
         FROM report_reuse_pool p
         LEFT JOIN verify_reports r ON r.report_id = p.report_id
         WHERE p.station_domain = ?
           AND p.canonical_model = ?
           AND p.canonical_group = ?${protoClause}
           AND p.invalidated = 0
           AND p.expires_at > ?
         ORDER BY p.authoritative_level ASC, p.created_at DESC
         LIMIT 20`,
      )
      .bind(...binds)
      .all<PoolJoinedRow>();

    const rows = res.results ?? [];
    if (rows.length === 0) return { matchedCount: 0, entry: null };
    const topEntry = await mapJoinedRowToCommonsEntry(rows[0]!, env);
    return { matchedCount: rows.length, entry: topEntry };
  } catch {
    return { matchedCount: 0, entry: null };
  }
}

/**
 * Lists fresh commons pool entries with optional station/model/group/protocol filters.
 */
export async function listCommonsReports(
  env: Env,
  filters: ListCommonsFilters = {},
): Promise<VerifyCommonsEntry[]> {
  const db = getUsableDb(env);
  if (!db) return [];

  const limitRaw = Number(filters.limit ?? 30);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 30;
  const nowIso = filters.nowIso || new Date().toISOString();

  const clauses: string[] = ["p.invalidated = 0"];
  const binds: unknown[] = [];

  if (!filters.includeExpired) {
    clauses.push("p.expires_at > ?");
    binds.push(nowIso);
  }

  const domain = normalizeStationDomain(filters.stationDomain);
  if (domain) {
    clauses.push("p.station_domain = ?");
    binds.push(domain);
  }

  const rawModel = String(filters.model || "").trim();
  if (rawModel) {
    clauses.push("p.canonical_model = ?");
    binds.push(normalizeCanonicalModel(rawModel));
  }

  const rawGroup = String(filters.canonicalGroup || "").trim();
  if (rawGroup) {
    clauses.push("p.canonical_group = ?");
    binds.push(normalizeCanonicalGroup(rawGroup));
  }

  const rawProto = String(filters.protocol || "").trim().toLowerCase();
  if (rawProto && rawProto !== "auto" && rawProto !== "all") {
    clauses.push("p.protocol = ?");
    binds.push(rawProto);
  }

  binds.push(limit);

  try {
    const res = await db
      .prepare(
        `SELECT
           p.pool_key, p.report_id, p.station_domain, p.canonical_model, p.canonical_group,
           p.protocol, p.tier, p.authoritative_level, p.final_verdict, p.reuse_count,
           p.expires_at, p.created_at,
           r.model, r.test_mode, r.auth_score, r.iq_score, r.overall_score,
           r.actual_fx_cny, r.billing_deviation_pct, r.prompt_seed, r.report_json
         FROM report_reuse_pool p
         LEFT JOIN verify_reports r ON r.report_id = p.report_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY p.authoritative_level ASC, p.created_at DESC
         LIMIT ?`,
      )
      .bind(...binds)
      .all<PoolJoinedRow>();

    const rows = res.results ?? [];
    return Promise.all(rows.map((row) => mapJoinedRowToCommonsEntry(row, env)));
  } catch {
    return [];
  }
}

async function checkPublishRateLimit(
  env: Env,
  ipHash: string | null | undefined,
  stationDomain: string,
): Promise<{ allowed: boolean; kvKey: string | null; nextCount: number }> {
  if (!env.AUTH_KV || !ipHash) {
    return { allowed: true, kvKey: null, nextCount: 0 };
  }
  const kvKey = `vpool:rl:${ipHash}:${stationDomain}`;
  try {
    const raw = await env.AUTH_KV.get(kvKey);
    const current = raw ? Math.max(0, Number.parseInt(raw, 10) || 0) : 0;
    if (current >= PUBLISH_RATE_LIMIT_PER_HOUR) {
      return { allowed: false, kvKey, nextCount: current };
    }
    return { allowed: true, kvKey, nextCount: current + 1 };
  } catch {
    return { allowed: true, kvKey: null, nextCount: 0 };
  }
}

async function recordPublishRateHit(env: Env, kvKey: string | null, nextCount: number): Promise<void> {
  if (!env.AUTH_KV || !kvKey || nextCount <= 0) return;
  try {
    await env.AUTH_KV.put(kvKey, String(nextCount), { expirationTtl: PUBLISH_RATE_TTL_SEC });
  } catch {
    // Non-fatal rate-limit counter failure
  }
}

/**
 * Validates signature, eligibility, anti-self-flooding, and optional KV rate limits before
 * publishing a VerifyReportV2 into `report_reuse_pool`.
 */
export async function publishReportToPool(
  env: Env,
  report: VerifyReportV2,
  options?: { ipHash?: string | null; nowMs?: number },
): Promise<PublishReportResult> {
  if (
    !report ||
    typeof report !== "object" ||
    !report.reportId ||
    !report.stationDomain ||
    !report.model ||
    !report.signature
  ) {
    return {
      ok: false,
      published: false,
      status: 400,
      code: "invalid_report",
      poolKey: "",
      entry: null,
      error: "报告格式不完整，缺少必要验真字段或签章结构",
    };
  }

  let sigCheck: { verified: boolean; reason: string };
  try {
    sigCheck = await verifyReportSignature(report, env);
  } catch {
    sigCheck = { verified: false, reason: "signature_error" };
  }

  if (!sigCheck.verified) {
    return {
      ok: false,
      published: false,
      status: 403,
      code: "invalid_signature",
      poolKey: report.poolKey || "",
      entry: null,
      error: `报告签章校验失败（${sigCheck.reason}），拒绝进入公共复用池`,
    };
  }

  if (report.finalVerdict === "FAIL") {
    return {
      ok: false,
      published: false,
      status: 400,
      code: "verdict_not_eligible",
      poolKey: report.poolKey || "",
      entry: null,
      error: "FAIL 结论报告不可进入公共复用池",
    };
  }

  const tierSpec = VERIFY_TIER_SPECS.find((item) => item.id === report.tier);
  if (report.tier === "l0" || !tierSpec || !tierSpec.availableNow) {
    return {
      ok: false,
      published: false,
      status: 400,
      code: "tier_not_eligible",
      poolKey: report.poolKey || "",
      entry: null,
      error: "L0 仅作目录连通核查，L1/L2/L3 签章验真报告才可进入公共复用池",
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (report.ttlExpiresAt && report.ttlExpiresAt <= nowIso) {
    return {
      ok: false,
      published: false,
      status: 400,
      code: "report_expired",
      poolKey: report.poolKey || "",
      entry: null,
      error: "报告已超过 24 小时有效期，请重新运行验真",
    };
  }

  const stationDomain = normalizeStationDomain(report.stationDomain);
  const canonicalModel = normalizeCanonicalModel(report.canonicalModel || report.model);
  const canonicalGroup = normalizeCanonicalGroup(report.canonicalGroup);
  const protocol = String(report.protocol || "openai").trim().toLowerCase();
  const timeBucket = report.timeBucket || computeHourBucketIso(new Date(nowMs));
  const poolKey = await buildPoolKey({
    stationDomain,
    model: canonicalModel,
    canonicalGroup,
    protocol,
    timeBucket,
  });
  const authoritativeLevel = resolveAuthoritativeLevel(report);
  const expiresAt = report.ttlExpiresAt || new Date(nowMs + 24 * 3600 * 1000).toISOString();
  const keyHashPrefix = String(report.keyHashPrefix || "").trim();

  const rateCheck = await checkPublishRateLimit(env, options?.ipHash, stationDomain);
  if (!rateCheck.allowed) {
    return {
      ok: false,
      published: false,
      status: 429,
      code: "rate_limited",
      poolKey,
      entry: null,
      error: "同一站点短时间内入池发布过于频繁，请稍后再试",
    };
  }

  const db = getUsableDb(env);
  if (!db) {
    return {
      ok: false,
      published: false,
      status: 503,
      code: "db_unavailable",
      poolKey,
      entry: null,
      error: "当前环境未配置 D1 存储，暂无法写入公共复用池",
    };
  }

  try {
    const dupReport = await db
      .prepare(
        `SELECT report_id
         FROM verify_reports
         WHERE pool_key = ?
           AND is_public_pool = 1
           AND (report_id = ? OR (key_hash_prefix != '' AND key_hash_prefix = ?))
         LIMIT 1`,
      )
      .bind(poolKey, report.reportId, keyHashPrefix)
      .first<{ report_id: string }>();

    if (dupReport) {
      return {
        ok: false,
        published: false,
        status: 409,
        code: "duplicate_self_flood",
        poolKey,
        entry: null,
        error: "同一 Key 在当前 24 小时周期内已发布过同模型同分组报告，已拦截重复刷池",
      };
    }

    const existingPool = await db
      .prepare(
        `SELECT
           p.pool_key, p.report_id, p.tier, p.authoritative_level, p.invalidated, p.expires_at, p.reuse_count,
           r.key_hash_prefix
         FROM report_reuse_pool p
         LEFT JOIN verify_reports r ON r.report_id = p.report_id
         WHERE p.pool_key = ?
         LIMIT 1`,
      )
      .bind(poolKey)
      .first<{
        pool_key: string;
        report_id: string;
        tier: string;
        authoritative_level: string;
        invalidated: number;
        expires_at: string;
        reuse_count: number | null;
        key_hash_prefix?: string | null;
      }>();

    if (
      existingPool &&
      existingPool.invalidated === 0 &&
      existingPool.expires_at > nowIso &&
      (existingPool.report_id === report.reportId ||
        (keyHashPrefix !== "" && existingPool.key_hash_prefix === keyHashPrefix))
    ) {
      return {
        ok: false,
        published: false,
        status: 409,
        code: "duplicate_self_flood",
        poolKey,
        entry: null,
        error: "同一 Key 在当前 24 小时周期内已发布过同模型同分组报告，已拦截重复刷池",
      };
    }

    const saved = await saveVerifyReport(env, report, { isPublicPool: true });
    if (!saved) {
      return {
        ok: false,
        published: false,
        status: 503,
        code: "db_unavailable",
        poolKey,
        entry: null,
        error: "D1 报告表尚未初始化，暂无法写入公共复用池",
      };
    }

    const shouldReplacePoolRow =
      !existingPool ||
      existingPool.invalidated === 1 ||
      existingPool.expires_at <= nowIso ||
      (existingPool.authoritative_level !== "A" && authoritativeLevel === "A") ||
      (existingPool.authoritative_level === authoritativeLevel &&
        (TIER_RANK[report.tier] ?? 0) > (TIER_RANK[existingPool.tier] ?? 0));

    if (shouldReplacePoolRow) {
      const maxCreditsCny = resolveTierMaxCreditsCny(report.tier);
      const createdAt = report.testedAt || nowIso;
      await db
        .prepare(
          `INSERT OR REPLACE INTO report_reuse_pool (
            pool_key, report_id, station_domain, canonical_model, canonical_group,
            protocol, tier, authoritative_level, final_verdict, reuse_count,
            credits_returned_cny, max_credits_cny, invalidated, invalidated_reason,
            expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, NULL, ?, ?)`,
        )
        .bind(
          poolKey,
          report.reportId,
          stationDomain,
          canonicalModel,
          canonicalGroup,
          protocol,
          report.tier,
          authoritativeLevel,
          report.finalVerdict,
          maxCreditsCny,
          expiresAt,
          createdAt,
        )
        .run();
    }

    await recordPublishRateHit(env, rateCheck.kvKey, rateCheck.nextCount);

    const entry = buildEntryFromReport(
      report,
      poolKey,
      authoritativeLevel,
      true,
      shouldReplacePoolRow ? 0 : Number(existingPool?.reuse_count ?? 0),
    );
    return {
      ok: true,
      published: true,
      status: 200,
      code: "published",
      poolKey,
      entry,
    };
  } catch {
    return {
      ok: false,
      published: false,
      status: 503,
      code: "db_unavailable",
      poolKey,
      entry: null,
      error: "D1 存储读写异常，暂无法写入公共复用池",
    };
  }
}

/**
 * Invalidates all active reuse-pool rows for a station domain (e.g. after drift or risk flag).
 */
export async function invalidateStationPoolEntries(
  env: Env,
  stationDomain: string,
  reason: string,
): Promise<number> {
  const domain = normalizeStationDomain(stationDomain);
  if (!domain) return 0;

  const db = getUsableDb(env);
  if (!db) return 0;

  try {
    const res = await db
      .prepare(
        `UPDATE report_reuse_pool
         SET invalidated = 1, invalidated_reason = ?
         WHERE station_domain = ? AND invalidated = 0`,
      )
      .bind(String(reason || "station_invalidated").slice(0, 200), domain)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch {
    return 0;
  }
}
