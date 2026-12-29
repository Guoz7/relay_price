import { useId } from "react";
import { stationMonogram } from "@relay/shared";

interface AvatarProps {
  name: string;
  domain: string;
  isSelfOperated?: boolean;
  isWarn?: boolean;
  isVerified?: boolean;
  size?: number;
  title?: string;
}

interface Palette {
  bg: string;
  bgDark: string;
  ring: string;
  fg: string;
  accent: string;
}

/** Refined studio SaaS palette — rich brand distinction without neon rainbow noise. */
const STUDIO_PALETTES: readonly Palette[] = [
  {
    bg: "from-blue-50 via-indigo-50/70 to-white",
    bgDark: "dark:from-blue-950/75 dark:via-indigo-950/55 dark:to-slate-900",
    ring: "ring-blue-200/80 dark:ring-blue-800/70",
    fg: "text-blue-700 dark:text-blue-300",
    accent: "#3B82F6",
  },
  {
    bg: "from-emerald-50 via-teal-50/70 to-white",
    bgDark: "dark:from-emerald-950/75 dark:via-teal-950/55 dark:to-slate-900",
    ring: "ring-emerald-200/80 dark:ring-emerald-800/70",
    fg: "text-emerald-700 dark:text-emerald-300",
    accent: "#10B981",
  },
  {
    bg: "from-violet-50 via-purple-50/70 to-white",
    bgDark: "dark:from-violet-950/75 dark:via-purple-950/55 dark:to-slate-900",
    ring: "ring-violet-200/80 dark:ring-violet-800/70",
    fg: "text-violet-700 dark:text-violet-300",
    accent: "#8B5CF6",
  },
  {
    bg: "from-cyan-50 via-sky-50/70 to-white",
    bgDark: "dark:from-cyan-950/75 dark:via-sky-950/55 dark:to-slate-900",
    ring: "ring-cyan-200/80 dark:ring-cyan-800/70",
    fg: "text-cyan-700 dark:text-cyan-300",
    accent: "#06B6D4",
  },
  {
    bg: "from-amber-50 via-orange-50/70 to-white",
    bgDark: "dark:from-amber-950/70 dark:via-orange-950/50 dark:to-slate-900",
    ring: "ring-amber-200/85 dark:ring-amber-800/70",
    fg: "text-amber-700 dark:text-amber-300",
    accent: "#F59E0B",
  },
  {
    bg: "from-indigo-50 via-slate-50 to-white",
    bgDark: "dark:from-indigo-950/75 dark:via-slate-900 dark:to-slate-900",
    ring: "ring-indigo-200/80 dark:ring-indigo-800/70",
    fg: "text-indigo-700 dark:text-indigo-300",
    accent: "#6366F1",
  },
  {
    bg: "from-teal-50 via-cyan-50/60 to-white",
    bgDark: "dark:from-teal-950/75 dark:via-cyan-950/50 dark:to-slate-900",
    ring: "ring-teal-200/80 dark:ring-teal-800/70",
    fg: "text-teal-700 dark:text-teal-300",
    accent: "#14B8A6",
  },
  {
    bg: "from-rose-50/85 via-pink-50/60 to-white",
    bgDark: "dark:from-rose-950/65 dark:via-pink-950/45 dark:to-slate-900",
    ring: "ring-rose-200/80 dark:ring-rose-800/70",
    fg: "text-rose-700 dark:text-rose-300",
    accent: "#F43F5E",
  },
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Crisp 34x34 geometric station brand emblem with subtle vector watermark + verified corner seal.
 * Zero external requests, dark-mode safe, zero masked-domain leak.
 */
export function StationBrandAvatar({
  name,
  domain,
  isSelfOperated = false,
  isWarn = false,
  isVerified = false,
  size = 34,
  title,
}: AvatarProps) {
  const uid = useId();
  const seedKey = (name || domain || "station").trim().toLowerCase();
  const hash = hashSeed(seedKey);
  const palette = STUDIO_PALETTES[hash % STUDIO_PALETTES.length]!;
  const patternIdx = (hash >>> 4) % 4;
  const monogram = stationMonogram(name, domain);
  const isCjk = /[\u4e00-\u9fff]/.test(monogram);

  if (isSelfOperated) {
    return (
      <div
        style={{ width: size, height: size }}
        className="relative flex shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-br from-blue-600 via-blue-600 to-indigo-600 text-white shadow-[0_2px_6px_-2px_rgba(37,99,235,0.5)] ring-1 ring-blue-500/40 select-none"
        title={title}
      >
        <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none" aria-hidden="true">
          <path
            d="M12 3.2 4.8 19.6h3.3l1.5-3.6h4.8l1.5 3.6h3.3L12 3.2Zm-1.2 9.9 1.2-3.1 1.2 3.1h-2.4Z"
            fill="currentColor"
          />
          <circle cx="18.2" cy="5.8" r="2.1" fill="#38BDF8" />
        </svg>
        {isVerified && (
          <span
            className="absolute -bottom-0.5 -right-0.5 flex h-[13px] w-[13px] items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white dark:ring-slate-900"
            aria-hidden="true"
          >
            <svg viewBox="0 0 12 12" className="h-2 w-2" fill="none">
              <path d="M2.5 6.3 4.8 8.6 9.5 3.7" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        )}
      </div>
    );
  }

  const boxCls = isWarn
    ? "bg-gradient-to-br from-rose-50 via-rose-50/70 to-white dark:from-rose-950/75 dark:to-slate-900 ring-rose-300/85 dark:ring-rose-800/80 text-rose-700 dark:text-rose-300"
    : `bg-gradient-to-br ${palette.bg} ${palette.bgDark} ${palette.ring} ${palette.fg}`;
  const accentColor = isWarn ? "#E11D48" : palette.accent;

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative flex shrink-0 items-center justify-center overflow-visible rounded-[10px] shadow-[0_1px_2px_rgba(15,23,42,0.05)] ring-1 select-none ${boxCls}`}
      title={title}
    >
      {/* Subtle geometric brandmark backdrop clipped inside rounded tile */}
      <svg
        viewBox="0 0 36 36"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden rounded-[10px]"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <clipPath id={`rp-tile-${uid}`}>
            <rect width="36" height="36" rx="10" />
          </clipPath>
        </defs>
        <g clipPath={`url(#rp-tile-${uid})`} opacity="0.16">
          {patternIdx === 0 && (
            <>
              <circle cx="30" cy="6" r="11" stroke={accentColor} strokeWidth="2.2" />
              <circle cx="6" cy="31" r="8" fill={accentColor} />
            </>
          )}
          {patternIdx === 1 && (
            <>
              <path d="M-4 28 28 -4" stroke={accentColor} strokeWidth="5" />
              <path d="M12 40 40 12" stroke={accentColor} strokeWidth="3.5" />
            </>
          )}
          {patternIdx === 2 && (
            <>
              <polygon points="36,0 36,18 18,0" fill={accentColor} />
              <circle cx="8" cy="28" r="9" stroke={accentColor} strokeWidth="2" />
            </>
          )}
          {patternIdx === 3 && (
            <>
              <path d="M0 24 Q12 16 24 24 T44 24 L44 36 L0 36 Z" fill={accentColor} />
              <circle cx="28" cy="8" r="4" fill={accentColor} />
            </>
          )}
        </g>
      </svg>

      {/* Crisp brand monogram */}
      <span
        className={`relative z-10 font-bold tracking-tight leading-none ${
          isCjk ? "text-[14px]" : monogram.length >= 2 ? "text-[12px] font-mono" : "text-[14.5px]"
        }`}
      >
        {monogram}
      </span>

      {/* Verified emerald micro-seal */}
      {isVerified && !isWarn && (
        <span
          className="absolute -bottom-0.5 -right-0.5 z-20 flex h-[13px] w-[13px] items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white dark:ring-slate-900"
          aria-hidden="true"
        >
          <svg viewBox="0 0 12 12" className="h-2 w-2" fill="none">
            <path d="M2.5 6.3 4.8 8.6 9.5 3.7" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      )}
    </div>
  );
}

/** Crisp 11px inline vector emblem for relay gateway engine (New API / Sub2API / One API). */
export function PlatformMicroIcon({ sys, className = "" }: { sys: string; className?: string }) {
  const s = (sys || "").trim().toLowerCase();
  const base = `inline-block h-[11px] w-[11px] shrink-0 ${className}`.trim();

  if (s.includes("new api") || s.includes("newapi")) {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5L8 1.8Z" stroke="#0EA5E9" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M8 8 13.5 5M8 8 2.5 5M8 8v6.2" stroke="#0EA5E9" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (s.includes("sub2api") || s.includes("sub")) {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <path d="M8 2.2 14 5.5 8 8.8 2 5.5 8 2.2Z" fill="#8B5CF6" fillOpacity="0.22" stroke="#8B5CF6" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="m2.5 8.8 5.5 3.1 5.5-3.1" stroke="#8B5CF6" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="m2.5 11.4 5.5 3 5.5-3" stroke="#8B5CF6" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (s.includes("one api") || s.includes("oneapi") || s.includes("one hub")) {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <circle cx="8" cy="8" r="5.6" stroke="#3B82F6" strokeWidth="1.5" />
        <circle cx="8" cy="8" r="2.2" fill="#3B82F6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
      <rect x="2.2" y="3" width="11.6" height="4.2" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="8.8" width="11.6" height="4.2" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="5" cy="5.1" r="0.8" fill="currentColor" />
      <circle cx="5" cy="10.9" r="0.8" fill="currentColor" />
    </svg>
  );
}

/** Signature vector Parrot emblem for the 12-round model fingerprint audit button. */
export function ParrotMicroLogo({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" fill="none" className={`inline-block h-3 w-3 shrink-0 ${className}`.trim()} aria-hidden="true">
      {/* Crest & body */}
      <path
        d="M11.6 2.8c-2.6 0-4.7 1.8-5.3 4.3L4.1 14.8c-.1.4.2.7.6.6l4.4-1.2c2.8-.8 4.8-3.3 4.8-6.3V6.2c0-1.9-1-3.4-2.3-3.4Z"
        fill="#10B981"
      />
      {/* Wing accent */}
      <path
        d="M6.4 9.2c1.4-.3 2.9.2 3.9 1.3-.9 1.3-2.3 2.2-4 2.6l.1-3.9Z"
        fill="#059669"
      />
      {/* Curved beak */}
      <path
        d="M13.6 5.6c1.1.3 1.9 1.2 1.9 2.3 0 .5-.2.9-.5 1.2-.3-.8-.9-1.3-1.6-1.5l.2-2Z"
        fill="#F59E0B"
      />
      {/* Crisp eye */}
      <circle cx="11.2" cy="5.6" r="0.95" fill="#FFFFFF" />
      <circle cx="11.4" cy="5.6" r="0.45" fill="#0F172A" />
    </svg>
  );
}
