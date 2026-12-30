import { type Env, timingSafeEqual } from "../env.js";
import { getShieldSecret } from "./shield.js";

const PARTNER_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const RESERVED_PARTNER_CODES = new Set([
  "nav",
  "home",
  "header",
  "footer",
  "menu",
  "site",
  "self",
  "default",
  "admin",
  "api",
  "null",
  "undefined",
  "none",
  "test_reserved",
]);

const textEnc = new TextEncoder();

export function normalizePartnerCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Support users pasting a full invite URL (e.g. https://agentied.work/api?invite=x20k)
  if (/^https?:\/\//i.test(candidate) || candidate.includes("?")) {
    try {
      const parsed = new URL(candidate.startsWith("http") ? candidate : `https://agentied.work/${candidate.replace(/^\/+/, "")}`);
      const q =
        parsed.searchParams.get("partner") ||
        parsed.searchParams.get("invite") ||
        parsed.searchParams.get("code") ||
        parsed.searchParams.get("aff") ||
        parsed.searchParams.get("ref") ||
        "";
      candidate = q.trim();
    } catch {
      return null;
    }
  }

  const clean = candidate.toLowerCase();
  if (!PARTNER_CODE_RE.test(clean) || RESERVED_PARTNER_CODES.has(clean)) {
    return null;
  }
  return clean;
}

/**
 * Strictly validates an expiration timestamp and normalizes it to SQLite UTC format
 * (`YYYY-MM-DD HH:MM:SS`) so lexicographical & `datetime()` comparisons are exact.
 */
export function parseUtcSqliteTimestamp(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "过期时间必须为 ISO-8601 或 YYYY-MM-DD HH:MM:SS 格式" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };

  let isoCandidate = trimmed;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    // End of that UTC day so a date-only expiry doesn't expire at 00:00:01
    isoCandidate = `${trimmed}T23:59:59Z`;
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    isoCandidate = `${trimmed.replace(" ", "T")}Z`;
  } else if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    return { ok: false, error: "过期时间格式无效，请使用 YYYY-MM-DD HH:MM:SS 或 ISO-8601 UTC 时间" };
  }

  const ms = Date.parse(isoCandidate);
  if (!Number.isFinite(ms)) {
    return { ok: false, error: "过期时间不是合法日期" };
  }
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const normalized = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return { ok: true, value: normalized };
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEnc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEnc.encode(payload)));
  let hex = "";
  for (let i = 0; i < sig.length; i++) {
    hex += sig[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Issues a short-lived (30-minute) HMAC token proving the partner code was verified
 * via the /api partner lookup endpoint for this visitor IP prefix.
 */
export async function signPartnerLandingToken(
  env: Env,
  params: { code: string; ipPrefix: string; ttlSec?: number; nowSec?: number },
): Promise<string> {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Math.min(3600, Math.trunc(params.ttlSec ?? 1800)));
  const exp = nowSec + ttl;
  const payload = `pl1|${params.code}|${params.ipPrefix}|${exp}`;
  const sig = await hmacHex(getShieldSecret(env), payload);
  return `pl1.${exp}.${sig.slice(0, 32)}`;
}

export async function verifyPartnerLandingToken(
  env: Env,
  token: unknown,
  expectedCode: string,
  ipPrefix: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (typeof token !== "string" || !token) return false;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "pl1") return false;
  const exp = Number(parts[1]);
  const sig = parts[2] || "";
  if (!Number.isSafeInteger(exp) || exp < nowSec || exp > nowSec + 7200) return false;
  if (!/^[a-f0-9]{32}$/.test(sig)) return false;
  const payload = `pl1|${expectedCode}|${ipPrefix}|${exp}`;
  const expectedSig = (await hmacHex(getShieldSecret(env), payload)).slice(0, 32);
  return timingSafeEqual(sig, expectedSig);
}

/**
 * Computes exact UTC SQLite boundary strings `[startUtc, endUtc)` for a Beijing (UTC+8) calendar month.
 */
export function resolveBeijingMonthBounds(monthRaw: string | null | undefined):
  | { ok: true; month: string; startUtc: string; endUtc: string }
  | { ok: false; error: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  let year: number;
  let monthNum: number;

  const trimmed = (monthRaw || "").trim();
  if (!trimmed) {
    const bjNow = new Date(Date.now() + 8 * 3600_000);
    year = bjNow.getUTCFullYear();
    monthNum = bjNow.getUTCMonth() + 1;
  } else {
    const m = /^(\d{4})-(\d{2})$/.exec(trimmed);
    if (!m) return { ok: false, error: "月份格式必须为 YYYY-MM（例如 2026-12）" };
    year = Number(m[1]);
    monthNum = Number(m[2]);
    if (year < 2024 || year > 2100 || monthNum < 1 || monthNum > 12) {
      return { ok: false, error: "月份超出有效范围（01–12）" };
    }
  }

  // Beijing 00:00:00 of month day 1 = UTC previous day 16:00:00
  const startMs = Date.UTC(year, monthNum - 1, 1, 0, 0, 0) - 8 * 3600_000;
  const endMs = Date.UTC(year, monthNum, 1, 0, 0, 0) - 8 * 3600_000;
  const fmt = (ms: number) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  };

  return {
    ok: true,
    month: `${year}-${pad(monthNum)}`,
    startUtc: fmt(startMs),
    endUtc: fmt(endMs),
  };
}
