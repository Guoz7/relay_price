import { Hono } from "hono";
import type { Env } from "../env.js";
import {
  getGlobalShieldedDomains,
  loadPriceShieldPolicy,
  matchesDomainList,
} from "../lib/price-shield.js";
import { resolveDomainParam } from "../lib/shield.js";
import { getSnapshotStationByDomain } from "../lib/snapshot.js";

export const badgeRoutes = new Hono<{ Bindings: Env }>();

const DEFAULT_BRAND_LABEL = "中转雷达";
const NEUTRAL_VALUE_LABEL = "状态待核";
const MAX_LABEL_CHARS = 18;
const DEFAULT_MAX_AGE = 300;
const DEFAULT_S_MAXAGE = 900;

const COLOR_LEFT_BG = "#1e293b";
const COLOR_NEUTRAL = "#64748b";
const COLOR_INDEXED = "#334155";
const COLOR_EMERALD = "#10b981";
const COLOR_AMBER = "#d97706";
const COLOR_ROSE = "#e11d48";
const COLOR_BLUE = "#2563eb";

const BADGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

interface BadgeStationRecord {
  name: string;
  status: string;
  isFlagged: boolean;
  uptime30d: number | null;
}

interface SponsoredMeasurementHit {
  expiresAt: string | null;
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeLabel(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return DEFAULT_BRAND_LABEL;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return DEFAULT_BRAND_LABEL;
  const chars = Array.from(cleaned);
  const capped = chars.slice(0, MAX_LABEL_CHARS).join("").trim();
  return capped || DEFAULT_BRAND_LABEL;
}

function estimateSegmentWidth(text: string, minWidth: number): number {
  let px = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const isWide =
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef) ||
      cp >= 0x1f000;
    px += isWide ? 11.4 : 6.8;
  }
  return Math.max(minWidth, Math.ceil(px + 20));
}

