import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  LayoutGrid,
  Pause,
  Play,
  Sparkles,
  TrendingDown,
} from "lucide-react";
import {
  fmtMoney,
  stationMonogram,
  type MarketResponse,
  type MarketRow,
} from "@relay/shared";
import { fetchPublicAds, isMaskedDomain, type AdSlotItem } from "../lib/api";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { getUnifiedRating } from "./StationIdentity";

export interface AdAccentTheme {
  ribbon: string;
  badge: string;
  cta: string;
  inlineWrap: string;
}

export const AD_ACCENT_STYLES: Record<string, AdAccentTheme> = {
  blue: {
    ribbon: "bg-blue-500",
    badge:
      "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800/80",
    cta: "bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-600 dark:hover:bg-blue-500",
    inlineWrap:
      "border-blue-200/70 bg-gradient-to-r from-blue-50/70 via-white to-slate-50/60 dark:border-blue-900/50 dark:from-blue-950/35 dark:via-slate-900 dark:to-slate-900",
  },
  emerald: {
    ribbon: "bg-emerald-500",
    badge:
      "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800/80",
    cta: "bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500",
    inlineWrap:
      "border-emerald-200/70 bg-gradient-to-r from-emerald-50/70 via-white to-slate-50/60 dark:border-emerald-900/50 dark:from-emerald-950/35 dark:via-slate-900 dark:to-slate-900",
  },
  indigo: {
    ribbon: "bg-indigo-500",
    badge:
      "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 dark:bg-indigo-950/70 dark:text-indigo-300 dark:ring-indigo-800/80",
    cta: "bg-indigo-600 text-white hover:bg-indigo-700 dark:bg-indigo-600 dark:hover:bg-indigo-500",
    inlineWrap:
      "border-indigo-200/70 bg-gradient-to-r from-indigo-50/70 via-white to-slate-50/60 dark:border-indigo-900/50 dark:from-indigo-950/35 dark:via-slate-900 dark:to-slate-900",
  },
  amber: {
    ribbon: "bg-amber-500",
    badge:
      "bg-amber-50 text-amber-800 ring-1 ring-amber-200/90 dark:bg-amber-950/70 dark:text-amber-300 dark:ring-amber-800/80",
    cta: "bg-amber-600 text-white hover:bg-amber-700 dark:bg-amber-600 dark:hover:bg-amber-500",
    inlineWrap:
      "border-amber-200/75 bg-gradient-to-r from-amber-50/75 via-white to-slate-50/60 dark:border-amber-900/50 dark:from-amber-950/30 dark:via-slate-900 dark:to-slate-900",
  },
  slate: {
    ribbon: "bg-slate-500",
    badge:
      "bg-slate-100 text-slate-700 ring-1 ring-slate-200/90 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
    cta: "bg-slate-800 text-white hover:bg-slate-900 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-white",
    inlineWrap:
      "border-slate-200/85 bg-gradient-to-r from-slate-100/75 via-white to-slate-50/60 dark:border-slate-700/80 dark:from-slate-800/60 dark:via-slate-900 dark:to-slate-900",
  },
};

export function getAdAccentTheme(accent: string | null | undefined): AdAccentTheme {
  return AD_ACCENT_STYLES[accent || "blue"] ?? AD_ACCENT_STYLES.blue!;
}

export function normalizeAdHref(raw: string | null | undefined): { href: string; external: boolean } {
  const url = (raw || "").trim();
  if (/^https?:\/\//i.test(url)) return { href: url, external: true };
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) {
    return { href: url, external: false };
  }
  return { href: "/", external: false };
}

const FALLBACK_SPOTLIGHT_ADS: AdSlotItem[] = [
  {
    id: -1,
    placement: "hero_spotlight",
    badge: "官方试运行",
    title: "Agentied API · DeepSeek 1:1 试运行通道",
    subtitle: "仅保留已跑通的 DeepSeek 1:1 人民币按量线路，价表与计费同源可核对",
    targetUrl: "https://agentied.top/",
    stationDomain: "agentied.top",
    promoCode: null,
    ctaLabel: "查看试运行通道",
    accent: "blue",
    priority: 10,
    isActive: true,
    startsAt: null,
    endsAt: null,
    updatedAt: "",
  },
  {
    id: -2,
    placement: "hero_spotlight",
    badge: "广告合作",
    title: "RelayPrice 公开透明赞助位 · 严守零加权红线",
    subtitle: "仅展示明确标注身份的赞助入口，不干涉自然比价排名顺序",
    targetUrl: "/advertise",
    stationDomain: null,
    promoCode: null,
    ctaLabel: "了解合作",
    accent: "slate",
    priority: 20,
    isActive: true,
    startsAt: null,
    endsAt: null,
    updatedAt: "",
  },
];

