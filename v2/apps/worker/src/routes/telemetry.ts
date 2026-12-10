import { Hono } from "hono";
import { isPrivateHost, type Env } from "../env.js";
import {
  getUserSubscription,
  isDomainGloballyShielded,
  loadPriceShieldPolicy,
  normalizeDomainToken,
  priceShieldedJson,
  resolveShieldContext,
} from "../lib/price-shield.js";
import {
  authRequiredJson,
  getAuthenticatedUsername,
  getShieldSecret,
  maskDomain,
  resolveDomainParam,
} from "../lib/shield.js";
import { getSnapshotStationByDomain, type SnapStation } from "../lib/snapshot.js";

export const telemetryRoutes = new Hono<{ Bindings: Env }>();

export const TELEMETRY_SITE_KV_PREFIX = "tel:site:v1:";
export const TELEMETRY_USER_FAIL_HR_PREFIX = "tel:user_fail_hr:v1:";
const KV_USER_PREFIX = "u:";

const SITE_TTL_SEC = 86_400;
const SITE_WINDOW_MS = 24 * 60 * 60 * 1000;
const FAIL_HOUR_TTL_SEC = 3_600;
const MAX_SITE_SAMPLES = 60;
const USER_DEDUP_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ALERT_WINDOW_MS = 2 * 60 * 60 * 1000;
const ALERT_MIN_USERS = 3;
const ALERT_MIN_WEIGHT = 3;
const ALERT_HEALTHY_L0_OVERRIDE_WEIGHT = 6;
const ALERT_DELAY_MINUTES = 30;
const TTFT_MIN_VALID_MS = 200;
const TTFT_MAX_VALID_MS = 30_000;

export type TelemetryProbeMode = "byok" | "playground" | "companion_free";
const VALID_PROBE_MODES = new Set<TelemetryProbeMode>(["byok", "playground", "companion_free"]);

export const ANTI_POISONING_POLICY_TEXT = "7天+实名权重 · L0交叉复核 · 30分钟防误杀延迟";

const FORBIDDEN_SECRET_KEYS = new Set([
  "apikey",
  "token",
  "authorization",
  "auth",
  "accesstoken",
  "authtoken",
  "refreshtoken",
  "secret",
  "password",
  "passwd",
  "xapikey",
  "bearer",
  "cookie",
  "credential",
  "credentials",
  "privatekey",
]);

const LEAKED_KEY_VALUE_RE = /\bsk-[A-Za-z0-9_-]{16,}\b|^Bearer\s+\S+/i;

export interface StoredTelemetrySample {
  tsMs: number;
  userHash: string;
  clusterHash?: string;
  model: string;
  ok: boolean;
  httpStatus: number | null;
  ttftMs: number | null;
  toolOk: boolean | null;
  cacheHit: boolean | null;
  probeMode?: TelemetryProbeMode;
  hasResponseId?: boolean | null;
  weight: number;
  suspicious: boolean;
}

export type L0HealthStatus = "healthy" | "degraded" | "flagged" | "down" | "unknown";