function renderBadgeSvg(label: string, value: string, valueColor: string): string {
  const leftW = estimateSegmentWidth(label, 68);
  const rightW = estimateSegmentWidth(value, 84);
  const totalW = leftW + rightW;
  const leftCenter = Math.round(leftW / 2);
  const rightCenter = Math.round(leftW + rightW / 2);
  const escapedLabel = escXml(label);
  const escapedValue = escXml(value);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="22" viewBox="0 0 ${totalW} 22" role="img" aria-label="${escapedLabel}: ${escapedValue}">
  <rect width="${totalW}" height="22" rx="4" fill="${COLOR_LEFT_BG}"/>
  <rect x="${leftW}" width="${rightW}" height="22" rx="4" fill="${valueColor}"/>
  <rect x="${leftW}" width="4" height="22" fill="${valueColor}"/>
  <text x="${leftCenter}" y="15" fill="#f8fafc" font-family="system-ui,-apple-system,sans-serif" font-size="11" text-anchor="middle">${escapedLabel}</text>
  <text x="${rightCenter}" y="15" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="11" font-weight="700" text-anchor="middle">${escapedValue}</text>
</svg>`;
}

function buildBadgeResponse(
  label: string,
  value: string,
  valueColor: string,
  cacheControl: string,
): Response {
  const svg = renderBadgeSvg(label, value, valueColor);
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Security-Policy": BADGE_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": cacheControl,
    },
  });
}

function neutralBadgeResponse(): Response {
  return buildBadgeResponse(DEFAULT_BRAND_LABEL, NEUTRAL_VALUE_LABEL, COLOR_NEUTRAL, "no-store");
}

function computePublicCacheControl(expiresAt?: string | null): string {
  let maxAge = DEFAULT_MAX_AGE;
  let sMaxAge = DEFAULT_S_MAXAGE;
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs)) {
      const remSec = Math.floor((expMs - Date.now()) / 1000);
      if (remSec <= 0) return "no-store";
      maxAge = Math.min(maxAge, remSec);
      sMaxAge = Math.min(sMaxAge, remSec);
    }
  }
  return `public, max-age=${maxAge}, s-maxage=${sMaxAge}`;
}

async function lookupStationForBadge(env: Env, domain: string): Promise<BadgeStationRecord | null> {
  try {
    const snap = await getSnapshotStationByDomain(env, domain);
    if (snap) {
      return {
        name: snap.name,
        status: snap.status,
        isFlagged: Boolean(snap.isFlagged),
        uptime30d: snap.uptime30d != null && Number.isFinite(snap.uptime30d) ? snap.uptime30d : null,
      };
    }
  } catch {
    // Snapshot assets may be unavailable; fall back to read-only D1 lookup.
  }

  if (!env.DB) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT name, status, is_flagged, uptime_30d FROM stations WHERE domain = ? LIMIT 1",
    )
      .bind(domain)
      .first<{
        name: string;
        status: string;
        is_flagged: number | boolean | null;
        uptime_30d: number | null;
      }>();
    if (!row) return null;
    return {
      name: row.name,
      status: row.status,
      isFlagged: row.is_flagged === 1 || row.is_flagged === true,
      uptime30d: row.uptime_30d != null && Number.isFinite(row.uptime_30d) ? row.uptime_30d : null,
    };
  } catch {
    return null;
  }
}

async function lookupActiveSponsoredMeasurement(
  env: Env,
  domain: string,
): Promise<SponsoredMeasurementHit | null> {
  if (!env.DB) return null;
  const nowIso = new Date().toISOString();
  try {
    const row = await env.DB.prepare(
      `SELECT pm.expires_at
       FROM probe_measurements pm
       LEFT JOIN probe_measurement_revocations rev
         ON rev.measurement_id = pm.measurement_id
       WHERE pm.domain = ?
         AND pm.source = 'merchant_sponsored'
         AND rev.revocation_id IS NULL
         AND pm.expires_at > ?
       ORDER BY pm.expires_at DESC
       LIMIT 1`,
    )
      .bind(domain, nowIso)
      .first<{ expires_at?: string | null }>();
    if (!row) return null;
    return { expiresAt: typeof row.expires_at === "string" ? row.expires_at : null };
  } catch {
    // Table or column may not exist before probe_measurements migration is applied.
    return null;
  }
}

badgeRoutes.get("/badge/:slug", async (c) => {
  // Preserve `rp_` Base64URL token case BEFORE stripping optional `.svg` extension.
  const rawParam = safeDecode(c.req.param("slug") || "")
    .replace(/\.svg$/i, "")
    .trim();

  if (!rawParam || rawParam.length > 320) {
    return neutralBadgeResponse();
  }

  const domain = await resolveDomainParam(rawParam, c.env);
  if (!domain) {
    return neutralBadgeResponse();
  }

  // Price Shield blacklist guard: never leak shielded domains or station names.
  const policy = await loadPriceShieldPolicy(c.env);
  if (policy.enabled) {
    if (matchesDomainList(domain, policy.blacklistDomains)) {
      return neutralBadgeResponse();
    }
    try {
      const globalShield = await getGlobalShieldedDomains(c.env, policy);
      if (globalShield.domains.has(domain)) {
        return neutralBadgeResponse();
      }
    } catch {
      // Direct blacklist check above already enforced.
    }
  }

  const station = await lookupStationForBadge(c.env, domain);
  if (!station) {
    return neutralBadgeResponse();
  }

  const normalizedStatus = (station.status || "").trim().toLowerCase();
  // Hidden / closed / unreachable / non-active stations always return neutral fallback.
  if (normalizedStatus !== "active") {
    return neutralBadgeResponse();
  }

  const safeLabel = sanitizeLabel(station.name);

  if (station.isFlagged) {
    return buildBadgeResponse(safeLabel, "中转雷达 · 风险观察", COLOR_AMBER, "no-store");
  }

  const kind = (c.req.query("kind") || "").trim().toLowerCase();
  if (kind === "sponsored") {
    const sponsored = await lookupActiveSponsoredMeasurement(c.env, domain);
    if (sponsored) {
      return buildBadgeResponse(
        safeLabel,
        "站长送测 · 见详页",
        COLOR_BLUE,
        computePublicCacheControl(sponsored.expiresAt),
      );
    }
  }

  if (station.uptime30d != null && Number.isFinite(station.uptime30d)) {
    const pct = Math.max(0, Math.min(100, Math.round(station.uptime30d)));
    const color =
      station.uptime30d >= 95
        ? COLOR_EMERALD
        : station.uptime30d >= 85
          ? COLOR_AMBER
          : COLOR_ROSE;
    return buildBadgeResponse(
      safeLabel,
      `已收录 · 30天可达 ${pct}%`,
      color,
      computePublicCacheControl(),
    );
  }

  return buildBadgeResponse(
    safeLabel,
    "中转雷达 · 已收录",
    COLOR_INDEXED,
    computePublicCacheControl(),
  );
});
