import type { PriceZone } from "@relay/shared";

/**
 * Domain-agnostic input for the RelayPrice anti-"cheapest-only" value score.
 *
 * GOVERNANCE REDLINE #1:
 * NEVER import `isSelfOperatedDomain` or branch on domain, partner, or affiliate identity here.
 * Identical technical & pricing metrics MUST ALWAYS yield the exact same `valueScore`.
 */
export interface ValueScoreInput {
  uptime30d: number | null | undefined;
  verifTtftMs?: number | null;
  medianMs?: number | null;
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
 * Computes the 5-factor anti-"cheapest-only" composite value score in [0, 1] (4 decimals).
 *
 * Weights:
 * - Stability (35%): uptime30d / 100 (conservative 0.50 when unmonitored)
 * - Latency (20%): clamp(1 - (ttft - 300) / 2700, 0, 1)
 * - Price (20%): hard-capped at 0.50 below 0.15x market median so extreme-low dumping gets zero bonus
 * - Trust (15%): verifLevel (60%) + domain age up to 3 years (40%)
 * - Feature (10%): score / 100
 *
 * Risk multiplier cascade:
 * - isFlagged -> *0.50
 * - else if hasCaveatGroups -> *0.80
 * - if priceZone === "extreme-low-risk" && !isFlagged -> *0.90
 */
export function computeValueScore(input: ValueScoreInput): number {
  // 1. S_stability (35%)
  const sStability =
    input.uptime30d != null && Number.isFinite(input.uptime30d)
      ? clamp(input.uptime30d / 100, 0, 1)
      : 0.5;

  // 2. S_latency (20%)
  const ttft =
    input.verifTtftMs != null && Number.isFinite(input.verifTtftMs) && input.verifTtftMs > 0
      ? input.verifTtftMs
      : input.medianMs != null && Number.isFinite(input.medianMs) && input.medianMs > 0
        ? input.medianMs
        : 3000;
  const sLatency = clamp(1 - (ttft - 300) / 2700, 0, 1);

  // 3. S_price (20%)
  let sPrice = 0.5;
  const isCall = input.kind === "call";
  if (input.isFree || input.monthlyCny === 0 || (isCall && input.callCny === 0)) {
    sPrice = 0.5;
  } else if (isCall && input.callCny != null && Number.isFinite(input.callCny)) {
    sPrice = input.callCny < 0.05 ? 0.5 : 0.65;
  } else if (
    input.monthlyCny != null &&
    Number.isFinite(input.monthlyCny) &&
    input.monthlyCny > 0 &&
    input.medianMonthlyCny != null &&
    Number.isFinite(input.medianMonthlyCny) &&
    input.medianMonthlyCny > 0
  ) {
    const ratio = input.monthlyCny / input.medianMonthlyCny;
    if (ratio < 0.15) {
      sPrice = 0.5;
    } else if (ratio <= 1.0) {
      sPrice = 0.5 + (1 - ratio) * (0.5 / 0.85);
    } else {
      sPrice = Math.max(0, 0.5 * (2 - ratio));
    }
  }

  // 4. S_trust (15%)
  const rawAge = input.domainAgeDays != null && Number.isFinite(input.domainAgeDays) ? input.domainAgeDays : 0;
  const ageFactor = Math.min(1, Math.max(0, rawAge / 1095));
  const sTrust = mapVerifLevelTrust(input.verifLevel) * 0.6 + ageFactor * 0.4;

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
