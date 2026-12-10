import { ShieldCheck } from "lucide-react";
import { PARTNER_TIER_STYLE, type PartnerTier } from "../lib/partnerTier";

interface Props {
  tier: PartnerTier;
  /** Compact table/card density. */
  compact?: boolean;
  className?: string;
}

/** Identity badge for self / certified / affiliate stations. `standard` renders nothing. */
export function PartnerTierBadge({ tier, compact = false, className = "" }: Props) {
  const style = PARTNER_TIER_STYLE[tier];
  if (tier === "standard" || !style.label) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap font-semibold leading-none ${
        compact ? "rounded px-1.5 py-[2px] text-[10px]" : "rounded-md px-1.5 py-0.5 text-[11px]"
      } ${style.badgeClass} ${className}`}
      title={style.title}
      aria-label={`${style.label}（${style.title}）`}
    >
      {style.icon === "shield" && <ShieldCheck className={compact ? "h-2.5 w-2.5" : "h-3 w-3"} aria-hidden />}
      {style.label}
    </span>
  );
}