function normalizeKeyForSecretCheck(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function findForbiddenSecretField(value: unknown, depth = 0): string | null {
  if (depth > 6 || value == null) return null;
  if (typeof value === "string") {
    if (LEAKED_KEY_VALUE_RE.test(value)) return "secret_value_pattern";
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenSecretField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const norm = normalizeKeyForSecretCheck(k);
      if (FORBIDDEN_SECRET_KEYS.has(norm)) {
        return k;
      }
      const nested = findForbiddenSecretField(v, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

async function sha256Hex16(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

async function hashTelemetryUser(username: string, env: Env): Promise<string> {
  const secret = getShieldSecret(env);
  return sha256Hex16(`${secret}|tel_user|${username.toLowerCase()}`);
}

async function hashTelemetryCluster(ip: string, ua: string, env: Env): Promise<string> {
  const secret = getShieldSecret(env);
  return sha256Hex16(`${secret}|tel_cluster|${ip}|${ua.slice(0, 160)}`);
}

/** Extracts IP + UA only when an explicit client IP header is present; never stores raw values. */
function extractTelemetryClusterSource(req: { header: (name: string) => string | undefined }): {
  ip: string;
  ua: string;
} | null {
  const cfIp = req.header("cf-connecting-ip")?.trim() || "";
  const xffFirst = req.header("x-forwarded-for")?.split(",")[0]?.trim() || "";
  const ip = (cfIp || xffFirst).toLowerCase();
  if (!ip) return null;
  const ua = (req.header("user-agent") || "").slice(0, 160);
  return { ip, ua };
}

/** Collapses multiple 24h samples sharing a non-empty clusterHash into one representative vote. */
function collapseTrustedClusters(samples: StoredTelemetrySample[]): {
  effectiveSamples: StoredTelemetrySample[];
  clusterCollapsedCount: number;
} {
  const byCluster = new Map<string, StoredTelemetrySample>();
  const unclustered: StoredTelemetrySample[] = [];
  let clusterCollapsedCount = 0;

  for (const s of samples) {
    const ch = typeof s.clusterHash === "string" ? s.clusterHash.trim() : "";
    if (!ch) {
      unclustered.push(s);
      continue;
    }
    const prev = byCluster.get(ch);
    if (!prev) {
      byCluster.set(ch, s);
    } else {
      clusterCollapsedCount += 1;
      if (s.weight > prev.weight || (s.weight === prev.weight && s.tsMs >= prev.tsMs)) {
        byCluster.set(ch, s);
      }
    }
  }

  return {
    effectiveSamples: [...unclustered, ...byCluster.values()],
    clusterCollapsedCount,
  };
}

export function resolveL0Status(station: SnapStation | null): L0HealthStatus {
  if (!station) return "unknown";
  if (station.isFlagged) return "flagged";
  if (station.status === "active" && (station.uptime30d ?? 0) >= 95) {
    return "healthy";
  }
  if (
    station.status === "down" ||
    station.status === "dead" ||
    station.status === "offline" ||
    (station.uptime30d != null && station.uptime30d < 80)
  ) {
    return "down";
  }
  return "degraded";
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function weightedRatePct(items: Array<{ pass: boolean; weight: number }>): number | null {
  if (items.length === 0) return null;
  let totalWeight = 0;
  let passWeight = 0;
  for (const item of items) {
    totalWeight += item.weight;
    if (item.pass) passWeight += item.weight;
  }
  if (totalWeight <= 0) return null;
  return round1((passWeight / totalWeight) * 100);
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]!);
  }
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2));
}

function trimSiteSamplesPreservingTrusted(samples: StoredTelemetrySample[]): StoredTelemetrySample[] {
  const sorted = [...samples].sort((a, b) => a.tsMs - b.tsMs);
  if (sorted.length <= MAX_SITE_SAMPLES) return sorted;
  const trusted = sorted.filter((s) => s.weight > 0 && !s.suspicious);
  const untrusted = sorted.filter((s) => !(s.weight > 0 && !s.suspicious));
  const keptTrusted = trusted.slice(-MAX_SITE_SAMPLES);
  const rem = Math.max(0, MAX_SITE_SAMPLES - keptTrusted.length);
  const keptUntrusted = rem > 0 ? untrusted.slice(-rem) : [];
  return [...keptTrusted, ...keptUntrusted].sort((a, b) => a.tsMs - b.tsMs);
}

/**
 * POST /api/v1/telemetry/report
 * Accepts strictly sanitized community probe telemetry from authenticated users,
 * enforcing zero-key rejection, >=7d account-age weighting, Pro x2 weighting,
 * cross-site failure smearing detection, and 15-minute per-user deduplication.
 */
telemetryRoutes.post("/telemetry/report", async (c) => {
  c.header("Cache-Control", "no-store");

  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return authRequiredJson(c, "上报实测遥测数据需先登录账号");
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体格式无效" }, 400);
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return c.json({ ok: false, error: "invalid_payload", message: "请求体必须为 JSON 对象" }, 400);
  }

  // Physical defense: reject any payload containing API keys, tokens, or auth headers
  const secretHit = findForbiddenSecretField(rawBody);
  if (secretHit) {
    return c.json(
      {
        ok: false,
        error: "sensitive_field_rejected",
        field: secretHit,
        message: "遥测接口严禁携带 apiKey、token 或 authorization 等敏感认证字段",
      },
      400,
    );
  }

  const body = rawBody as Record<string, unknown>;
  const rawDomain = typeof body.domain === "string" ? body.domain.trim() : "";
  const resolvedDom = rawDomain.startsWith("rp_")
    ? await resolveDomainParam(rawDomain, c.env)
    : normalizeDomainToken(rawDomain);
  if (!resolvedDom || isPrivateHost(resolvedDom)) {
    return c.json({ ok: false, error: "invalid_domain", message: "站点域名格式无效" }, 400);
  }

  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!model || model.length > 120 || /[\u0000-\u001f]/.test(model)) {
    return c.json({ ok: false, error: "invalid_model", message: "模型名称无效" }, 400);
  }

  if (typeof body.ok !== "boolean") {
    return c.json({ ok: false, error: "invalid_ok", message: "ok 字段必须为布尔值" }, 400);
  }
  const ok = body.ok;

  let httpStatus: number | null = null;
  if (body.httpStatus !== undefined && body.httpStatus !== null) {
    const n = Number(body.httpStatus);
    if (!Number.isInteger(n) || n < 0 || n > 599) {
      return c.json({ ok: false, error: "invalid_http_status", message: "httpStatus 字段无效" }, 400);
    }
    httpStatus = n;
  }

  let ttftMs: number | null = null;
  if (body.ttftMs !== undefined && body.ttftMs !== null) {
    const n = Number(body.ttftMs);
    if (!Number.isFinite(n) || n < 0 || n > 180_000) {
      return c.json({ ok: false, error: "invalid_ttft_ms", message: "ttftMs 字段无效" }, 400);
    }
    ttftMs = Math.round(n);
  }

  let toolOk: boolean | null = null;
  if (body.toolOk !== undefined && body.toolOk !== null) {
    if (typeof body.toolOk !== "boolean") {
      return c.json({ ok: false, error: "invalid_tool_ok", message: "toolOk 必须为布尔值" }, 400);
    }
    toolOk = body.toolOk;
  }

  let cacheHit: boolean | null = null;
  if (body.cacheHit !== undefined && body.cacheHit !== null) {
    if (typeof body.cacheHit !== "boolean") {
      return c.json({ ok: false, error: "invalid_cache_hit", message: "cacheHit 必须为布尔值" }, 400);
    }
    cacheHit = body.cacheHit;
  }

  let probeMode: TelemetryProbeMode = "byok";
  if (body.probeMode !== undefined && body.probeMode !== null) {
    if (typeof body.probeMode !== "string" || !VALID_PROBE_MODES.has(body.probeMode as TelemetryProbeMode)) {
      return c.json({ ok: false, error: "invalid_probe_mode", message: "probeMode 字段无效" }, 400);
    }
    probeMode = body.probeMode as TelemetryProbeMode;
  }

  let hasResponseId: boolean | null = null;
  if (body.hasResponseId !== undefined && body.hasResponseId !== null) {
    if (typeof body.hasResponseId !== "boolean") {
      return c.json({ ok: false, error: "invalid_has_response_id", message: "hasResponseId 必须为布尔值" }, 400);
    }
    hasResponseId = body.hasResponseId;
  }

  if (!c.env.AUTH_KV) {
    return c.json({ ok: false, error: "storage_unavailable", message: "遥测存储服务暂不可用" }, 503);
  }

  const nowMs = Date.now();
  const cleanUser = username.toLowerCase();

  // 1. Account age check (< 7 days or missing created_at -> weight = 0)
  let weight = 0;
  const userRec = await c.env.AUTH_KV.get<{ created_at?: string }>(`${KV_USER_PREFIX}${cleanUser}`, "json").catch(
    () => null,
  );
  const createdMs = userRec?.created_at ? Date.parse(userRec.created_at) : Number.NaN;
  const isAgedAccount = Number.isFinite(createdMs) && nowMs - createdMs >= ACCOUNT_MIN_AGE_MS;

  if (isAgedAccount) {
    // 2. Trusted user weighting: normal = 1, active Pro or subscriber whitelist = 2
    const sub = await getUserSubscription(c.env, cleanUser);
    weight = sub ? 2 : 1;
  }

  // 3. Directional cross-site smearing detection (>= 3 distinct failed domains within 1 hour)
  let flaggedSuspicious = false;
  if (!ok) {
    const hourBucket = new Date(nowMs).toISOString().slice(0, 13);
    const failHrKey = `${TELEMETRY_USER_FAIL_HR_PREFIX}${cleanUser}:${hourBucket}`;
    const prevDomains = await c.env.AUTH_KV.get<string[]>(failHrKey, "json").catch(() => null);
    const domainSet = new Set<string>(Array.isArray(prevDomains) ? prevDomains.filter((d) => typeof d === "string") : []);
    domainSet.add(resolvedDom);
    const nextDomains = Array.from(domainSet).slice(0, 50);
    await c.env.AUTH_KV.put(failHrKey, JSON.stringify(nextDomains), { expirationTtl: FAIL_HOUR_TTL_SEC });
    if (nextDomains.length >= 3) {
      flaggedSuspicious = true;
      weight = 0;
    }
  }

  // 4. Persist sanitized 24h site sample with 15-minute per-user dedup & 60-sample trusted-priority cap
  const clusterSource = extractTelemetryClusterSource(c.req);
  const [userHash, clusterHash] = await Promise.all([
    hashTelemetryUser(cleanUser, c.env),
    clusterSource ? hashTelemetryCluster(clusterSource.ip, clusterSource.ua, c.env) : Promise.resolve(undefined),
  ]);
  const siteKey = `${TELEMETRY_SITE_KV_PREFIX}${resolvedDom}`;
  const rawExisting = await c.env.AUTH_KV.get<StoredTelemetrySample[]>(siteKey, "json").catch(() => null);
  const cutoff24h = nowMs - SITE_WINDOW_MS;
  const cutoffDedup = nowMs - USER_DEDUP_WINDOW_MS;

  const existingValid = Array.isArray(rawExisting)
    ? rawExisting.filter(
        (s) =>
          s &&
          typeof s.tsMs === "number" &&
          s.tsMs >= cutoff24h &&
          !(s.userHash === userHash && s.tsMs >= cutoffDedup && s.tsMs <= nowMs),
      )
    : [];

  const nextSample: StoredTelemetrySample = {
    tsMs: nowMs,
    userHash,
    ...(clusterHash ? { clusterHash } : {}),
    model,
    ok,
    httpStatus,
    ttftMs,
    toolOk,
    cacheHit,
    probeMode,
    hasResponseId,
    weight,
    suspicious: flaggedSuspicious,
  };

  const trimmed = trimSiteSamplesPreservingTrusted([...existingValid, nextSample]);
  await c.env.AUTH_KV.put(siteKey, JSON.stringify(trimmed), { expirationTtl: SITE_TTL_SEC });

  return c.json({
    ok: true as const,
    accepted: true,
    weight,
    flaggedSuspicious,
  });
});