type MarqueeItem = NonNullable<MarketResponse["marqueeStations"]>[number];

interface Props {
  marqueeStations?: MarketResponse["marqueeStations"];
  fallbackRows?: MarketRow[];
  recentDeals?: MarketResponse["recentDeals"];
  modelDisplayName: string;
  isLoading?: boolean;
}

const MONOGRAM_TONE: Record<string, string> = {
  verified:
    "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  good: "bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  normal:
    "bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900",
  caution:
    "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  warn: "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
};

const RATING_PILL_TONE: Record<string, string> = {
  verified:
    "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  good: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  normal: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  caution: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
  warn: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
};

const SHOWCASE_COLLAPSE_KEY = "rp.showcase.collapsed.v3";

function readInitialShowcaseCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SHOWCASE_COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function fmtCompactSec(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  const sec = ms / 1000;
  return sec < 0.05 ? "<0.1s" : `${sec.toFixed(1)}s`;
}

function CompactSpotlightSlot({
  slot,
  total,
  index,
  onSelectIndex,
}: {
  slot: AdSlotItem;
  total: number;
  index: number;
  onSelectIndex: (nextIdx: number) => void;
}) {
  const [copied, setCopied] = useState(false);
  const theme = getAdAccentTheme(slot.accent);
  const { href: normalizedHref, external } = normalizeAdHref(slot.targetUrl);
  const href = external
    ? buildSelfOpUrl(normalizedHref, "hero_spotlight", { content: slot.stationDomain || undefined })
    : normalizedHref;

  const handleCopyPromo = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!slot.promoCode) return;
    try {
      await navigator.clipboard.writeText(slot.promoCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  const ctaClasses = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${theme.cta}`;

  return (
    <div
      className="relative flex flex-col justify-between gap-1.5 px-3 py-1.5 pl-3.5"
      title={slot.subtitle || slot.title}
    >
      <span className={`absolute inset-y-0 left-0 w-[3px] ${theme.ribbon}`} aria-hidden="true" />

      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10px] font-semibold leading-none ${theme.badge}`}
          >
            {slot.badge || "精选"}
          </span>
          <h2 className="truncate text-[12.5px] font-semibold leading-tight text-slate-900 dark:text-white">
            {slot.title}
          </h2>
        </div>

        {total > 1 && (
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="切换自营推荐">
            {Array.from({ length: total }).map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => onSelectIndex(i)}
                aria-label={`显示第 ${i + 1} 条推荐`}
                aria-pressed={i === index}
                className={`h-1.5 rounded-full transition-all ${
                  i === index
                    ? "w-3.5 bg-blue-600 dark:bg-blue-400"
                    : "w-1.5 bg-slate-300 hover:bg-slate-400 dark:bg-slate-700"
                }`}
              />
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {slot.promoCode ? (
            <button
              type="button"
              onClick={handleCopyPromo}
              title={`点击复制优惠/备注码：${slot.promoCode}`}
              className="inline-flex max-w-[136px] items-center gap-1 rounded border border-dashed border-slate-300 bg-slate-50/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-500"
            >
              {copied ? (
                <>
                  <Check className="h-2.5 w-2.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="truncate text-emerald-700 dark:text-emerald-300">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-2.5 w-2.5 shrink-0 text-slate-400" />
                  <span className="truncate">{slot.promoCode}</span>
                </>
              )}
            </button>
          ) : slot.stationDomain ? (
            external ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="truncate font-mono text-[10.5px] text-slate-400 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
              >
                {slot.stationDomain}
              </a>
            ) : (
              <Link
                href={
                  slot.stationDomain.startsWith("rp_")
                    ? `/s/${encodeURIComponent(slot.stationDomain)}`
                    : `/site/${encodeURIComponent(slot.stationDomain)}`
                }
                className="truncate font-mono text-[10.5px] text-slate-400 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
              >
                {slot.stationDomain}
              </Link>
            )
          ) : (
            <span className="truncate text-[10.5px] text-slate-400 dark:text-slate-500">
              同尺排序 · 透明核验
            </span>
          )}
        </div>

        {external ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={ctaClasses}>
            <span>{slot.ctaLabel || "立即查看"}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </a>
        ) : (
          <Link href={href} className={ctaClasses}>
            <span>{slot.ctaLabel || "立即查看"}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </Link>
        )}
      </div>
    </div>
  );
}

