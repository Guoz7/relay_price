import { isSelfOperatedDomain, type PartnerTier } from "@relay/shared";

export type { PartnerTier };

/**
 * Single source of truth for the "self / certified / affiliate" identity highlight.
 *
 * IMPORTANT: this module is purely visual. Natural ranking (`score`, `valueScore`,
 * sort order, rank numbers) must NEVER read `partnerTier`; the highlight only marks
 * identity so users can see it, it does not move a row up or down.
 */
export interface PartnerTierStyle {
  /** Short badge copy; empty for `standard`. */
  label: string;
  /** Tooltip, always states the zero-weight promise. */
  title: string;
  /** Row background for `<tr>` (no borders: border-collapse tables may drop `<tr>` borders). */
  rowClass: string;
  /**
   * Left accent bar for the FIRST `<td>` of a table row. Implemented as an inset box-shadow
   * so it is always visible in `border-collapse` tables and adds zero layout width.
   */
  accentCellClass: string;
  /** Background + 3px left border for block cards (border-box: no extra width). */
  cardClass: string;
  /** Badge pill colours. */
  badgeClass: string;
  /** Show a shield icon inside the badge. */
  icon?: "shield";
}

export const PARTNER_TIER_ORDER: readonly PartnerTier[] = ["self", "certified", "affiliate", "standard"];

export const PARTNER_TIER_STYLE: Record<PartnerTier, PartnerTierStyle> = {
  self: {
    label: "官方试运行",
    title: "平台官方试运行通道 · 自然排序零加权",
    rowClass: "bg-blue-50/45 hover:bg-blue-50/75 dark:bg-blue-950/25 dark:hover:bg-blue-950/40",
    accentCellClass: "shadow-[inset_3px_0_0_0_#3b82f6]",
    cardClass: "bg-blue-50/45 dark:bg-blue-950/25 border-l-[3px] border-l-blue-500",
    badgeClass:
      "bg-blue-50 text-blue-700 ring-1 ring-blue-200/85 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800/80",
  },
  certified: {
    label: "平台认证",
    title: "平台资质与稳定核验 · 排序零加权",
    rowClass: "bg-emerald-50/45 hover:bg-emerald-50/75 dark:bg-emerald-950/20 dark:hover:bg-emerald-950/35",
    accentCellClass: "shadow-[inset_3px_0_0_0_#10b981]",
    cardClass: "bg-emerald-50/45 dark:bg-emerald-950/20 border-l-[3px] border-l-emerald-500",
    badgeClass:
      "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/85 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800/80",
    icon: "shield",
  },
  affiliate: {
    label: "合作伙伴",
    title: "含推广合作 · 排序零加权",
    rowClass: "bg-amber-50/40 hover:bg-amber-50/70 dark:bg-amber-950/20 dark:hover:bg-amber-950/35",
    accentCellClass: "shadow-[inset_3px_0_0_0_#f59e0b]",
    cardClass: "bg-amber-50/40 dark:bg-amber-950/20 border-l-[3px] border-l-amber-500",
    badgeClass:
      "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/70 dark:text-amber-300 dark:ring-amber-800/80",
  },
  standard: {
    label: "",
    title: "",
    rowClass: "",
    accentCellClass: "",
    cardClass: "",
    badgeClass: "",
  },
};

/** Filter chip copy for the optional "仅看…" toggles. */
export const PARTNER_TIER_FILTER_LABEL: Record<Exclude<PartnerTier, "standard">, string> = {
  self: "自营",
  certified: "认证",
  affiliate: "合作",
};

export const PARTNER_TIER_ZERO_WEIGHT_NOTE = "底色高亮仅作身份标识，不改变自然排名";

export interface PartnerTierSource {
  domain?: string | null;
  partnerTier?: PartnerTier | null;
  isSelfOperated?: boolean | null;
  isAffiliatePartner?: boolean | null;
}

function isPartnerTier(value: unknown): value is PartnerTier {
  return value === "self" || value === "certified" || value === "affiliate" || value === "standard";
}

/**
 * Backend `partnerTier` wins; otherwise fall back to the shared self-operated whitelist,
 * then the legacy `isAffiliatePartner` flag, then `standard`.
 */
export function resolvePartnerTier(row: PartnerTierSource | null | undefined): PartnerTier {
  if (!row) return "standard";
  if (isPartnerTier(row.partnerTier)) return row.partnerTier;
  if (row.isSelfOperated || isSelfOperatedDomain(row.domain)) return "self";
  if (row.isAffiliatePartner) return "affiliate";
  return "standard";
}

export function partnerTierRowClass(tier: PartnerTier): string {
  return PARTNER_TIER_STYLE[tier].rowClass;
}

export function partnerTierAccentCellClass(tier: PartnerTier): string {
  return PARTNER_TIER_STYLE[tier].accentCellClass;
}

export function partnerTierCardClass(tier: PartnerTier): string {
  return PARTNER_TIER_STYLE[tier].cardClass;
}
