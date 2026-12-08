/**
 * Canonical PricingMath shared across Cloudflare Worker API & React Web UI.
 * Matches tools/pricing_math.py to 6 decimal places.
 */

export const OFFICIAL_PLAN_CNY = 133; // $20/mo Pro plan reference (~¥133/mo)

export function blendChat(pi: number | null | undefined, po: number | null | undefined): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi * 4;
  return (3 * pi + out) / 4;
}

export function blendCache(
  pi: number | null | undefined,
  po: number | null | undefined,
  pc: number | null | undefined,
  allowFallback = true,
): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi * 4;
  const c = pc != null && Number.isFinite(pc) && pc >= 0 ? pc : allowFallback ? pi * 0.1 : null;
  if (c == null) return null;
  return 0.7 * c + 0.2 * pi + 0.1 * out;
}

export function monthlyEstimateCny(
  pi: number | null | undefined,
  po: number | null | undefined,
  pc: number | null | undefined = null,
  roundsPerDay = 50,
  cacheHitPct = 50,
): number | null {
  if (pi == null || !Number.isFinite(pi) || pi < 0) return null;
  const out = po != null && Number.isFinite(po) && po >= 0 ? po : pi * 4;
  const c = pc != null && Number.isFinite(pc) && pc >= 0 ? pc : pi * 0.1;
  const scale = Math.max(0.05, roundsPerDay / 50);
  const inM = 3.6 * scale;
  const outM = 0.9 * scale;
  const hit = Math.max(0, Math.min(1, cacheHitPct / 100));
  return inM * ((1 - hit) * pi + hit * c) + outM * out;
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
