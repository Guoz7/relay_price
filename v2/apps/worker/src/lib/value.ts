import type { PriceZone } from "@relay/shared";

/**
 * Domain-agnostic input for the RelayPrice anti-"cheapest-only" value score.
 *
 * GOVERNANCE REDLINE #1:
 * NEVER import `isSelfOperatedDomain` or branch on domain, partner, or affiliate identity here.
 * Identical technical & pricing metrics MUST ALWAYS yield the exact same `valueScore`.
 *
 * TRUTH RULES (table-truth P0):
 * - `verifTtftMs` / `medianMs` are kept for backward-compatible call sites but are NEVER used as TTFT.
 *   `medianMs` is the scrape duration of `/api/pricing`, and `verifTtftMs` may come from a
 *   station-level (model=unknown) ping. Only a model-level probe (`hasModelProbedTtft`) scores latency.
 * - Unknown price / unverified exchange rate (`isRateUnverified`) never earns price points.
 * - A station-level liveness ping alone never earns L2+ trust (`hasModelVerified`).
 */
export interface ValueScoreInput {
  uptime30d: number | null | undefined;
  /** @deprecated Not used for latency scoring (may be a station-level ping). Use `modelTtftMs`. */
  verifTtftMs?: number | null;
  /** @deprecated Scrape duration of the price API, NEVER a TTFT. Ignored by the score. */
  medianMs?: number | null;
  /** True only when a model-level probe of THIS model produced a TTFT. */
  hasModelProbedTtft?: boolean;
  modelTtftMs?: number | null;
  /** True only when a (site x this model) verification passed (not a model=unknown ping). */
  hasModelVerified?: boolean;
  /** Valid heartbeat samples inside `hbStrip` (see `countHeartbeatSamples`). */
  uptimeSamples?: number | null;
  /** True when the rate grade is L-D (unknown / ambiguous / conflicting top-up rate). */
  isRateUnverified?: boolean;
  monthlyCny?: number | null;
  medianMonthlyCny?: number | null;
  callCny?: number | null;
  kind?: string | null;
  isFree?: boolean;
  verifLevel?: string | null;
  domainAgeDays?: number | null;
  score?: number | null;
  isFlagged?: boolean;
  hasCaveatGroups?: boolean;
  priceZone?: PriceZone | null;
}

/** Neutral latency score when there is no model-level TTFT (neither reward nor punish). */
export const NEUTRAL_LATENCY_SCORE = 0.45;
/** Trust ceiling for a station that has no model-level verification (equals the L1 trust level). */
export const STATION_ONLY_TRUST_CAP = 0.35;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function mapVerifLevelTrust(verifLevel: string | null | undefined): number {
  const vl = (verifLevel || "").trim();
  if (vl === "L4+") return 1.0;
  if (vl === "L2+") return 0.85;
  if (vl === "L1") return 0.35;
  if (vl === "L0") return 0.15;
  if (vl === "L2!") return 0.0;
  return 0.15;
}

/**
 * Counts valid heartbeat samples in a heartbeat strip (placeholders `.`, `·`, `-`, `_` and spaces
 * are "no record"). Used for both the value score and the `uptimeSamples` row field.
 */
export function countHeartbeatSamples(hbStrip: string | null | undefined): number {
  if (!hbStrip) return 0;
  let n = 0;
  for (const ch of hbStrip) {
    if (ch === "." || ch === "·" || ch === "-" || ch === "_" || ch === " ") continue;
    n++;
  }
  return n;
}

/**
 * Computes the 5-factor anti-"cheapest-only" composite value score in [0, 1] (4 decimals).
 *
 * Weights:
 * - Stability (35%): scrape reachability is only a pass gate / mild weight (45%);
 *   real continuous heartbeat samples (35%) and site age (20%) separate the stations
 *   (65% of stations have a flat 100% scrape success rate, which carries no information).
 * - Latency (20%): ONLY a model-level TTFT scores (clamp(1 - (ttft - 300) / 2700)); otherwise neutral 0.45.
 * - Price (20%): 0 when price is unknown or the rate is unverified; hard-capped at 0.50 below 0.15x median.
 * - Trust (15%): verifLevel (60%, capped at L1 level without model-level verification) + domain age (40%)
 * - Feature (10%): score / 100
 *
 * Risk multiplier cascade:
 * - isFlagged -> *0.50
 * - else if hasCaveatGroups -> *0.80
 * - if priceZone === "extreme-low-risk" && !isFlagged -> *0.90
 */
