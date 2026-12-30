/**
 * Self-Operated API (/api) Partner Attribution & Invite Code Helper
 *
 * Hard Neutrality Guardrails (2026-12-28 Adversarial Review Constitution):
 * 1. NEVER reads, stores, or propagates referral codes on `/`, `/stations`, `/model/*`, `/site/*`, or `/business`.
 * 2. Supports multiple invite URL params ONLY on `/api`: `?partner=`, `?invite=`, `?code=`, `?aff=`, `?ref=`
 *    (explicitly blocking reserved navigation params such as `?ref=nav`).
 * 3. Supports manual invite code entry (and pasting a full invite URL) inside the /api registration modal.
 * 4. Stored ONLY in sessionStorage with a strict 30-minute TTL, cleared on navigation away from /api,
 *    on login/register, or on lookup error — eliminating cross-page resurrection and stale-partner leaks.
 */

const SESSION_KEY = "rp_self_api_partner_v1";
const PARTNER_TTL_MS = 30 * 60_000;
const PARTNER_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const RESERVED_CODES = new Set([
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
]);

export const PARTNER_INVITE_QUERY_KEYS = ["partner", "invite", "code", "aff", "ref"] as const;
export const PARTNER_UPDATED_EVENT = "rp:partner-updated";

export interface PendingPartnerAttribution {
  code: string;
  displayName: string;
  attributionWindowDays: number;
  landingToken: string;
  entryMode: "link" | "manual_code";
  sourcePath: string;
  capturedAt: string;
  expiresAtMs: number;
  /** True only when user clicked the banner CTA or manually verified an invite code */
  userInitiated?: boolean;
}

export function isSelfApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname === "/api/";
}

export function normalizePartnerCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Support pasting a full invite link (e.g. https://agentied.work/api?invite=x20k)
  if (/^https?:\/\//i.test(candidate) || candidate.includes("?")) {
    try {
      const parsed = new URL(
        candidate.startsWith("http") ? candidate : `https://agentied.work/${candidate.replace(/^\/+/, "")}`,
      );
      let extracted = "";
      for (const k of PARTNER_INVITE_QUERY_KEYS) {
        const val = parsed.searchParams.get(k);
        if (val && val.trim()) {
          extracted = val.trim();
          break;
        }
      }
      candidate = extracted;
    } catch {
      return null;
    }
  }

  const clean = candidate.toLowerCase();
  if (!PARTNER_CODE_RE.test(clean) || RESERVED_CODES.has(clean)) return null;
  return clean;
}

export function extractPartnerCodeFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  for (const k of PARTNER_INVITE_QUERY_KEYS) {
    const code = normalizePartnerCode(params.get(k));
    if (code) return code;
  }
  return null;
}

export function stripPartnerParamsFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  for (const k of PARTNER_INVITE_QUERY_KEYS) {
    params.delete(k);
  }
  return params.toString();
}

function notifyPartnerUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PARTNER_UPDATED_EVENT));
  }
}

export function readPendingPartnerAttribution(): PendingPartnerAttribution | null {
  if (typeof window === "undefined") return null;
  if (!isSelfApiPath(window.location.pathname)) {
    // Hard isolation: clear if somehow carried outside /api
    clearPendingPartnerAttribution();
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPartnerAttribution>;
    const code = normalizePartnerCode(parsed?.code);
    const expiresAtMs = Number(parsed?.expiresAtMs || 0);
    if (!code || !parsed?.displayName || !parsed?.landingToken || !Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return {
      code,
      displayName: String(parsed.displayName).slice(0, 64),
      attributionWindowDays: Math.max(1, Math.min(365, Number(parsed.attributionWindowDays) || 180)),
      landingToken: String(parsed.landingToken),
      entryMode: parsed.entryMode === "manual_code" ? "manual_code" : "link",
      sourcePath: "/api",
      capturedAt: String(parsed.capturedAt || new Date().toISOString()),
      expiresAtMs,
      userInitiated: Boolean(parsed.userInitiated),
    };
  } catch {
    return null;
  }
}

export function savePendingPartnerAttribution(
  item: Omit<PendingPartnerAttribution, "expiresAtMs" | "sourcePath"> & { expiresAtMs?: number },
): void {
  if (typeof window === "undefined") return;
  if (!isSelfApiPath(window.location.pathname)) return;
  const code = normalizePartnerCode(item.code);
  if (!code || !item.landingToken) return;
  try {
    window.sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        code,
        displayName: item.displayName.slice(0, 64),
        attributionWindowDays: Math.max(1, Math.min(365, Number(item.attributionWindowDays) || 180)),
        landingToken: item.landingToken,
        entryMode: item.entryMode === "manual_code" ? "manual_code" : "link",
        sourcePath: "/api",
        capturedAt: item.capturedAt || new Date().toISOString(),
        expiresAtMs: item.expiresAtMs ?? Date.now() + PARTNER_TTL_MS,
        userInitiated: Boolean(item.userInitiated),
      }),
    );
    notifyPartnerUpdated();
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

export function markPendingPartnerUserInitiated(): void {
  const cur = readPendingPartnerAttribution();
  if (!cur) return;
  savePendingPartnerAttribution({ ...cur, userInitiated: true });
}

export function clearPendingPartnerAttribution(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.sessionStorage.getItem(SESSION_KEY) !== null) {
      window.sessionStorage.removeItem(SESSION_KEY);
      notifyPartnerUpdated();
    }
  } catch {
    // Ignore storage errors.
  }
}
