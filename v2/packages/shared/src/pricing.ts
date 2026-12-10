/**
 * Canonical PricingMath shared across Cloudflare Worker API & React Web UI.
 * Matches tools/pricing_math.py (same formulas, same truth rules).
 */

export const OFFICIAL_PLAN_CNY = 133; // Legacy $20/mo Pro plan reference (~¥133/mo). NOT a savings baseline any more.

export function blendChat(pi: number | null | undefined, po: number | null | undefined): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi;
  return (3 * pi + out) / 4;
}

/**
 * 7:2:1 cache-heavy blend. Truth rule (mirrors `blend_cache` in tools/pricing_math.py):
 * a missing cache price is never guessed - returns `null` unless `allowFallback` is set explicitly.
 */
export function blendCache(
  pi: number | null | undefined,
  po: number | null | undefined,
  pc: number | null | undefined,
  allowFallback = false,
): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi;
  const c = pc != null && Number.isFinite(pc) && pc >= 0 ? pc : allowFallback ? pi * 0.1 : null;
  if (c == null) return null;
  return 0.7 * c + 0.2 * pi + 0.1 * out;
}

/**
 * Monthly spend estimate (50 rounds/day x 30 days = 3.6M input + 0.9M output tokens, 50% cache hit).
 * Mirrors `monthly_estimate_cny` in tools/pricing_math.py 100%:
 * a missing cache price is NEVER guessed (no `input * 0.10`) - without a published cache price
 * the whole input volume is billed at the uncached input price.
 */
export function monthlyEstimateCny(
  pi: number | null | undefined,
  po: number | null | undefined,
  pc: number | null | undefined = null,
  roundsPerDay = 50,
  cacheHitPct = 50,
): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi;
  const hasCache = pc != null && Number.isFinite(pc) && pc >= 0;
  const c = hasCache ? (pc as number) : pi;
  const rounds = Math.max(1, Math.trunc(Number.isFinite(roundsPerDay) ? roundsPerDay : 50));
  const inM = (rounds * 30 * 2400) / 1_000_000;
  const outM = (rounds * 30 * 600) / 1_000_000;
  const hit = hasCache ? Math.max(0, Math.min(0.95, cacheHitPct / 100)) : 0;
  const cost = inM * ((1 - hit) * pi + hit * c) + outM * out;
  return Math.max(0.01, cost);
}

/**
 * Monthly estimate of the OFFICIAL API price for the same workload (savings baseline).
 * Same formula as `monthlyEstimateCny`; mirrors `calc_official_monthly_cny` in pricing_math.py.
 */
export function calcOfficialMonthlyCny(
  officialIn: number | null | undefined,
  officialOut: number | null | undefined,
  officialCache: number | null | undefined,
): number | null {
  return monthlyEstimateCny(officialIn, officialOut, officialCache ?? null);
}

/**
 * Rounded % saved vs the official API monthly estimate (positive = cheaper, negative = pricier).
 * Mirrors `calc_savings_vs_official_pct` in pricing_math.py: cheaper-than-official is capped at 99
 * unless the station price is exactly 0. Returns `null` when either side is unknown.
 */
export function calcSavingsVsOfficialPct(
  stationMonthly: number | null | undefined,
  officialMonthly: number | null | undefined,
): number | null {
  if (stationMonthly == null || officialMonthly == null) return null;
  if (!Number.isFinite(stationMonthly) || !Number.isFinite(officialMonthly) || officialMonthly <= 0) return null;
  if (stationMonthly === 0) return 100;
  const pct = Math.round((1 - stationMonthly / officialMonthly) * 100);
  if (stationMonthly > 0 && stationMonthly < officialMonthly) return Math.min(99, pct);
  return pct === 0 ? 0 : pct;
}

export function savingsPct(price: number | null | undefined, refPrice: number | null | undefined): number | null {
  if (price == null || refPrice == null || !Number.isFinite(price) || !Number.isFinite(refPrice) || refPrice <= 0) {
    return null;
  }
  if (price === 0) return 100;
  const pct = Math.round((1 - price / refPrice) * 100);
  if (price > 0 && price < refPrice) return Math.min(99, pct);
  return pct === 0 ? 0 : pct;
}