export function computeValueScore(input: ValueScoreInput): number {
  const rawAge = input.domainAgeDays != null && Number.isFinite(input.domainAgeDays) ? input.domainAgeDays : 0;
  const ageFactor = Math.min(1, Math.max(0, rawAge / 1095));

  // 1. S_stability (35%): reach gate + heartbeat sample depth + age
  let reach: number;
  if (input.uptime30d != null && Number.isFinite(input.uptime30d)) {
    reach = input.uptime30d >= 95 ? 1 : clamp(input.uptime30d / 95, 0, 1) * 0.8;
  } else {
    reach = 0.3;
  }
  const samples =
    input.uptimeSamples != null && Number.isFinite(input.uptimeSamples) ? Math.max(0, input.uptimeSamples) : 0;
  const sampleFactor = clamp(samples / 12, 0, 1);
  const sStability = reach * 0.45 + sampleFactor * 0.35 + ageFactor * 0.2;

  // 2. S_latency (20%): only a model-level TTFT counts
  let sLatency = NEUTRAL_LATENCY_SCORE;
  if (
    input.hasModelProbedTtft === true &&
    input.modelTtftMs != null &&
    Number.isFinite(input.modelTtftMs) &&
    input.modelTtftMs > 0
  ) {
    sLatency = clamp(1 - (input.modelTtftMs - 300) / 2700, 0, 1);
  }

  // 3. S_price (20%)
  let sPrice = 0;
  const isCall = input.kind === "call";
  const monthlyKnown = input.monthlyCny != null && Number.isFinite(input.monthlyCny) && input.monthlyCny > 0;
  const callKnown = input.callCny != null && Number.isFinite(input.callCny) && input.callCny > 0;
  if (input.isFree || input.monthlyCny === 0 || (isCall && input.callCny === 0)) {
    sPrice = 0.5;
  } else if (input.isRateUnverified) {
    sPrice = 0;
  } else if (isCall && callKnown) {
    sPrice = (input.callCny as number) < 0.05 ? 0.5 : 0.65;
  } else if (monthlyKnown) {
    const monthly = input.monthlyCny as number;
    if (input.medianMonthlyCny != null && Number.isFinite(input.medianMonthlyCny) && input.medianMonthlyCny > 0) {
      const ratio = monthly / input.medianMonthlyCny;
      if (ratio < 0.15) {
        sPrice = 0.5;
      } else if (ratio <= 1.0) {
        sPrice = 0.5 + (1 - ratio) * (0.5 / 0.85);
      } else {
        sPrice = Math.max(0, 0.5 * (2 - ratio));
      }
    } else {
      sPrice = 0.5;
    }
  }

  // 4. S_trust (15%): station-level ping cannot earn L2+ trust without a model-level verification
  let levelTrust = mapVerifLevelTrust(input.verifLevel);
  if (input.hasModelVerified !== true) {
    levelTrust = Math.min(levelTrust, STATION_ONLY_TRUST_CAP);
  }
  const sTrust = levelTrust * 0.6 + ageFactor * 0.4;

  // 5. S_feature (10%)
  const rawScore = input.score != null && Number.isFinite(input.score) ? input.score : 0;
  const sFeature = clamp(rawScore / 100, 0, 1);

  const base = sStability * 0.35 + sLatency * 0.2 + sPrice * 0.2 + sTrust * 0.15 + sFeature * 0.1;

  // Risk multiplier cascade
  let riskMultiplier = 1.0;
  if (input.isFlagged) {
    riskMultiplier *= 0.5;
  } else if (input.hasCaveatGroups) {
    riskMultiplier *= 0.8;
  }
  if (input.priceZone === "extreme-low-risk" && !input.isFlagged) {
    riskMultiplier *= 0.9;
  }

  return Math.round(clamp(base * riskMultiplier, 0, 1) * 10000) / 10000;
}
