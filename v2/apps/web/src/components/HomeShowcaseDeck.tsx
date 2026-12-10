import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  ArrowUpRight,
  Check,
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
  formatRelativeTime,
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
    badge: "自营主力",
    title: "Agentied API · DeepSeek 主营按量中转",
    subtitle: "主推 DeepSeek 按量计费 · 全站 1:1 人民币透明直算，覆盖 GPT Pro、图片通用与视频多模型矩阵",
    targetUrl: "https://agentied.top/",
    stationDomain: "agentied.top",
    promoCode: null,
    ctaLabel: "访问 Agentied",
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
    badge: "自营推荐",
    title: "Odys API · 30天 100% 在线 · 0.6s 极速响应",
    subtitle: "稳定低延迟 API 聚合通道，覆盖 DeepSeek / GPT 等 43 款主流模型，按量透明直连",
    targetUrl: "https://api.odys.work/",
    stationDomain: "api.odys.work",
    promoCode: null,
    ctaLabel: "访问 Odys",
    accent: "emerald",
    priority: 20,
    isActive: true,
    startsAt: null,
    endsAt: null,
    updatedAt: "",
  },
];

type MarqueeItem = NonNullable<MarketResponse["marqueeStations"]>[number];
type DealItem = NonNullable<MarketResponse["recentDeals"]>[number];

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

function fmtCompactSec(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  const sec = ms / 1000;
  return sec < 0.05 ? "<0.1s" : `${sec.toFixed(1)}s`;
}