export function HomeShowcaseDeck({
  marqueeStations,
  fallbackRows,
  recentDeals,
  modelDisplayName,
  isLoading,
}: Props) {
  const [, setLocation] = useLocation();
  const [paused, setPaused] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(readInitialShowcaseCollapsed);
  const [adIndex, setAdIndex] = useState(0);

  const toggleCollapsed = (next: boolean) => {
    setCollapsed(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(SHOWCASE_COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage quota / private mode
      }
    }
  };

  const adsQuery = useQuery({
    queryKey: ["public-ads"],
    queryFn: () => fetchPublicAds(),
    staleTime: 120_000,
    retry: 1,
  });

  const activeSlots = useMemo(
    () => (adsQuery.data?.slots ?? []).filter((s) => s.isActive),
    [adsQuery.data?.slots],
  );

  const heroAds = useMemo(() => {
    const live = activeSlots
      .filter((s) => s.placement === "hero_spotlight")
      .sort((a, b) => a.priority - b.priority || a.id - b.id)
      .slice(0, 2);
    if (live.length >= 2) return live;
    const seenDomains = new Set(
      live.map((s) => (s.stationDomain || "").trim().toLowerCase()).filter(Boolean),
    );
    const merged = [...live];
    for (const fb of FALLBACK_SPOTLIGHT_ADS) {
      if (merged.length >= 2) break;
      const fbDom = (fb.stationDomain || "").trim().toLowerCase();
      if (fbDom && seenDomains.has(fbDom)) continue;
      merged.push(fb);
    }
    return merged;
  }, [activeSlots]);

  useEffect(() => {
    if (heroAds.length <= 1 || paused || collapsed) return;
    const timer = window.setInterval(() => {
      setAdIndex((i) => (i + 1) % heroAds.length);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [heroAds.length, paused, collapsed]);

  const featuredMarqueeDomains = useMemo(() => {
    const set = new Set<string>();
    for (const s of activeSlots) {
      if (s.placement === "marquee_featured" && s.stationDomain) {
        set.add(s.stationDomain.trim().toLowerCase());
      }
    }
    return set;
  }, [activeSlots]);

  const marqueeItems = useMemo<MarqueeItem[]>(() => {
    if (marqueeStations && marqueeStations.length > 0) {
      return marqueeStations.slice(0, 16);
    }
    if (fallbackRows && fallbackRows.length > 0) {
      return fallbackRows.slice(0, 12).map((r) => ({
        domain: r.domainMasked || r.domain,
        siteToken: r.siteToken,
        name: r.name,
        score: r.score,
        grade: r.grade,
        verifLevel: r.verifLevel,
        uptime30d: r.uptime30d,
        medianMs: r.medianMs,
        topupPrice: r.topupPrice ?? null,
        hasFree: r.hasFree,
        modelCount: r.modelCount,
        monthlyCny: r.quote.monthlyCny,
        savingsPct: r.quote.savingsPct,
        inputCny: r.quote.inputCny,
        outputCny: r.quote.outputCny,
      }));
    }
    return [];
  }, [marqueeStations, fallbackRows]);

  const durationSec = Math.max(24, Math.min(72, marqueeItems.length * 4.2));
  const activeAd = heroAds[adIndex % Math.max(1, heroAds.length)] ?? FALLBACK_SPOTLIGHT_ADS[0]!;
  const leadDeal = recentDeals && recentDeals.length > 0 ? recentDeals[0]! : null;
  const leadDealPct =
    leadDeal && leadDeal.pctDelta != null && Number.isFinite(leadDeal.pctDelta)
      ? Math.round(leadDeal.pctDelta)
      : leadDeal && leadDeal.oldInCny && leadDeal.newInCny != null && leadDeal.oldInCny > 0
        ? Math.round(((leadDeal.newInCny - leadDeal.oldInCny) / leadDeal.oldInCny) * 100)
        : null;

  const handleOpenTop4 = () => {
    const top4 = marqueeItems
      .slice(0, 4)
      .map((s) => ({ domain: s.siteToken || s.domain, name: s.name || s.domain }));
    if (top4.length === 0) return;
    appStore.openMultiWorkspace(top4, top4.length >= 3 ? "grid4" : top4.length === 2 ? "split2" : "single");
  };

  const renderMarqueeCard = (item: MarqueeItem, keyPrefix: string) => {
    const rating = getUnifiedRating(item.score, item.verifLevel, item.grade);
    const isFeatured = featuredMarqueeDomains.has(item.domain.trim().toLowerCase());
    const secTxt = fmtCompactSec(item.medianMs);
    const uptimeTxt = item.uptime30d != null ? `${Math.round(item.uptime30d)}%` : "—";
    const isFree = item.monthlyCny === 0;
    const cappedSav =
      !isFree && item.savingsPct != null && item.savingsPct > 0
        ? Math.min(99, Math.round(item.savingsPct))
        : null;
    const targetId = item.siteToken || item.domain;
    const detailHref = item.siteToken
      ? `/s/${encodeURIComponent(item.siteToken)}`
      : `/site/${encodeURIComponent(item.domain)}`;

    const openCardDetail = () => {
      if (!item.siteToken && isMaskedDomain(item.domain)) {
        appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register");
        return;
      }
      setLocation(detailHref);
    };

    return (
      <div
        key={`${keyPrefix}-${targetId}`}
        role="link"
        tabIndex={keyPrefix === "a" ? 0 : -1}
        onClick={openCardDetail}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openCardDetail();
          }
        }}
        title={`${item.name || item.domain} (${item.domain}) · ${rating.tooltip}`}
        className={`flex h-[44px] w-[220px] shrink-0 cursor-pointer flex-col justify-between rounded-lg border px-2 py-1 ring-1 transition-all duration-150 hover:border-blue-300/90 hover:bg-white hover:shadow-xs dark:hover:border-blue-700 dark:hover:bg-slate-900 ${
          isFeatured
            ? "border-amber-200/90 ring-amber-500/10 bg-gradient-to-br from-amber-50/55 via-white to-amber-50/25 dark:border-amber-800/70 dark:from-amber-950/25 dark:to-slate-900"
            : "border-slate-200/80 ring-slate-900/[0.02] bg-gradient-to-br from-white via-white to-sky-50/45 dark:border-slate-800 dark:from-slate-900 dark:to-slate-950/80"
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded text-[10px] font-semibold ring-1 select-none ${
              MONOGRAM_TONE[rating.tone] || MONOGRAM_TONE.normal
            }`}
          >
            {stationMonogram(item.name, item.domain)}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] font-semibold leading-tight text-slate-900 dark:text-slate-100">
            {item.name || item.domain}
          </span>
          {isFeatured && (
            <span className="inline-flex shrink-0 items-center rounded bg-amber-100 px-1 py-[1px] text-[9px] font-semibold leading-none text-amber-800 dark:bg-amber-900/70 dark:text-amber-200">
              精选
            </span>
          )}
          <span
            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1 py-[1px] text-[9.5px] font-medium leading-none tnum ${
              RATING_PILL_TONE[rating.tone] || RATING_PILL_TONE.normal
            }`}
            title={rating.tooltip}
          >
            {rating.badgeText}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1.5 tnum">
          <div className="flex items-baseline gap-1 min-w-0 truncate">
            {isFree ? (
              <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                ¥0 免费
              </span>
            ) : item.monthlyCny != null ? (
              <>
                <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  月估 {fmtMoney(item.monthlyCny)}
                </span>
                {cappedSav != null && (
                  <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                    (省{cappedSav}%)
                  </span>
                )}
              </>
            ) : item.inputCny != null && Number.isFinite(item.inputCny) ? (
              <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                {fmtMoney(item.inputCny)}<span className="font-normal text-slate-400">/M</span>
              </span>
            ) : (
              <span className="text-[10.5px] text-slate-400">{item.modelCount} 款模型</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <span className="whitespace-nowrap text-[10px] text-slate-500 dark:text-slate-400">
              <span
                className={
                  item.uptime30d != null && item.uptime30d >= 95
                    ? "font-medium text-emerald-700 dark:text-emerald-400"
                    : ""
                }
              >
                {uptimeTxt}
              </span>
              {secTxt ? ` · ${secTxt}` : ""}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                appStore.openMiniBrowser(targetId, item.name || item.domain);
              }}
              title={`小窗打开 ${item.name || item.domain}`}
              aria-label={`小窗打开 ${item.name || item.domain}`}
              className="inline-flex h-4 w-4 items-center justify-center rounded bg-blue-50/90 text-blue-600 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white"
            >
              <ExternalLink className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (collapsed) {
    return (
      <section
        aria-label="精选推荐与实时高稳滚动"
        className="relative overflow-hidden flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200/85 bg-gradient-to-r from-sky-50/75 via-blue-50/35 to-slate-50/90 px-3.5 py-2 text-[11.5px] ring-1 ring-sky-900/[0.03] shadow-[0_1px_2px_rgba(14,116,144,0.04),0_6px_18px_-12px_rgba(37,99,235,0.14)] dark:border-slate-800 dark:from-slate-900 dark:to-slate-900"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-sky-400/85 via-blue-500/70 to-cyan-400/60"
        />
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
            <Sparkles className="h-3 w-3 text-blue-500" />
            <span>官方试运行</span>
          </span>
          {heroAds.map((slot) => {
            const { href: normalizedHref, external } = normalizeAdHref(slot.targetUrl);
            const href = external
              ? buildSelfOpUrl(normalizedHref, "hero_spotlight_collapsed", {
                  content: slot.stationDomain || undefined,
                })
              : normalizedHref;
            const shortName = slot.stationDomain || slot.title.split("·")[0]?.trim() || slot.title;
            return external ? (
              <a
                key={slot.id}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200/85 bg-slate-50/75 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              >
                <span>{shortName}</span>
                <ArrowUpRight className="h-3 w-3 text-slate-400" />
              </a>
            ) : (
              <Link
                key={slot.id}
                href={href}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200/85 bg-slate-50/75 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              >
                <span>{shortName}</span>
                <ArrowUpRight className="h-3 w-3 text-slate-400" />
              </Link>
            );
          })}
          {marqueeItems.length > 0 && (
            <span className="hidden sm:inline text-slate-400 tnum">
              · {marqueeItems.length} 家高稳候选
            </span>
          )}
          <Link
            href="/changes"
            className="hidden md:inline-flex items-center gap-1 font-medium text-emerald-600 hover:underline dark:text-emerald-400"
          >
            <TrendingDown className="h-3 w-3" />
            <span>调价异动 ↗</span>
          </Link>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleOpenTop4}
            disabled={marqueeItems.length === 0}
            title="一键在站内四分屏同时打开前 4 家高稳站点试水"
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200/70 transition-colors hover:bg-blue-600 hover:text-white disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800"
          >
            <LayoutGrid className="h-3 w-3 shrink-0" />
            <span>4窗试水</span>
          </button>
          <button
            type="button"
            onClick={() => toggleCollapsed(false)}
            aria-expanded={false}
            className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <span>展开精选</span>
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="精选推荐与实时高稳滚动"
      className="relative overflow-hidden rounded-2xl border border-sky-200/85 bg-gradient-to-br from-sky-50/75 via-blue-50/30 to-white ring-1 ring-sky-900/[0.03] shadow-[0_1px_2px_rgba(14,116,144,0.04),0_8px_24px_-12px_rgba(37,99,235,0.14)] dark:border-slate-800 dark:from-slate-900 dark:via-slate-900 dark:to-slate-900"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px] bg-gradient-to-r from-sky-400/85 via-blue-500/70 to-cyan-400/60"
      />
      <style>{`
        @keyframes rp-marquee-scroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        @media (prefers-reduced-motion: reduce) {
          .rp-marquee-track {
            animation: none !important;
          }
          .rp-marquee-dup {
            display: none !important;
          }
          .rp-marquee-viewport {
            overflow-x: auto !important;
          }
        }
      `}</style>

      <div className="flex flex-col divide-y divide-slate-100 lg:flex-row lg:items-stretch lg:divide-y-0 lg:divide-x dark:divide-slate-800">
        {/* Left: Compact Rotating Self-Op / Sponsor Spotlight (~280px) */}
        <div className="lg:w-[276px] xl:w-[296px] shrink-0">
          <CompactSpotlightSlot
            slot={activeAd}
            total={heroAds.length}
            index={adIndex % Math.max(1, heroAds.length)}
            onSelectIndex={setAdIndex}
          />
        </div>

        {/* Right: Single-Row Header + Compact 44px Live Scrolling Marquee */}
        <div className="min-w-0 flex-1 px-3 py-1.5 flex flex-col justify-between overflow-hidden">
          <div className="flex h-5 items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="relative flex h-2 w-2 shrink-0">
                <span
                  className={`absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 ${
                    paused ? "" : "animate-ping"
                  }`}
                />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span className="whitespace-nowrap text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
                热门大站滚动
              </span>
              <span className="hidden sm:inline-flex items-center gap-1 truncate rounded bg-blue-50 px-1.5 py-[1px] text-[10.5px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Sparkles className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate max-w-[140px]">{modelDisplayName}</span>
              </span>
              {marqueeItems.length > 0 && (
                <span className="hidden md:inline text-[10.5px] text-slate-400 tnum">
                  {marqueeItems.length} 家
                </span>
              )}
              {leadDeal ? (
                <Link
                  href="/changes"
                  title="查看全网调价异动"
                  className="hidden xl:inline-flex items-center gap-1 truncate rounded bg-emerald-50/85 px-1.5 py-[1px] text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300"
                >
                  <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate max-w-[160px]">
                    {leadDeal.stationName || leadDeal.stationDomain} · {leadDeal.modelName || leadDeal.modelSlug}
                  </span>
                  {leadDealPct != null && (
                    <span className="font-semibold tnum">
                      {leadDealPct < 0 ? `${leadDealPct}%` : `-${Math.abs(leadDealPct)}%`}
                    </span>
                  )}
                </Link>
              ) : (
                <Link
                  href="/changes"
                  className="hidden xl:inline-flex items-center gap-0.5 text-[10.5px] font-medium text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                >
                  <TrendingDown className="h-2.5 w-2.5" />
                  <span>调价监控 ↗</span>
                </Link>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200/85 bg-slate-50/80 px-1.5 py-[2px] text-[10.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300"
                aria-pressed={paused}
              >
                {paused ? (
                  <>
                    <Play className="h-2.5 w-2.5 text-emerald-600 dark:text-emerald-400" />
                    <span>继续</span>
                  </>
                ) : (
                  <>
                    <Pause className="h-2.5 w-2.5 text-slate-500 dark:text-slate-400" />
                    <span>暂停</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleOpenTop4}
                disabled={marqueeItems.length === 0}
                title="一键在站内四分屏同时打开前 4 家高稳站点试水"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-blue-50 px-1.5 py-[2px] text-[10.5px] font-semibold text-blue-700 ring-1 ring-blue-200/70 transition-colors hover:bg-blue-600 hover:text-white disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800 dark:hover:bg-blue-600 dark:hover:text-white"
              >
                <LayoutGrid className="h-2.5 w-2.5 shrink-0" />
                <span>4窗试水</span>
              </button>

              <button
                type="button"
                onClick={() => toggleCollapsed(true)}
                aria-expanded
                title="收起精选横幅，首屏展示更多对比行"
                className="inline-flex items-center gap-0.5 whitespace-nowrap rounded border border-slate-200/85 bg-white px-1.5 py-[2px] text-[10.5px] font-medium text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
              >
                <span>收起</span>
                <ChevronUp className="h-2.5 w-2.5" />
              </button>
            </div>
          </div>

          <div className="rp-marquee-viewport group relative mt-1 overflow-hidden">
            <div
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-gradient-to-r from-white to-transparent dark:from-slate-900"
              aria-hidden="true"
            />
            <div
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-4 bg-gradient-to-l from-white to-transparent dark:from-slate-900"
              aria-hidden="true"
            />

            {marqueeItems.length > 0 || !isLoading ? (
              marqueeItems.length > 0 ? (
                <div
                  className="rp-marquee-track flex w-max items-center group-hover:[animation-play-state:paused]"
                  style={{
                    animation: `rp-marquee-scroll ${durationSec}s linear infinite`,
                    animationPlayState: paused ? "paused" : undefined,
                  }}
                >
                  <div className="flex shrink-0 items-center gap-2 pr-2">
                    {marqueeItems.map((item) => renderMarqueeCard(item, "a"))}
                  </div>
                  <div className="rp-marquee-dup flex shrink-0 items-center gap-2 pr-2" aria-hidden="true">
                    {marqueeItems.map((item) => renderMarqueeCard(item, "b"))}
                  </div>
                </div>
              ) : (
                <div className="flex h-[44px] items-center justify-between px-2 text-[11px] text-slate-400">
                  <span>当前筛选下暂无高稳候选，可前往调价监控或放宽筛选</span>
                  <Link href="/changes" className="text-blue-600 hover:underline dark:text-blue-400">
                    调价监控 ↗
                  </Link>
                </div>
              )
            ) : (
              <div className="flex items-center gap-2 overflow-hidden animate-pulse">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-[44px] w-[220px] shrink-0 rounded-lg border border-slate-200/70 bg-slate-100/70 dark:border-slate-800 dark:bg-slate-800/50"
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