/**
 * GET /api/v1/sites/:domain/telemetry
 * Returns 24h aggregated trusted community telemetry and 3-fold anti-false-positive
 * community outage alert (weighted trust + L0 snapshot cross-check + 30-min public delay).
 */
telemetryRoutes.get("/sites/:domain/telemetry", async (c) => {
  const dom = await resolveDomainParam(c.req.param("domain"), c.env);
  if (!dom) {
    return c.json({ ok: false, error: "invalid_domain" }, 400);
  }

  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, dom);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  c.header("Cache-Control", "private, max-age=30");

  const nowMs = Date.now();
  const siteKey = `${TELEMETRY_SITE_KV_PREFIX}${dom}`;

  const [rawSamples, station] = await Promise.all([
    c.env.AUTH_KV
      ? c.env.AUTH_KV.get<StoredTelemetrySample[]>(siteKey, "json").catch(() => null)
      : Promise.resolve(null),
    getSnapshotStationByDomain(c.env, dom),
  ]);

  const l0Status = resolveL0Status(station);
  const cutoff24h = nowMs - SITE_WINDOW_MS;
  const trusted24h = Array.isArray(rawSamples)
    ? rawSamples.filter(
        (s) =>
          s &&
          typeof s.tsMs === "number" &&
          s.tsMs >= cutoff24h &&
          typeof s.weight === "number" &&
          s.weight > 0 &&
          !s.suspicious,
      )
    : [];

  const { effectiveSamples, clusterCollapsedCount } = collapseTrustedClusters(trusted24h);
  const sampleCount = effectiveSamples.length;
  const trustedUserSet = new Set<string>();
  const ttftValues: number[] = [];
  const toolItems: Array<{ pass: boolean; weight: number }> = [];
  const cacheItems: Array<{ pass: boolean; weight: number }> = [];
  let quarantinedTtftCount = 0;
  let latestTsMs = 0;

  for (const s of trusted24h) {
    if (s.tsMs > latestTsMs) latestTsMs = s.tsMs;
  }

  for (const s of effectiveSamples) {
    trustedUserSet.add(s.userHash);
    if (typeof s.ttftMs === "number" && Number.isFinite(s.ttftMs) && s.ttftMs > 0) {
      if (s.ttftMs < TTFT_MIN_VALID_MS || s.ttftMs > TTFT_MAX_VALID_MS) {
        quarantinedTtftCount += 1;
      } else {
        ttftValues.push(s.ttftMs);
      }
    }
    if (typeof s.toolOk === "boolean") {
      toolItems.push({ pass: s.toolOk, weight: s.weight });
    }
    if (typeof s.cacheHit === "boolean") {
      cacheItems.push({ pass: s.cacheHit, weight: s.weight });
    }
  }

  const passRatePct = weightedRatePct(effectiveSamples.map((s) => ({ pass: s.ok, weight: s.weight })));
  const medianTtftMs = computeMedian(ttftValues);
  const toolPassRatePct = weightedRatePct(toolItems);
  const cacheHitRatePct = weightedRatePct(cacheItems);

  // 2-hour community outage alert with 3-fold anti-false-positive verification
  const cutoff2h = nowMs - ALERT_WINDOW_MS;
  const failWeightByUser = new Map<string, number>();
  let oldestFailTsMs: number | null = null;

  for (const s of effectiveSamples) {
    if (!s.ok && s.tsMs >= cutoff2h) {
      const prevW = failWeightByUser.get(s.userHash) ?? 0;
      if (s.weight > prevW) {
        failWeightByUser.set(s.userHash, s.weight);
      }
      if (oldestFailTsMs === null || s.tsMs < oldestFailTsMs) {
        oldestFailTsMs = s.tsMs;
      }
    }
  }

  const distinctTrustedFailUsers = failWeightByUser.size;
  let weightedFailScore = 0;
  for (const w of failWeightByUser.values()) {
    weightedFailScore += w;
  }

  const oldestFailAgeMin =
    oldestFailTsMs !== null ? Math.max(0, round1((nowMs - oldestFailTsMs) / 60_000)) : null;

  let active = false;
  let pendingReview = false;
  let reason: string | null = null;

  if (distinctTrustedFailUsers >= ALERT_MIN_USERS && weightedFailScore >= ALERT_MIN_WEIGHT) {
    const underDelay = oldestFailAgeMin === null || oldestFailAgeMin < ALERT_DELAY_MINUTES;
    const blockedByHealthyL0 =
      l0Status === "healthy" && weightedFailScore < ALERT_HEALTHY_L0_OVERRIDE_WEIGHT;

    if (underDelay || blockedByHealthyL0) {
      active = false;
      pendingReview = true;
      reason = underDelay
        ? `近 2 小时 ${distinctTrustedFailUsers} 位可信开发者报错，处于 30 分钟防误杀观察期，L0 探针复检中`
        : `近 2 小时 ${distinctTrustedFailUsers} 位可信开发者报错，当前 L0 探活正常，等待复检确认`;
    } else {
      active = true;
      pendingReview = false;
      reason =
        l0Status === "healthy"
          ? `近 2 小时 ${distinctTrustedFailUsers} 位可信开发者持续报错（高权重 ${weightedFailScore}，已通过 30 分钟复核期）`
          : `近 2 小时 ${distinctTrustedFailUsers} 位可信开发者持续报错，并与 L0 异常状态交叉印证`;
    }
  }

  return c.json({
    ok: true as const,
    domain: maskDomain(dom),
    windowHours: 24,
    sampleCount,
    trustedUsers: trustedUserSet.size,
    passRatePct,
    medianTtftMs,
    toolPassRatePct,
    cacheHitRatePct,
    quarantinedTtftCount,
    clusterCollapsedCount,
    l0Status,
    communityAlert: {
      active,
      pendingReview,
      reason,
      weightedFailScore,
      distinctTrustedFailUsers,
      oldestFailAgeMin,
    },
    antiPoisoningPolicy: ANTI_POISONING_POLICY_TEXT,
    updatedAt: latestTsMs > 0 ? new Date(latestTsMs).toISOString() : new Date(nowMs).toISOString(),
  });
});