function SpotlightAdCard({ slot }: { slot: AdSlotItem }) {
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

  const ctaClasses = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${theme.cta}`;

  return (
    <div className="relative flex min-h-[104px] md:h-[108px] flex-col justify-between overflow-hidden rounded-xl border border-slate-200/85 bg-white px-3.5 py-2.5 pl-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors hover:border-slate-300/90 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700">
      <span className={`absolute inset-y-0 left-0 w-[3px] ${theme.ribbon}`} aria-hidden="true" />

      <div className="min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-semibold leading-none ${theme.badge}`}
          >
            {slot.badge || "精选推荐"}
          </span>
          <h2
            className="truncate text-[13.5px] font-semibold leading-[19px] text-slate-900 dark:text-white"
            title={slot.title}
          >
            {slot.title}
          </h2>
        </div>

        <p
          className="mt-1 line-clamp-2 text-[11.5px] leading-[15.5px] text-slate-500 dark:text-slate-400"
          title={slot.subtitle}
        >
          {slot.subtitle}
        </p>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {slot.promoCode ? (
            <button
              type="button"
              onClick={handleCopyPromo}
              title={`点击复制优惠/备注码：${slot.promoCode}`}
              className="inline-flex max-w-[148px] items-center gap-1 rounded border border-dashed border-slate-300 bg-slate-50/90 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-500"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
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
                className="truncate font-mono text-[11px] text-slate-400 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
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
                className="truncate font-mono text-[11px] text-slate-400 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
              >
                {slot.stationDomain}
              </Link>
            )
          ) : (
            <span className="text-[10.5px] text-slate-400 dark:text-slate-500">透明标示 · 人工核验</span>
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

function LiveDealsCard({ deals, isLoading }: { deals: DealItem[]; isLoading?: boolean }) {
  const top3 = deals.slice(0, 3);

  return (
    <div className="relative flex min-h-[104px] md:h-[108px] flex-col justify-between overflow-hidden rounded-xl border border-slate-200/85 bg-white px-3.5 py-2.5 pl-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
      <span className="absolute inset-y-0 left-0 w-[3px] bg-emerald-500" aria-hidden="true" />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <TrendingDown className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <h2 className="truncate text-[12.5px] font-semibold leading-tight text-slate-900 dark:text-white">
            今日降价捡漏 · 实时异动
          </h2>
        </div>
        <Link
          href="/changes"
          className="shrink-0 whitespace-nowrap text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          全部调价 ↗
        </Link>
      </div>

      <div className="mt-1 flex-1 flex flex-col justify-center space-y-[3px]">
        {top3.length > 0 ? (
          top3.map((d, idx) => {
            const pct =
              d.pctDelta != null && Number.isFinite(d.pctDelta)
                ? Math.round(d.pctDelta)
                : d.oldInCny && d.newInCny != null && d.oldInCny > 0
                  ? Math.round(((d.newInCny - d.oldInCny) / d.oldInCny) * 100)
                  : null;
            const href = d.siteToken
              ? `/s/${encodeURIComponent(d.siteToken)}`
              : d.stationDomain
                ? `/site/${encodeURIComponent(d.stationDomain)}`
                : "/changes";
            const priceTip = [
              `${d.stationName || d.stationDomain} · ${d.modelName || d.modelSlug}`,
              d.oldInCny != null && d.newInCny != null
                ? `输入价 ${fmtMoney(d.oldInCny)} → ${fmtMoney(d.newInCny)}`
                : "",
              d.occurredAt ? formatRelativeTime(d.occurredAt) : "",
            ]
              .filter(Boolean)
              .join(" · ");

            return (
              <Link
                key={`${d.siteToken || d.stationDomain}-${d.modelSlug}-${idx}`}
                href={href}
                title={priceTip}
                className="group flex items-center justify-between gap-2 rounded px-1.5 py-[2px] -mx-1.5 text-[11.5px] leading-[17px] transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70"
              >
                <div className="flex items-center gap-1 min-w-0">
                  <span className="max-w-[92px] truncate font-medium text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                    {d.stationName || d.stationDomain}
                  </span>
                  <span className="shrink-0 text-slate-300 dark:text-slate-600">·</span>
                  <span className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {d.modelName || d.modelSlug}
                  </span>
                </div>
                <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-[1px] text-[10.5px] font-semibold text-emerald-700 tnum dark:bg-emerald-950/60 dark:text-emerald-300">
                  {pct != null ? (pct < 0 ? `${pct}%` : `-${Math.abs(pct)}%`) : "降价"}
                </span>
              </Link>
            );
          })
        ) : isLoading ? (
          <div className="space-y-1.5 animate-pulse">
            <div className="h-3.5 w-full rounded bg-slate-100 dark:bg-slate-800" />
            <div className="h-3.5 w-5/6 rounded bg-slate-100 dark:bg-slate-800" />
            <div className="h-3.5 w-4/6 rounded bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : (
          <Link
            href="/changes"
            className="flex items-center justify-between rounded-lg bg-slate-50/80 px-2.5 py-2 text-[11.5px] text-slate-500 transition-colors hover:bg-emerald-50/60 hover:text-emerald-700 dark:bg-slate-800/60 dark:text-slate-400 dark:hover:text-emerald-300"
          >
            <span>24 小时巡检全网调价异动，查看近期降价与新上模型</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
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
    const merged = [...live];
    for (const fb of FALLBACK_SPOTLIGHT_ADS) {
      if (merged.length >= 2) break;
      merged.push(fb);
    }
    return merged;
  }, [activeSlots]);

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
        className={`flex h-[64px] w-[236px] shrink-0 cursor-pointer flex-col justify-between rounded-lg border px-2.5 py-1.5 transition-all duration-150 hover:-translate-y-0.5 hover:border-blue-300 hover:bg-white hover:shadow-xs dark:hover:border-blue-700 dark:hover:bg-slate-900 ${
          isFeatured
            ? "border-amber-300/80 bg-amber-50/40 dark:border-amber-800/70 dark:bg-amber-950/20"
            : "border-slate-200/85 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/60"
        }`}
      >
        {/* Top Row: Monogram(22px) + Name + Rating */}
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[10.5px] font-semibold ring-1 select-none ${
              MONOGRAM_TONE[rating.tone] || MONOGRAM_TONE.normal
            }`}
          >
            {stationMonogram(item.name, item.domain)}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold leading-tight text-slate-900 dark:text-slate-100">
            {item.name || item.domain}
          </span>
          {isFeatured && (
            <span className="inline-flex shrink-0 items-center rounded bg-amber-100 px-1 py-[1px] text-[9.5px] font-semibold leading-none text-amber-800 dark:bg-amber-900/70 dark:text-amber-200">
              精选
            </span>
          )}
          <span
            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1 py-[2px] text-[10px] font-medium leading-none tnum ${
              RATING_PILL_TONE[rating.tone] || RATING_PILL_TONE.normal
            }`}
          >
            {rating.badgeText}
          </span>
        </div>

        {/* Bottom Row: Price (savings) + Uptime/Speed + Tiny Open Window */}
        <div className="flex items-center justify-between gap-1.5 tnum">
          <div className="flex items-baseline gap-1 min-w-0 truncate">
            {isFree ? (
              <span className="text-[11.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                ¥0 免费
              </span>
            ) : item.monthlyCny != null ? (
              <>
                <span className="text-[11.5px] font-semibold text-rose-600 dark:text-rose-400">
                  月估 {fmtMoney(item.monthlyCny)}
                </span>
                {cappedSav != null && (
                  <span className="text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                    (省{cappedSav}%)
                  </span>
                )}
              </>
            ) : (
              <span className="text-[11px] text-slate-400">{item.modelCount} 款模型</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="whitespace-nowrap text-[10.5px] text-slate-500 dark:text-slate-400">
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
              className="inline-flex h-5 w-5 items-center justify-center rounded bg-blue-50/90 text-blue-600 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white"
            >
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section className="space-y-2.5" aria-label="精选推荐与实时高稳滚动">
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

      {/* Layer 1: 2 Spotlight Slots + 1 Live Price-Drop Card */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {heroAds.map((slot) => (
          <SpotlightAdCard key={slot.id} slot={slot} />
        ))}
        <LiveDealsCard deals={recentDeals ?? []} isLoading={isLoading} />
      </div>

      {/* Calm Value-Driven Navigation Strip (replaces aggressive ad-sales teasers) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/75 bg-slate-50/75 px-3 py-1.5 text-[11.5px] dark:border-slate-800 dark:bg-slate-900/60">
        <span className="text-slate-500 dark:text-slate-400">
          全站比价免登录自由浏览 · 自营与第三方共享同一套排序标尺
        </span>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/community"
            className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-blue-600 transition-colors hover:underline dark:text-blue-400"
          >
            <span>实测广场</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </Link>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <Link
            href="/api"
            className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-blue-600 transition-colors hover:underline dark:text-blue-400"
          >
            <span>自营 API</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </Link>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <Link
            href="/business"
            className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-indigo-600 transition-colors hover:underline dark:text-indigo-400"
          >
            <span>企业采购与开票</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </Link>
        </div>
      </div>

      {/* Layer 2: Smooth Infinite Rolling Multi-Station Marquee (~88px total) */}
      <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-slate-800 dark:bg-slate-900">
        {/* Compact 24px Header */}
        <div className="flex h-6 items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="relative flex h-2 w-2 shrink-0">
              <span
                className={`absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 ${
                  paused ? "" : "animate-ping"
                }`}
              />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            <span className="whitespace-nowrap text-[12px] font-semibold text-slate-800 dark:text-slate-100">
              实时高稳精选滚动
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 truncate rounded bg-blue-50 px-1.5 py-[1px] text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              <Sparkles className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate max-w-[160px]">{modelDisplayName}</span>
            </span>
            {marqueeItems.length > 0 && (
              <span className="hidden md:inline text-[11px] text-slate-400 tnum">
                {marqueeItems.length} 家高稳候选 · 悬停暂停
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-pressed={paused}
            >
              {paused ? (
                <>
                  <Play className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                  <span>继续滚动</span>
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3 text-slate-500 dark:text-slate-400" />
                  <span>暂停滚动</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleOpenTop4}
              disabled={marqueeItems.length === 0}
              title="一键在站内四分屏同时打开前 4 家高稳站点试水"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-200/70 transition-colors hover:bg-blue-600 hover:text-white disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800 dark:hover:bg-blue-600 dark:hover:text-white"
            >
              <LayoutGrid className="h-3 w-3 shrink-0" />
              <span>4 窗同屏试水</span>
            </button>
          </div>
        </div>

        {/* Seamless Infinite Scrolling Track */}
        <div className="rp-marquee-viewport group relative mt-1 overflow-hidden py-0.5">
          <div
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-5 bg-gradient-to-r from-white to-transparent dark:from-slate-900"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-5 bg-gradient-to-l from-white to-transparent dark:from-slate-900"
            aria-hidden="true"
          />

          {marqueeItems.length > 0 ? (
            <div
              className="rp-marquee-track flex w-max items-center group-hover:[animation-play-state:paused]"
              style={{
                animation: `rp-marquee-scroll ${durationSec}s linear infinite`,
                animationPlayState: paused ? "paused" : undefined,
              }}
            >
              <div className="flex shrink-0 items-center gap-2.5 pr-2.5">
                {marqueeItems.map((item) => renderMarqueeCard(item, "a"))}
              </div>
              <div className="rp-marquee-dup flex shrink-0 items-center gap-2.5 pr-2.5" aria-hidden="true">
                {marqueeItems.map((item) => renderMarqueeCard(item, "b"))}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 overflow-hidden animate-pulse">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-[64px] w-[236px] shrink-0 rounded-lg border border-slate-200/70 bg-slate-100/70 dark:border-slate-800 dark:bg-slate-800/50"
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
