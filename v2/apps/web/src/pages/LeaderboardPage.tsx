import { V3WorkspaceFrame, V3PageHeader, V3Toolbar, V3SegmentedControl, V3KpiStrip, V3EmptyState } from "../components/V3Primitives";
import { StabilityMeter } from "../components/StabilityMeter";
import { ScoreRingGauge, SevenDimSparkBars, SevenGateBar } from "../components/MarketDataVisuals";
import { Fragment, useEffect, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  Flame,
  Grid2x2,
  Info,
  KeyRound,
  MessageSquare,
  MessageSquarePlus,
  Radio,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  X,
} from "lucide-react";
import {
  fmtMoney,
  fmtRank,
  fmtSecZh,
  formatRelativeTime,
  stationMonogram,
  type ChannelTagId,
} from "@relay/shared";
import {
  ApiError,
  fetchLeaderboard,
  getCachedReveal,
  isMaskedDomain,
  type LeaderboardQuote,
  type LeaderboardRow,
} from "../lib/api";
import {
  PARTNER_TIER_FILTER_LABEL,
  PARTNER_TIER_STYLE,
  PARTNER_TIER_ZERO_WEIGHT_NOTE,
  partnerTierAccentCellClass,
  partnerTierRowClass,
  resolvePartnerTier,
  type PartnerTier,
} from "../lib/partnerTier";
import { appStore, useAppStore } from "../lib/store";
import { ChannelFilterBar, ChannelTagBadges } from "../components/ChannelTagBadges";
import { PartnerTierBadge } from "../components/PartnerTierBadge";
import { PriceShieldBanner } from "../components/PriceShieldBanner";
import { ReviewDrawer } from "../components/ReviewDrawer";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { usePageSeo } from "../lib/usePageSeo";
import { getUnifiedRating } from "../components/StationIdentity";
import { fmtSiteWeekTokens, SITE_WEEK_TOKENS_TIP, StationZeroOpenDossier } from "../components/StationZeroOpenDossier";
import {
  ParrotEvidenceDrawer,
  MiniBenchStatusStrip,
  fmtBenchRatioX,
  fmtBenchRatioRange,
  fmtBenchLatency,
  fmtBenchPct,
  type ParrotDrawerTarget,
} from "../components/ParrotEvidenceDrawer";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

type LeaderboardTier = "priced" | "verified" | "gateway" | "flagged";
type SortDir = "asc" | "desc";
type RowDensity = "compact" | "comfortable";

const VALID_TIERS: readonly LeaderboardTier[] = ["priced", "verified", "gateway", "flagged"];

const LB_DEFAULT_DIR: Record<string, SortDir> = {
  recommend: "desc",
  scale: "asc",
  claude: "asc",
  gpt: "asc",
  deepseek: "asc",
  cache: "desc",
  models: "desc",
  verified: "desc",
};

function parseTierFromSearch(searchStr: string): LeaderboardTier {
  const sp = new URLSearchParams(searchStr);
  const raw = (sp.get("tier") || "").trim().toLowerCase() as LeaderboardTier;
  return VALID_TIERS.includes(raw) ? raw : "priced";
}

function useDebouncedValue<T>(value: T, delayMs = 240): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

function cleanNumParam(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return "";
  return trimmed;
}

function LbSortBtn({
  field,
  label,
  activeSort,
  activeDir,
  onSelect,
  title,
}: {
  field: string;
  label: string;
  activeSort: string;
  activeDir: SortDir;
  onSelect: (field: string) => void;
  title?: string;
}) {
  const isActive = activeSort === field;
  return (
    <button
      type="button"
      onClick={() => onSelect(field)}
      title={title || `按${label}${isActive ? (activeDir === "asc" ? "（升序，点击切降序）" : "（降序，点击切升序）") : "排序"}`}
      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[12px] font-medium transition-colors ${
        isActive
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      }`}
    >
      <span>{label}</span>
      <span className={`text-[10.5px] leading-none ${isActive ? "text-blue-600 dark:text-blue-300" : "text-slate-300 dark:text-slate-600"}`}>
        {isActive ? (activeDir === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}

function FlagshipPriceStack({
  row,
  mode,
  tier,
  compact = true,
}: {
  row: LeaderboardRow;
  mode: "month" | "token";
  tier: LeaderboardTier;
  compact?: boolean;
}) {
  if (tier === "gateway" && !row.claude && !row.gpt && !row.deepseek) {
    const gs = row.dossier?.groupSummary ?? [];
    const totalGroups = Math.max(row.groupCount || 0, gs.length);
    if (gs.length > 0) {
      const shown = gs.slice(0, compact ? 3 : 4);
      const extraCnt = Math.max(0, totalGroups - shown.length);
      const platSet: string[] = [];
      for (const g of gs) {
        const first = (g.desc || "").split("·")[0]?.trim();
        if (first && /^(Claude|GPT\/OpenAI|Gemini|DeepSeek|Grok|Qwen|GLM|MiniMax|Kimi)$/i.test(first) && !platSet.includes(first)) {
          platSet.push(first);
        }
      }
      const tp = row.topupPrice;
      return (
        <div className="space-y-1 text-[11.5px] leading-tight tnum">
          <div className="flex flex-wrap items-center gap-1">
            {shown.map((g) => (
              <span
                key={g.group}
                title={g.desc ? `${g.group} · ${g.desc}` : g.group}
                className="inline-flex max-w-[138px] items-center gap-1 rounded bg-slate-100/95 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <span className="truncate">{g.group}</span>
                {g.ratio != null && (
                  <span className="shrink-0 font-mono font-semibold text-cyan-700 dark:text-cyan-400">
                    ×{Number(g.ratio.toFixed(g.ratio < 1 ? 2 : 1))}
                  </span>
                )}
              </span>
            ))}
            {extraCnt > 0 && (
              <span className="text-[10.5px] font-medium text-slate-400">+{extraCnt}组</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-slate-400">
            {platSet.length > 0 && (
              <span className="font-medium text-slate-500 dark:text-slate-300">
                {platSet.slice(0, 4).join(" · ")}
              </span>
            )}
            {tp != null && tp > 0 && (
              <span className="font-mono text-slate-500 dark:text-slate-300">
                ¥{Number(tp.toFixed(tp < 1 ? 2 : 1))}=$1
              </span>
            )}
            <span>实采倍率 · 基准价以站内为准</span>
          </div>
        </div>
      );
    }
    if (compact) {
      return (
        <div className="space-y-0.5 text-[11.5px] leading-tight">
          <div className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            未公开标准价目接口
          </div>
          <div className="truncate text-[11px] text-slate-400">存活网关 · 需登录控制台查价</div>
        </div>
      );
    }
    return (
      <div className="space-y-1 text-[12px]">
        <div className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          未公开标准价目接口
        </div>
        <div className="text-[11.5px] text-slate-400">
          已探测为存活网关，可能需登录后在控制台查看实时价格
        </div>
      </div>
    );
  }

  const items: Array<{ tag: string; shortTag: string; q: LeaderboardQuote | null }> = [
    { tag: "Claude", shortTag: "C", q: row.claude },
    { tag: "GPT", shortTag: "G", q: row.gpt },
    { tag: "DeepSeek", shortTag: "DS", q: row.deepseek },
  ];
  const tp = row.topupPrice;
  const lb = row.liveBench;
  const fxSummary = lb?.fxTxt || (tp != null ? `折算 ¥${Number(tp.toFixed(2))}≈$1` : "折算未公开");

  const isUltraLow = (row.claude != null && row.claude.mon < 8) || (row.gpt != null && row.gpt.mon < 5);

  if (compact) {
    return (
      <div className="tnum">
        <div className="grid grid-cols-3 gap-1.5 text-[12px] leading-tight">
          {items.map(({ tag, shortTag, q }) => (
            <div
              key={tag}
              className="flex items-baseline gap-1 whitespace-nowrap"
              title={
                q
                  ? `${tag} 输入 ${fmtMoney(q.inCny)} / 输出 ${fmtMoney(q.outCny)}（每百万 Token）`
                  : `${tag} 暂无公开报价`
              }
            >
              <span className="rounded bg-slate-100 px-1 py-0.2 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {shortTag}
              </span>
              {q ? (
                <span className="text-[11.5px] font-semibold font-mono text-slate-900 dark:text-white">
                  {fmtMoney(q.inCny)}
                  <span className="font-normal text-slate-400">/{fmtMoney(q.outCny)}</span>
                </span>
              ) : (
                <span className="text-[11.5px] text-slate-300 dark:text-slate-700">—</span>
              )}
            </div>
          ))}
        </div>
        {(lb?.gpt || lb?.claude) && (
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px] leading-tight">
            <span className="rounded bg-emerald-50 px-1 py-0.2 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              优选
            </span>
            {lb.gpt && (
              <span
                className="inline-flex items-center gap-0.5 font-mono text-slate-700 dark:text-slate-200"
                title={`GPT 代表分组：${lb.gpt.prefG}（区间 ${fmtBenchRatioRange(lb.gpt)}）`}
              >
                G <strong className="text-emerald-700 dark:text-emerald-400">{fmtBenchRatioX(lb.gpt.prefR)}</strong>
                <span className="max-w-[66px] truncate font-sans text-slate-400">{lb.gpt.prefG}</span>
              </span>
            )}
            {lb.gpt && lb.claude && <span className="text-slate-300 dark:text-slate-700">·</span>}
            {lb.claude && (
              <span
                className="inline-flex items-center gap-0.5 font-mono text-slate-700 dark:text-slate-200"
                title={`Claude 代表分组：${lb.claude.prefG}（区间 ${fmtBenchRatioRange(lb.claude)}）`}
              >
                C <strong className="text-emerald-700 dark:text-emerald-400">{fmtBenchRatioX(lb.claude.prefR)}</strong>
                <span className="max-w-[66px] truncate font-sans text-slate-400">{lb.claude.prefG}</span>
              </span>
            )}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] leading-tight">
          <span className="font-mono text-slate-500 dark:text-slate-400">{fxSummary}</span>
          {lb?.lowR != null ? (
            <span
              className="rounded bg-slate-100 px-1 py-0.2 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              title="检出逆向、福利或超低特惠渠道，未纳入主力优选排序"
            >
              待核低价 {fmtBenchRatioX(lb.lowR)}·不排
            </span>
          ) : isUltraLow ? (
            <span
              className="rounded bg-amber-50 px-1 py-0.2 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
              title="显著低于官网常规价，可能为特惠或非常规渠道，建议先 0 元或小额核对"
            >
              超低价·核对分组
            </span>
          ) : row.hasCaveatGroups ? (
            <span
              className="rounded bg-amber-50 px-1 py-0.2 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
              title="该站同时含低价特惠或非常规渠道，下单前请核对所选分组"
            >
              留意低价渠道
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1 tnum">
      {items.map(({ tag, q }) => (
        <div key={tag} className="flex items-baseline justify-between gap-2.5 text-[13px] leading-[1.45]">
          <span className="w-[62px] shrink-0 text-[12px] font-medium text-slate-500 dark:text-slate-400">{tag}</span>
          {q ? (
            <span className="font-semibold font-mono text-slate-900 dark:text-white">
              {fmtMoney(q.inCny)}
              <span className="text-[11.5px] font-normal text-slate-400"> / {fmtMoney(q.outCny)}</span>
            </span>
          ) : (
            <span className="text-[12px] text-slate-300 dark:text-slate-700">—</span>
          )}
        </div>
      ))}
      {(lb?.gpt || lb?.claude) && (
        <div className="space-y-0.5 border-t border-slate-100 pt-1.5 text-[11px] dark:border-slate-800/80">
          {lb.gpt && (
            <div className="flex items-center justify-between gap-1">
              <span className="text-slate-500">优选 GPT · {lb.gpt.prefG}</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {fmtBenchRatioX(lb.gpt.prefR)} <span className="font-normal text-slate-400">({fmtBenchRatioRange(lb.gpt)})</span>
              </span>
            </div>
          )}
          {lb.claude && (
            <div className="flex items-center justify-between gap-1">
              <span className="text-slate-500">优选 Claude · {lb.claude.prefG}</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {fmtBenchRatioX(lb.claude.prefR)}{" "}
                <span className="font-normal text-slate-400">({fmtBenchRatioRange(lb.claude)})</span>
              </span>
            </div>
          )}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-1.5 text-[11.5px] dark:border-slate-800/80">
        <span className="font-mono text-slate-500 dark:text-slate-400">{fxSummary}</span>
        {lb?.lowR != null ? (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            待核验低价 {fmtBenchRatioX(lb.lowR)} · 不参与排序
          </span>
        ) : isUltraLow ? (
          <span
            className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            title="显著低于官网常规价，可能为特惠或非常规渠道，建议先 0 元或小额核对"
          >
            超低价·核对分组
          </span>
        ) : row.hasCaveatGroups ? (
          <span
            className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            title="该站同时含低价特惠或非常规渠道，下单前请核对所选分组"
          >
            留意低价渠道
          </span>
        ) : null}
      </div>
    </div>
  );
}

function UnifiedRatingCell({
  row,
  tier,
  onInspect,
  onInspectParrot,
  compact = true,
}: {
  row: LeaderboardRow;
  tier: LeaderboardTier;
  onInspect: (r: LeaderboardRow) => void;
  onInspectParrot?: (r: LeaderboardRow) => void;
  compact?: boolean;
}) {
  if (tier === "gateway") {
    const grpCnt = Math.max(row.groupCount || 0, row.dossier?.groupSummary?.length ?? 0);
    if (grpCnt > 0) {
      return (
        <button
          type="button"
          onClick={() => onInspect(row)}
          title="已采录站内分组倍率与平台清单，不含单模型报价（点击查看公开信号）"
          className={`group rounded-lg text-left transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800/70 ${
            compact ? "inline-flex items-center gap-1.5 px-1.5 py-0.5" : "flex flex-col items-start gap-1 px-2 py-1"
          }`}
        >
          <span className="inline-flex items-center gap-1 rounded-md bg-cyan-50 px-1.5 py-0.5 text-[11px] font-semibold text-cyan-800 ring-1 ring-cyan-200/80 dark:bg-cyan-950/60 dark:text-cyan-300 dark:ring-cyan-800/70">
            <Radio className="h-3 w-3 text-cyan-500" /> 已采 {grpCnt} 组
          </span>
          <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-400 group-hover:text-blue-500">
            分组倍率 <Info className="h-3 w-3" />
          </span>
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onInspect(row)}
        title="已探测为存活网关但暂未抓取到公开价目（点击查看巡检信号）"
        className={`group rounded-lg text-left transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800/70 ${
          compact ? "inline-flex items-center gap-1.5 px-1.5 py-0.5" : "flex flex-col items-start gap-1 px-2 py-1"
        }`}
      >
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
          <Radio className="h-3 w-3 text-emerald-500" /> 存活网关
        </span>
        <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-400 group-hover:text-blue-500">
          待验价 <Info className="h-3 w-3" />
        </span>
      </button>
    );
  }

  if (tier === "flagged") {
    return (
      <button
        type="button"
        onClick={() => onInspect(row)}
        title="该站已被风险隔离，点击查看 7 项公开信号"
        className={`group rounded-lg text-left transition-colors hover:bg-rose-50/70 dark:hover:bg-rose-950/30 ${
          compact ? "inline-flex items-center gap-1.5 px-1.5 py-0.5" : "flex flex-col items-start gap-1 px-2 py-1"
        }`}
      >
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 text-[11.5px] font-semibold text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900">
          <ShieldAlert className="h-3 w-3" /> 风险隔离
        </span>
        <span className="text-[11px] text-slate-400">依据 ▸</span>
      </button>
    );
  }

  const ur = getUnifiedRating(row.score, row.verifLevel, row.grade);
  const p = row.liveBench?.probe;
  const hasParrot = Boolean(p?.pGpt || p?.pClaude || p?.pDs);
  return (
    <div className="space-y-1">
      <button type="button" onClick={() => onInspect(row)} title={ur.tooltip} className="inline-flex items-center gap-1.5 text-xs">
        <SevenGateBar passport={row.passport} showLabel={false} />
        <ScoreRingGauge score={row.score} isWarn={ur.tone === "warn"} /> {ur.label}
      </button>
      {hasParrot && onInspectParrot && (
        <div>
          <button
            type="button"
            onClick={() => onInspectParrot(row)}
            title="点击查看 12 轮模型指纹·鹦鹉测试逐轮采样回执"
            className="inline-flex items-center gap-1 rounded bg-emerald-50/80 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:bg-emerald-950/55 dark:text-emerald-300"
          >
            <span>鹦鹉测试</span>
            {p?.pGpt && (
              <span className="font-mono font-semibold">
                G {p.pGpt.pass}/{p.pGpt.tot}
              </span>
            )}
            {p?.pGpt && p?.pClaude && <span className="text-emerald-400">·</span>}
            {p?.pClaude && (
              <span className="font-mono font-semibold">
                C {p.pClaude.pass}/{p.pClaude.tot}
              </span>
            )}
            {(!p?.pGpt || !p?.pClaude) && p?.pDs && (
              <>
                {(p?.pGpt || p?.pClaude) && <span className="text-emerald-400">·</span>}
                <span className="font-mono font-semibold">
                  DS {p.pDs.pass}/{p.pDs.tot}
                </span>
              </>
            )}
            <ChevronRight className="h-3 w-3 shrink-0" />
          </button>
        </div>
      )}
    </div>
  );
}

function StabilityCell({
  row,
  onInspectParrot,
  compact = true,
}: {
  row: LeaderboardRow;
  onInspectParrot?: (r: LeaderboardRow) => void;
  compact?: boolean;
}) {
  const p = row.liveBench?.probe;
  if (p) {
    return (
      <div className="space-y-1 text-[11.5px] leading-tight tnum">
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="font-semibold text-slate-900 dark:text-white">
            7日 {fmtBenchPct(p.sr7d)}% · {p.n7d}次
          </span>
          <span className="rounded bg-emerald-50 px-1 py-0.2 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300">
            本站实测
          </span>
        </div>
        <div
          onClick={onInspectParrot ? () => onInspectParrot(row) : undefined}
          className={onInspectParrot ? "cursor-pointer" : undefined}
          title="18 格时序流式连通记录（点击查看逐轮回执）"
        >
          <MiniBenchStatusStrip bars={p.bars} totalSlots={18} mode="heartbeat" barClassName="h-3 w-[3.5px]" />
        </div>
        <div className="flex items-center gap-1 whitespace-nowrap text-[10.5px] text-slate-500 dark:text-slate-400">
          <span>
            首字 {fmtBenchLatency(p.ttftLast)} · 均{fmtBenchLatency(p.ttftAvg)}
          </span>
          {p.tps != null && <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{p.tps} TPS</span>}
          {p.hhmm && <span className="font-mono text-slate-400">{p.hhmm}</span>}
        </div>
      </div>
    );
  }
  return (
    <StabilityMeter
      compact={compact}
      uptime30d={row.uptime30d}
      medianMs={row.medianMs}
      verifLevel={row.verifLevel}
      verifTtftMs={row.verifTtftMs}
      verifTps={row.verifTps}
      hbStrip={row.hbStrip || ""}
    />
  );
}
function CacheRateCell({
  row,
  tier,
  compact = true,
}: {
  row: LeaderboardRow;
  tier: LeaderboardTier;
  compact?: boolean;
}) {
  const p = row.liveBench?.probe;
  if (p) {
    return (
      <div className="space-y-1 text-[11px] leading-tight tnum">
        <div>
          {p.cacheGpt != null ? (
            <span
              className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title="双轮同前缀（~1,750 Token）第 2 轮实测缓存命中率"
            >
              GPT {p.cacheGpt.toFixed(1)}%
            </span>
          ) : p.cacheDs != null && p.cacheClaude != null ? (
            <span
              className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title="DeepSeek 双轮同前缀第 2 轮实测缓存命中率"
            >
              DS {p.cacheDs.toFixed(1)}%
            </span>
          ) : (
            <span className="inline-flex items-center rounded bg-slate-100/90 px-1.5 py-0.5 text-slate-400 dark:bg-slate-800/80 dark:text-slate-500">
              GPT 样本不足
            </span>
          )}
        </div>
        <div>
          {p.cacheClaude != null ? (
            <span
              className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title="双轮同前缀（~2,350 Token）第 2 轮实测缓存命中率"
            >
              Claude {p.cacheClaude.toFixed(1)}%
            </span>
          ) : p.cacheDs != null ? (
            <span
              className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              title="DeepSeek 双轮同前缀第 2 轮实测缓存命中率"
            >
              DS {p.cacheDs.toFixed(1)}%
            </span>
          ) : (
            <span className="inline-flex items-center rounded bg-slate-100/90 px-1.5 py-0.5 text-slate-400 dark:bg-slate-800/80 dark:text-slate-500">
              Claude 样本不足
            </span>
          )}
        </div>
      </div>
    );
  }
  if (tier === "gateway" && row.verifCacheRate == null && !row.cacheCoverage) {
    return (
      <div className={`${compact ? "text-[11.5px] leading-tight" : "text-[12px]"} text-slate-400`}>
        <div>待验价</div>
        {!compact && <div className="mt-0.5 text-[11px] text-slate-300 dark:text-slate-600">未公开价目</div>}
      </div>
    );
  }
  if (row.verifCacheRate != null) {
    const pct = Math.min(100, Math.max(0, Math.round(row.verifCacheRate * 100)));
    return (
      <div
        className={`${compact ? "w-full max-w-28" : "w-full max-w-28"} tnum`}
        title="真实多轮对话实测出的缓存命中率：长对话和写代码时重复上下文能省一大笔"
      >
        <div
          className={`flex items-center justify-between font-semibold text-emerald-700 dark:text-emerald-400 ${
            compact ? "text-[12px] leading-tight" : "text-[13px]"
          }`}
        >
          <span>实测省钱</span>
          <span>{pct}%</span>
        </div>
        <div
          className={`${compact ? "mt-1 h-1" : "mt-1.5 h-1.5"} w-full overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-950`}
        >
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
        {!compact && <div className="mt-1 text-[11.5px] text-emerald-600/80 dark:text-emerald-400/80">长对话实测命中</div>}
      </div>
    );
  }
  const cov = row.cacheCoverage;
  if (cov != null && cov > 0) {
    const pct = Math.min(100, Math.max(0, Math.round(cov)));
    return (
      <div
        className={`${compact ? "w-full max-w-28" : "w-full max-w-28"} tnum`}
        title={`该站公开价目中 ${pct}% 的常规模型标明了长对话缓存折扣价（暂未人工对话实测）`}
      >
        <div
          className={`flex items-center justify-between font-medium text-slate-700 dark:text-slate-200 ${
            compact ? "text-[12px] leading-tight" : "text-[13px]"
          }`}
        >
          <span>支持折扣</span>
          <span>{pct}%</span>
        </div>
        <div
          className={`${compact ? "mt-1 h-1" : "mt-1.5 h-1.5"} w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800`}
        >
          <div
            className={`h-full rounded-full ${pct >= 80 ? "bg-blue-500" : "bg-slate-400"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        {!compact && <div className="mt-1 text-[11.5px] text-slate-400">标明缓存折扣</div>}
      </div>
    );
  }
  return (
    <div
      className={`${compact ? "text-[11.5px] leading-tight" : "text-[12.5px]"} text-slate-400`}
      title="该站公开价目未标明长对话缓存折扣"
    >
      <div>未标明</div>
      {!compact && <div className="mt-1 text-[11.5px] text-slate-300 dark:text-slate-600">无缓存折扣说明</div>}
    </div>
  );
}

function ScaleRankCell({ row, compact = true }: { row: LeaderboardRow; compact?: boolean }) {
  const rank = row.trafficRank;
  const weekTokInfo = fmtSiteWeekTokens(row.weekTokens);
  const weekly = weekTokInfo && !weekTokInfo.outlier ? weekTokInfo.text : null;
  const weeklyTip = weekly ? `站称周用 ${weekly}（${SITE_WEEK_TOKENS_TIP}，不参与人气排序）` : "";
  const usage =
    !compact && weekly ? (
      <span className="whitespace-nowrap text-[11px] text-slate-500 tnum dark:text-slate-400" title={weeklyTip}>
        站称周用 {weekly}
      </span>
    ) : null;
  if (rank != null && rank > 0) {
    const isHot = rank <= 200_000;
    const label = rank <= 50_000 ? "超热门大站" : rank <= 200_000 ? "热门大站" : "常用人气站";
    return (
      <div
        className="tnum"
        title={`全球独立访问热度排名 #${rank.toLocaleString()}（${fmtRank(rank)}），不代表站内调用量${weeklyTip ? `；${weeklyTip}` : ""}`}
      >
        <div
          className={`inline-flex items-center gap-1 font-semibold ${
            compact ? "text-[12.5px] leading-tight" : "text-[13.5px]"
          } ${isHot ? "text-indigo-600 dark:text-indigo-400" : "text-slate-800 dark:text-slate-200"}`}
        >
          {isHot && <Flame className="h-3.5 w-3.5 text-orange-500" />}
          <span>{label}</span>
        </div>
        <div className={compact ? "mt-0.5 text-[11px] leading-tight text-slate-400" : "mt-1 text-[11.5px] text-slate-400"}>
          {usage ?? "全网人气靠前"}
        </div>
      </div>
    );
  }
  return usage ?? (
    <span className="text-[11px] text-slate-400" title={weeklyTip || undefined}>
      —
    </span>
  );
}
function isPageRestricted(error: unknown): boolean {
  return error instanceof ApiError &&
    (error.status === 401 || error.code === "auth_required" || error.code === "pagination_limit");
}

function LeaderboardPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <V3EmptyState title="登录后可继续翻页" action={<>
        <button
          type="button"
          onClick={onResetPage}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页
        </button>
        <button
          type="button"
          onClick={() => appStore.setAuthModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
        >
          免费登录解锁全库
        </button>
    </>} />
  );
}

export function LeaderboardPage() {
  usePageSeo({
    title: "AI API 中转站稳定性与可达率排行榜 · 30 天实测 | 中转雷达",
    description:
      "结合近 30 天只读探活在线率、可达率与首字延迟等公开信号，对 Claude、GPT、DeepSeek 等 AI API 中转站横向排序，并区分已验证、未实测与过期样本；评分不接受付费改分。",
    canonicalPath: "/stations",
  });
  const { compare, workspaceTabs, authToken, siteTokenMap, unfilteredMode } = useAppStore();
  const [, setLocation] = useLocation();
  const searchStr = useSearch();

  const [tier, setTier] = useState<LeaderboardTier>(() => parseTierFromSearch(searchStr));
  const [sort, setSort] = useState("recommend");
  const [dir, setDir] = useState<SortDir>("desc");
  const [pmode] = useState<"token">("token");
  const [density, setDensity] = useState<RowDensity>("compact");
  const isCompact = density === "compact";

  // Multi-model price ceiling filters
  const [maxClaude, setMaxClaude] = useState("");
  const [maxGpt, setMaxGpt] = useState("");
  const [maxDs, setMaxDs] = useState("");
  const [maxTopup, setMaxTopup] = useState("");

  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [onlyCache, setOnlyCache] = useState(false);
  const [includeChannels, setIncludeChannels] = useState<ChannelTagId[]>([]);
  const [excludeChannels, setExcludeChannels] = useState<ChannelTagId[]>([]);
  const [onlyCheckin, setOnlyCheckin] = useState(false);
  const [onlyOauth, setOnlyOauth] = useState(false);
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  const [reviewTarget, setReviewTarget] = useState<{ domain: string; name: string } | null>(null);
  const [inspectRow, setInspectRow] = useState<LeaderboardRow | null>(null);
  const [parrotTarget, setParrotTarget] = useState<ParrotDrawerTarget | null>(null);
  const [localReviewDelta, setLocalReviewDelta] = useState<Record<string, { countAdd: number; sumAdd: number }>>({});
  const openParrot = (r: LeaderboardRow) => {
    if (r.liveBench?.probe) {
      setParrotTarget({
        name: r.name,
        domain: r.domain,
        domainMasked: r.domainMasked,
        siteToken: r.siteToken,
        liveBench: r.liveBench,
      });
    }
  };

  // Sync tier cleanly if URL search changes (e.g., navigating from `/` corpus strip `?tier=gateway`)
  useEffect(() => {
    const next = parseTierFromSearch(searchStr);
    setTier((prev) => {
      if (prev !== next) {
        setPage(1);
        if (next === "gateway" && ["claude", "gpt", "deepseek", "cache"].includes(sort)) {
          setSort("recommend");
          setDir("desc");
        }
      }
      return next;
    });
  }, [searchStr]);

  const dq = useDebouncedValue(q.trim(), 220);
  const dMaxClaude = useDebouncedValue(cleanNumParam(maxClaude), 260);
  const dMaxGpt = useDebouncedValue(cleanNumParam(maxGpt), 260);
  const dMaxDs = useDebouncedValue(cleanNumParam(maxDs), 260);
  const dMaxTopup = useDebouncedValue(cleanNumParam(maxTopup), 260);

  const isPriceTier = tier === "priced" || tier === "verified";

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: [
      "leaderboard",
      tier,
      sort,
      dir,
      isPriceTier ? dMaxClaude : "",
      isPriceTier ? dMaxGpt : "",
      isPriceTier ? dMaxDs : "",
      isPriceTier ? dMaxTopup : "",
      isPriceTier ? onlyVerified : false,
      isPriceTier ? onlyClean : false,
      isPriceTier ? onlyFree : false,
      isPriceTier ? onlyClaudeCode : false,
      isPriceTier ? onlyCache : false,
      includeChannels.join(","),
      excludeChannels.join(","),
      onlyCheckin,
      onlyOauth,
      dq,
      page,
      Boolean(authToken),
      unfilteredMode,
    ],
    queryFn: () =>
      fetchLeaderboard({
        tier,
        sort,
        dir,
        maxClaude: isPriceTier && dMaxClaude ? dMaxClaude : undefined,
        maxGpt: isPriceTier && dMaxGpt ? dMaxGpt : undefined,
        maxDs: isPriceTier && dMaxDs ? dMaxDs : undefined,
        maxTopup: isPriceTier && dMaxTopup ? dMaxTopup : undefined,
        onlyVerified: isPriceTier ? onlyVerified : false,
        onlyClean: isPriceTier ? onlyClean : false,
        onlyFree: isPriceTier ? onlyFree : false,
        onlyClaudeCode: isPriceTier ? onlyClaudeCode : false,
        onlyCache: isPriceTier ? onlyCache : false,
        channel: includeChannels.length > 0 ? includeChannels : undefined,
        excludeChannel: excludeChannels.length > 0 ? excludeChannels : undefined,
        onlyCheckin: onlyCheckin || undefined,
        onlyOauth: onlyOauth || undefined,
        q: dq,
        page,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: (count, err) =>
      !isPageRestricted(err) && !(err instanceof ApiError && (err.status === 403 || err.status === 429)) &&
      count < 2,
  });

  const isPaginationLimit = isError && isPageRestricted(error);

  const toggleRowCompare = (row: LeaderboardRow) => {
    const siteId = row.siteToken || row.domain;
    if (!compare.includes(siteId) && compare.includes(row.domain)) {
      appStore.toggleCompare(row.domain);
    } else {
      appStore.toggleCompare(siteId);
    }
  };

  const [partnerFilter, setPartnerFilter] = useState<Array<Exclude<PartnerTier, "standard">>>([]);
  const togglePartnerFilter = (pt: Exclude<PartnerTier, "standard">) => {
    setPartnerFilter((prev) => (prev.includes(pt) ? prev.filter((x) => x !== pt) : [...prev, pt]));
  };
  const reset = () => setPage(1);

  const selectTier = (nextTier: LeaderboardTier) => {
    setTier(nextTier);
    setPage(1);
    if (nextTier === "gateway" && ["claude", "gpt", "deepseek", "cache"].includes(sort)) {
      setSort("recommend");
      setDir("desc");
    }
    setLocation(nextTier === "priced" ? "/stations" : `/stations?tier=${nextTier}`, { replace: true });
  };

  const handleSort = (nextSort: string) => {
    if (sort === nextSort) {
      setDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSort(nextSort);
      setDir(LB_DEFAULT_DIR[nextSort] ?? "desc");
    }
    reset();
  };

  const hasCeilingFilters = Boolean(maxClaude.trim() || maxGpt.trim() || maxDs.trim() || maxTopup.trim());
  const hasChannelFilters =
    includeChannels.length > 0 || excludeChannels.length > 0 || onlyCheckin || onlyOauth;
  const clearCeilingFilters = () => {
    setMaxClaude("");
    setMaxGpt("");
    setMaxDs("");
    setMaxTopup("");
    reset();
  };
  const resetAllFilters = () => {
    setMaxClaude("");
    setMaxGpt("");
    setMaxDs("");
    setMaxTopup("");
    setOnlyVerified(false);
    setOnlyClean(false);
    setOnlyFree(false);
    setOnlyClaudeCode(false);
    setOnlyCache(false);
    setIncludeChannels([]);
    setExcludeChannels([]);
    setOnlyCheckin(false);
    setOnlyOauth(false);
    setPartnerFilter([]);
    setQ("");
    setExpandedDomain(null);
    reset();
  };
  const toggleIncludeChannel = (tag: ChannelTagId) => {
    setIncludeChannels((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
    setExcludeChannels((prev) => prev.filter((x) => x !== tag));
    reset();
  };

  const quickTargetSites =
    compare.length >= 2
      ? compare.slice(0, 4).map((id) => {
          const hit = data?.rows.find((r) => r.siteToken === id || r.domain === id);
          return { domain: hit?.siteToken || id, name: hit?.name || id };
        })
      : (data?.rows ?? []).slice(0, 4).map((r) => ({ domain: r.siteToken || r.domain, name: r.name }));

  const quickShowcaseSites =
    compare.length >= 2
      ? compare.slice(0, 4).map((id) => {
          const hit = data?.rows.find((r) => r.siteToken === id || r.domain === id);
          const dom = hit?.domainMasked || hit?.domain || (id.includes(".") ? id : `${id.slice(0, 10)}.relay`);
          return { domain: dom, name: hit?.name || dom };
        })
      : (data?.rows ?? []).slice(0, 4).map((r) => ({ domain: r.domainMasked || r.domain, name: r.name }));

  const quickLabelPrefix = compare.length >= 2 ? `已选 ${quickTargetSites.length} 站` : `当前榜前 ${quickTargetSites.length} 站`;

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  const summary = data?.summary;
  const sortOptions: ReadonlyArray<readonly [string, string]> =
    tier === "gateway"
      ? [
          ["recommend", "综合巡检"],
          ["scale", "人气规模"],
          ["models", "模型数"],
        ]
      : [
          ["recommend", "综合推荐"],
          ["scale", "人气规模"],
          ["claude", "Claude 低价"],
          ["gpt", "GPT 低价"],
          ["deepseek", "DeepSeek 低价"],
          ["cache", "长对话更省"],
          ["models", "模型最全"],
          ["verified", "已实测"],
        ];

  return (
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader leading={<SelectionSubNav />} title="三旗舰横评" subtitle={data?.updatedAt ? "最近巡检 " + formatRelativeTime(data.updatedAt) : undefined} actions={<Link href="/verify" className="text-xs text-blue-600 dark:text-blue-400">测我的 Key</Link>} />
      <V3KpiStrip items={[{label:"已收录",value:summary?.totalIndexed,hidden:!summary?.totalIndexed},{label:"公开报价",value:summary?.totalStations,hidden:!summary?.totalStations},{label:"本站真Key实测",value:summary?.liveProbedCount,hidden:!summary?.liveProbedCount},{label:"闭源实采倍率",value:summary?.gatewayWithGroupsCount,hidden:!summary?.gatewayWithGroupsCount},{label:"实测认证",value:summary?.verifiedCount,hidden:!summary?.verifiedCount}]} />
      <V3Toolbar>
        <V3SegmentedControl ariaLabel="站点分类" value={tier} onChange={selectTier} options={[{value:"priced",label:"公开报价"},{value:"verified",label:"实测认证"},{value:"gateway",label:"待验价"},{value:"flagged",label:"风险隔离"}]} />
        <V3SegmentedControl ariaLabel="排序" value={sort} onChange={handleSort} options={sortOptions.map(([value,label])=>({value,label:label+(sort===value?(dir==="asc"?" ↑":" ↓"):"")}))} />
        <V3SegmentedControl className="hidden md:inline-flex" ariaLabel="行高" value={density} onChange={setDensity} options={[{value:"compact",label:"紧凑"},{value:"comfortable",label:"舒适"}]} />
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative flex-1 sm:flex-none">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    reset();
                  }}
                  placeholder="搜站名 / 域名…"
                  className="w-full rounded-lg border border-slate-200/90 bg-white py-1.5 pl-8 pr-2.5 text-[12.5px] focus:border-blue-500 focus:outline-none sm:w-44 sm:py-1 dark:border-slate-700 dark:bg-slate-900"
                />
              </div>

              {quickTargetSites.length > 0 && tier !== "flagged" && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openMultiWorkspace(
                        quickTargetSites,
                        quickTargetSites.length >= 3 ? "grid4" : quickTargetSites.length === 2 ? "split2" : "single",
                      )
                    }
                    title={`一键 4 窗同屏打开${quickLabelPrefix}注册与测 Key`}
                    className="hidden items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1 font-medium text-white transition-colors hover:bg-blue-700 sm:inline-flex"
                  >
                    <Grid2x2 className="h-3.5 w-3.5" />
                    {compare.length >= 2 ? `同屏开测 (${quickTargetSites.length})` : "4窗同屏开测"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openRealShowcase({
                        sites: quickShowcaseSites,
                        style: "frame",
                        caption:
                          compare.length >= 2
                            ? `实机对比 ${quickShowcaseSites.length} 家 AI 中转站`
                            : "中转雷达实时榜单 · 实机比价展示",
                      })
                    }
                    title="一键截取当前真实画面并加中转雷达 Logo 水印（支持多窗真图拼图）"
                    className="hidden items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 sm:inline-flex dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Camera className="h-3.5 w-3.5 text-blue-600" /> 实机截图
                  </button>
                </>
              )}
            </div>
      </V3Toolbar>
      <details className="border-b border-slate-100 px-3 py-2 text-xs dark:border-slate-800"><summary className="cursor-pointer">高级筛选</summary><div className="space-y-2 pt-2">
          {/* Multi-Model Price Ceiling Strip (Claude / GPT / DeepSeek / Topup) */}
          {isPriceTier && (
            <div className="grid grid-cols-2 gap-1.5 text-[12.5px] tnum sm:flex sm:flex-wrap sm:items-center sm:gap-2">
              <span className="col-span-2 text-[12px] font-semibold text-slate-500 sm:col-span-1 dark:text-slate-400">
                单价/折算上限
              </span>
              <label className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-slate-600 focus-within:border-blue-500 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <span className="shrink-0 font-medium">Claude ≤¥</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={maxClaude}
                  onChange={(e) => {
                    setMaxClaude(e.target.value);
                    reset();
                  }}
                  placeholder="不限"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] font-semibold text-slate-900 focus:outline-none sm:w-14 sm:flex-none dark:text-white"
                />
              </label>

              <label className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-slate-600 focus-within:border-blue-500 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <span className="shrink-0 font-medium">GPT ≤¥</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={maxGpt}
                  onChange={(e) => {
                    setMaxGpt(e.target.value);
                    reset();
                  }}
                  placeholder="不限"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] font-semibold text-slate-900 focus:outline-none sm:w-14 sm:flex-none dark:text-white"
                />
              </label>

              <label className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-slate-600 focus-within:border-blue-500 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <span className="shrink-0 font-medium">DeepSeek ≤¥</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={maxDs}
                  onChange={(e) => {
                    setMaxDs(e.target.value);
                    reset();
                  }}
                  placeholder="不限"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] font-semibold text-slate-900 focus:outline-none sm:w-14 sm:flex-none dark:text-white"
                />
              </label>

              <label
                title="每充 ¥X 可获 $1 站内额度的上限"
                className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-slate-600 focus-within:border-blue-500 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <span className="shrink-0 font-medium">折算 ≤¥</span>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={maxTopup}
                  onChange={(e) => {
                    setMaxTopup(e.target.value);
                    reset();
                  }}
                  placeholder="=$1"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] font-semibold text-slate-900 focus:outline-none sm:w-14 sm:flex-none dark:text-white"
                />
              </label>

              {hasCeilingFilters && (
                <button
                  type="button"
                  onClick={clearCeilingFilters}
                  className="col-span-2 inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-blue-600 hover:bg-blue-50 sm:col-span-1 sm:justify-start dark:text-blue-400 dark:hover:bg-blue-950/50"
                >
                  <RotateCcw className="h-3 w-3" /> 清空上限
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] sm:gap-2.5">
            {isPriceTier ? (
              <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                <label
                  title="优先看支持上下文缓存折扣的站点，长对话和写代码时重复读取更省钱"
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={onlyCache}
                    onChange={(e) => {
                      setOnlyCache(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  长对话省钱(缓存)
                </label>
                <label
                  title="兼容 Anthropic 协议，可直接接入 Claude Code / Cursor 写代码"
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={onlyClaudeCode}
                    onChange={(e) => {
                      setOnlyClaudeCode(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  写代码(Claude Code)
                </label>
                <label
                  title="隐藏低价噱头与非常规逆向渠道，只保留常规主力价站点"
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={onlyClean}
                    onChange={(e) => {
                      setOnlyClean(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  常规主力价
                </label>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyFree}
                    onChange={(e) => {
                      setOnlyFree(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  可免费试
                </label>
                {tier === "priced" && (
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={onlyVerified}
                      onChange={(e) => {
                        setOnlyVerified(e.target.checked);
                        reset();
                      }}
                      className="accent-blue-600"
                    />
                    已实测
                  </label>
                )}
                <div
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-200/90 bg-white p-0.5 text-[11.5px] dark:border-slate-700 dark:bg-slate-900"
                  role="group"
                  aria-label="仅看自营、平台认证或合作伙伴站点"
                  title={PARTNER_TIER_ZERO_WEIGHT_NOTE}
                >
                  <span className="px-1.5 text-[11px] text-slate-400 select-none dark:text-slate-500">仅看</span>
                  {(["self", "certified", "affiliate"] as const).map((pt) => {
                    const active = partnerFilter.includes(pt);
                    const activeCls =
                      pt === "self"
                        ? "bg-blue-600 text-white"
                        : pt === "certified"
                          ? "bg-emerald-600 text-white"
                          : "bg-amber-600 text-white";
                    return (
                      <button
                        key={pt}
                        type="button"
                        aria-pressed={active}
                        onClick={() => togglePartnerFilter(pt)}
                        title={`仅看当前页「${PARTNER_TIER_STYLE[pt].label}」站点（${PARTNER_TIER_ZERO_WEIGHT_NOTE}）`}
                        className={`whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors sm:py-0.5 ${
                          active
                            ? activeCls
                            : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                        }`}
                      >
                        {PARTNER_TIER_FILTER_LABEL[pt]}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="text-[12px] font-medium text-slate-500 tnum dark:text-slate-400">
                当前分层共 {data ? data.pagination.total.toLocaleString() : "…"} 家站点
              </div>
            )}
          </div>
        {/* 15-Tag Channel Source & Zero-Open Feature Filter Bar */}
        <ChannelFilterBar
          includeTags={includeChannels}
          excludeTags={excludeChannels}
          counts={data?.channelTagCounts}
          onChangeInclude={(next) => {
            setIncludeChannels(next);
            reset();
          }}
          onChangeExclude={(next) => {
            setExcludeChannels(next);
            reset();
          }}
          onlyCheckin={onlyCheckin}
          onlyOauth={onlyOauth}
          onToggleCheckin={() => {
            setOnlyCheckin((v) => !v);
            reset();
          }}
          onToggleOauth={() => {
            setOnlyOauth((v) => !v);
            reset();
          }}
          scopeLabel="站点渠道来源"
        />
      </div></details>
      <div>
        {/* Tier Context Banners */}
        {tier === "gateway" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/70 px-5 py-2.5 text-[12.5px] text-indigo-800 dark:border-indigo-900/50 dark:bg-indigo-950/35 dark:text-indigo-200">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span>
                {summary?.gatewayWithGroupsCount
                  ? `已采录 ${summary.gatewayWithGroupsCount.toLocaleString()} 家闭源站的真实分组倍率与平台清单（不推算单模型单价，具体单价请以站内控制台为准）；其余存活网关暂未公开价目。`
                  : "这些站点可访问，但暂无公开报价。"}
              </span>
            </div>
          </div>
        )}

        {tier === "flagged" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 bg-rose-50/75 px-5 py-2.5 text-[12.5px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>以下站点因实测降智、模型替换、连续失联或异常扣费已被隔离，默认不出现在主比价榜单中，仅供避坑核查。</span>
            </div>
          </div>
        )}

        {isPriceTier && onlyFree && (
          <div className="border-b border-emerald-100 bg-emerald-50/75 px-5 py-2.5 text-[13px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            以下站点通常注册送体验金或含免费模型，建议先 0 元试跑再决定是否充值
          </div>
        )}

        {isFetching && !isLoading && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-center gap-2 border-b border-blue-100 bg-blue-50/85 px-4 py-2 text-[13px] font-medium text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
            <span>正在加载最新横评数据...</span>
          </div>
        )}

        {/* Mobile High-Density Station Card List (< md) */}
        <div
          className={`divide-y divide-slate-100 transition-opacity duration-150 md:hidden dark:divide-slate-800/80 ${
            isFetching && !isLoading ? "opacity-60" : ""
          }`}
        >
          {isLoading && (
            <div className="py-12 text-center text-sm text-blue-600 dark:text-blue-400">
              正在加载全库分层站点数据…
            </div>
          )}

          {isError && (
            <div className={isPaginationLimit ? "p-3.5" : "px-4 py-10 text-center text-sm text-rose-600"}>
              {isPaginationLimit ? (
                <LeaderboardPaginationLimitCard onResetPage={reset} />
              ) : (
                <>加载失败：{error instanceof Error ? error.message : "未知错误"}</>
              )}
            </div>
          )}

          {!isLoading && !isError && data?.rows.length === 0 && (
            <div className="px-4 py-10 text-center text-sm text-slate-400">
              <V3EmptyState title="没有匹配的站点" description="试试其他关键词，或放宽价格与渠道条件。" action={<button onClick={resetAllFilters} className="text-blue-600 dark:text-blue-400">重置全部筛选</button>} />
            </div>
          )}

          {!isLoading && !isError && data?.priceShield && (data.priceShield.shieldedCount ?? 0) > 0 && (
            <div className="bg-slate-50/40 px-3 py-2 dark:bg-slate-950/30">
              <PriceShieldBanner priceShield={data.priceShield} compact contextLabel={`leaderboard:${tier}`} />
            </div>
          )}

          {!isLoading &&
            !isError &&
            (data?.rows.length ?? 0) > 0 &&
            partnerFilter.length > 0 &&
            !data?.rows.some((r) =>
              partnerFilter.includes(resolvePartnerTier(r) as Exclude<PartnerTier, "standard">),
            ) && (
              <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                <div>
                  当前已加载页暂无所选身份（{partnerFilter.map((pt) => PARTNER_TIER_STYLE[pt].label).join(" / ")}）站点；{PARTNER_TIER_ZERO_WEIGHT_NOTE}。
                </div>
                <button
                  type="button"
                  onClick={() => setPartnerFilter([])}
                  className="mt-2.5 inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                >
                  <RotateCcw className="h-3 w-3" /> 显示当前页全部站点
                </button>
              </div>
            )}

          {!isError &&
            data?.rows
              .filter(
                (row) =>
                  partnerFilter.length === 0 ||
                  partnerFilter.includes(resolvePartnerTier(row) as Exclude<PartnerTier, "standard">),
              )
              .map((row, idx) => {
                const rankNum = (page - 1) * (data?.pagination.pageSize || 30) + idx + 1;
                const rowPartnerTier = resolvePartnerTier(row);
                const tierRowCls = partnerTierRowClass(rowPartnerTier);
                const tierAccentCls = partnerTierAccentCellClass(rowPartnerTier);
                const siteId = row.siteToken || row.domain;
                const displayDomain = row.domainMasked || row.domain;
                const detailHref = `/s/${encodeURIComponent(row.siteToken || row.domain)}`;
                const masked = isMaskedDomain(displayDomain);
                const mappedDom = siteTokenMap[siteId];
                const isCmp =
                  compare.includes(siteId) ||
                  compare.includes(row.domain) ||
                  Boolean(mappedDom && compare.includes(mappedDom));
                const cachedRev = getCachedReveal(siteId);
                const isObserving = workspaceTabs.some(
                  (t) =>
                    t.domain === siteId ||
                    t.domain === row.domain ||
                    (mappedDom != null && t.domain === mappedDom) ||
                    (cachedRev != null && t.domain === cachedRev.domain),
                );
                const delta = localReviewDelta[siteId] ?? localReviewDelta[row.domain];
                const rvCnt = row.reviewCount + (delta?.countAdd ?? 0);
                const rvAvg =
                  rvCnt > 0
                    ? Math.round(
                        (((row.reviewAvg ?? 0) * row.reviewCount + (delta?.sumAdd ?? 0)) / rvCnt) * 10,
                      ) / 10
                    : null;
                const isExpanded = expandedDomain === siteId;
                const hasDossierData = Boolean(
                  row.dossier ||
                    (row.channelTags && row.channelTags.length > 0) ||
                    (row.modelGroups && row.modelGroups.length > 0),
                );
                const tp = row.topupPrice;

                const isUltraLow =
                  (row.claude != null && row.claude.mon < 8) || (row.gpt != null && row.gpt.mon < 5);

                return (
                  <article
                    key={`m-${siteId}`}
                    className={`space-y-2.5 p-3.5 transition-colors ${tierAccentCls} ${
                      isExpanded ? "bg-blue-50/25 dark:bg-blue-950/15" : tierRowCls
                    }`}
                  >
                    {/* Header: Rank + Identity + Rating/Grade */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span className="mt-1 shrink-0 font-mono text-[11px] font-semibold text-slate-400 tnum">
                          #{rankNum}
                        </span>
                        <span
                          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[12px] font-semibold ring-1 ${
                            tier === "flagged"
                              ? "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                              : tier === "gateway"
                                ? "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                                : "bg-blue-50 text-blue-700 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900"
                          }`}
                        >
                          {stationMonogram(row.name, displayDomain)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <Link
                              href={detailHref}
                              className="truncate text-[14px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {row.name || displayDomain}
                            </Link>
                            <PartnerTierBadge tier={rowPartnerTier} compact />
                            {tier !== "gateway" && row.hasAnthropic && (
                              <span className="whitespace-nowrap rounded bg-indigo-50 px-1 py-0.2 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                CC
                              </span>
                            )}
                            {tier !== "gateway" && row.hasFree && (
                              <span className="whitespace-nowrap rounded bg-emerald-50 px-1 py-0.2 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                免
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500">
                            <span className="max-w-[130px] truncate font-mono">{displayDomain}</span>
                            {masked && (
                              <ShieldCheck
                                className="h-3 w-3 shrink-0 text-slate-400"
                                aria-label="域名已隐藏"
                              />
                            )}
                            {row.modelCount > 0 && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className="tnum text-slate-600 dark:text-slate-300">{row.modelCount} 款</span>
                              </>
                            )}
                            <span className="text-slate-300">·</span>
                            <button
                              type="button"
                              onClick={() => setReviewTarget({ domain: siteId, name: row.name || displayDomain })}
                              className={`inline-flex items-center gap-0.5 ${
                                rvCnt > 0
                                  ? "font-medium text-amber-600 dark:text-amber-400"
                                  : "text-slate-400 hover:text-blue-600"
                              }`}
                            >
                              <MessageSquare className="h-3 w-3" />
                              {rvCnt > 0 && rvAvg != null ? `★${rvAvg.toFixed(1)}(${rvCnt})` : "评价"}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        <UnifiedRatingCell row={row} tier={tier} onInspect={setInspectRow} onInspectParrot={openParrot} compact />
                      </div>
                    </div>

                    {/* Channel Tags */}
                    {row.channelTags && row.channelTags.length > 0 && (
                      <ChannelTagBadges
                        tags={row.channelTags}
                        max={3}
                        compact
                        activeTags={includeChannels}
                        onTagClick={toggleIncludeChannel}
                      />
                    )}

                    {/* Flagship Monthly / Token Quotes */}
                    {tier === "gateway" && !row.claude && !row.gpt && !row.deepseek ? (
                      <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/40">
                        <FlagshipPriceStack row={row} mode={pmode} tier={tier} compact />
                      </div>
                    ) : (
                      <div className="border-y border-slate-100 py-1.5 tnum dark:border-slate-800">
                        <div className="grid grid-cols-3 gap-1.5 text-center">
                          {(
                            [
                              { label: "Claude", q: row.claude },
                              { label: "GPT", q: row.gpt },
                              { label: "DeepSeek", q: row.deepseek },
                            ] as const
                          ).map(({ label, q: mq }) => (
                            <div
                              key={label}
                              className="min-w-0 px-1.5 py-1"
                            >
                              <div className="text-[10px] font-medium text-slate-400">{label}</div>
                              {mq ? (
                                <div className="mt-0.5 truncate text-[11px] font-mono font-semibold text-slate-900 dark:text-white">
                                  {fmtMoney(mq.inCny)}
                                  <span className="font-normal text-slate-400">/{fmtMoney(mq.outCny)}</span>
                                </div>
                              ) : (
                                <div className="mt-0.5 text-[12px] text-slate-300 dark:text-slate-700">—</div>
                              )}
                            </div>
                          ))}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                          {tp != null ? (
                            <span
                              className="font-mono text-slate-500 dark:text-slate-400"
                            >
                              折算 ¥{Number(tp.toFixed(2))}≈$1
                            </span>
                          ) : (
                            <span className="text-slate-400">折算未公开</span>
                          )}
                          {isUltraLow ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              超低价·核对分组
                            </span>
                          ) : row.hasCaveatGroups ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              留意低价渠道
                            </span>
                          ) : null}
                        </div>
                      </div>
                    )}

                    {/* Stability & Cache / Scale */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg bg-slate-50/75 px-2.5 py-1.5 dark:bg-slate-800/45">
                        <StabilityCell row={row} onInspectParrot={openParrot} compact />
                      </div>
                      <div className="flex items-center justify-between gap-1 rounded-lg bg-slate-50/75 px-2.5 py-1.5 dark:bg-slate-800/45">
                        <CacheRateCell row={row} tier={tier} compact />
                      </div>
                    </div>

                    <StationZeroOpenDossier
                      dossier={row.dossier}
                      channelTags={row.channelTags}
                      mode="inline-strip"
                    />

                    {/* Touch-Friendly Quick Actions */}
                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <Link
                        href={detailHref}
                        className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg border border-slate-200/90 bg-white px-2.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        详情
                      </Link>
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(siteId, row.name || displayDomain)}
                        className={`inline-flex min-h-[36px] flex-1 items-center justify-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold transition-colors ${
                          isObserving
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-blue-600 text-white hover:bg-blue-700"
                        }`}
                      >
                        <ExternalLink className="h-3 w-3" />
                        {tier === "gateway" ? "开窗查价" : isObserving ? "观察中" : "站内预览"}
                      </button>
                      {tier === "flagged" ? (
                        <button
                          type="button"
                          onClick={() => appStore.openKeyTester(siteId, row.name || displayDomain)}
                          className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border border-slate-200/90 bg-white px-2.5 text-[12px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          测 Key
                        </button>
                      ) : tier === "gateway" ? (
                        <button
                          type="button"
                          onClick={() => setExpandedDomain(isExpanded ? null : siteId)}
                          aria-expanded={isExpanded}
                          className={`inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border px-2.5 text-[12px] font-semibold ${
                            isExpanded
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200/90 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {isExpanded ? "收起 ▴" : "档案 ▾"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggleRowCompare(row)}
                          className={`inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1 rounded-lg border px-2.5 text-[12px] font-semibold transition-colors ${
                            isCmp
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200/90 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          {isCmp ? <Check className="h-3.5 w-3.5" /> : "+对比"}
                        </button>
                      )}
                      {tier !== "gateway" && (
                        <button
                          type="button"
                          onClick={() => setExpandedDomain(isExpanded ? null : siteId)}
                          aria-expanded={isExpanded}
                          aria-label={isExpanded ? "收起站点档案" : "展开站点档案"}
                          className={`inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border px-2 text-[11.5px] font-medium ${
                            isExpanded
                              ? "border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                              : "border-slate-200/90 bg-slate-50/80 text-slate-500 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                          }`}
                        >
                          {isExpanded ? "▴" : "档案"}
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="pt-1">
                        {hasDossierData ? (
                          <StationZeroOpenDossier
                            dossier={row.dossier}
                            modelGroups={row.modelGroups}
                            channelTags={row.channelTags}
                            siteId={row.siteToken || row.domain}
                            mode="expanded-panel"
                            onTagClick={toggleIncludeChannel}
                            onOpenShots={() => setLocation(detailHref)}
                          />
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
                            <span>暂未探测到详细分组与公告档案，可前往详情页查看巡检记录。</span>
                            <Link href={detailHref} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
                              打开详情 →
                            </Link>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
        </div>

        {/* Complete 7-Signal Buyer Table with Clickable Asc/Desc Sorting (Desktop >= md) */}
        <div className="relative hidden overflow-x-auto md:block">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/50 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className={isCompact ? "py-2 pl-4 pr-2.5" : "py-3 pl-5 pr-3"}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>站点</span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <LbSortBtn field="models" label="模型数" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>评价</span>
                    <span
                      className="hidden lg:inline text-[11px] font-normal text-slate-400 dark:text-slate-500"
                      title={PARTNER_TIER_ZERO_WEIGHT_NOTE}
                    >
                      · {PARTNER_TIER_ZERO_WEIGHT_NOTE}
                    </span>
                  </div>
                </th>
                <th className={`${isCompact ? "px-2.5 py-2" : "px-3 py-3"} whitespace-nowrap`}>
                  <LbSortBtn
                    field="recommend"
                    label={tier === "gateway" ? "状态" : "推荐度"}
                    activeSort={sort}
                    activeDir={dir}
                    onSelect={handleSort}
                  />
                </th>
                <th
                  className={`${isCompact ? "px-2.5 py-2" : "px-3 py-3"} whitespace-nowrap`}
                  title={
                    tier === "gateway"
                      ? "存活网关暂未公开标准价目"
                      : "三大主力模型每 100 万 Token（约 60 万汉字）的输入 / 输出单价"
                  }
                >
                  {tier === "gateway" ? (
                    <span>实采分组与倍率</span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1">
                      <LbSortBtn field="claude" label="Claude" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                      <LbSortBtn field="gpt" label="GPT" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                      <LbSortBtn field="deepseek" label="DeepSeek" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    </div>
                  )}
                </th>
                <th className={`${isCompact ? "px-2.5 py-2" : "px-3 py-3"} whitespace-nowrap`}>
                  {tier === "gateway" ? (
                    <span>30天在线 / 响应</span>
                  ) : (
                    <LbSortBtn
                      field="verified"
                      label="稳不稳 / 出字"
                      activeSort={sort}
                      activeDir={dir}
                      onSelect={handleSort}
                      title="按实测可用与响应表现排序"
                    />
                  )}
                </th>
                <th className={`${isCompact ? "px-2.5 py-2" : "px-3 py-3"} whitespace-nowrap`}>
                  {tier === "gateway" ? (
                    <span>缓存支持</span>
                  ) : (
                    <LbSortBtn
                      field="cache"
                      label="长对话缓存"
                      activeSort={sort}
                      activeDir={dir}
                      onSelect={handleSort}
                      title="支持上下文缓存折扣的站点，写代码和长对话时重复读取更省钱"
                    />
                  )}
                </th>
                <th className={`${isCompact ? "px-2.5 py-2" : "px-3 py-3"} whitespace-nowrap`}>
                  <div className="inline-flex items-center gap-1">
                    <LbSortBtn
                      field="scale"
                      label="人气规模"
                      activeSort={sort}
                      activeDir={dir}
                      onSelect={handleSort}
                      title="基于全球独立访问热度排名客观反映站点体量"
                    />
                    <Info className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </th>
                <th className={`${isCompact ? "py-2 pl-2.5 pr-4" : "py-3 pl-3 pr-5"} text-right whitespace-nowrap`}>
                  操作
                </th>
              </tr>
            </thead>
            <tbody
              className={`divide-y divide-slate-100 transition-opacity duration-150 dark:divide-slate-800/80 ${
                isFetching && !isLoading ? "opacity-55" : ""
              }`}
            >
              {isLoading && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-blue-600 dark:text-blue-400">
                    正在加载全库分层站点数据…
                  </td>
                </tr>
              )}
              {isError && (
                <tr>
                  <td colSpan={7} className={isPaginationLimit ? "p-4 sm:p-6" : "py-12 text-center text-sm text-rose-600"}>
                    {isPaginationLimit ? (
                      <LeaderboardPaginationLimitCard onResetPage={reset} />
                    ) : (
                      <>加载失败：{error instanceof Error ? error.message : "未知错误"}</>
                    )}
                  </td>
                </tr>
              )}
              {!isLoading && !isError && data?.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    <V3EmptyState title="没有匹配的站点" description="试试其他关键词，或放宽价格与渠道条件。" action={<button onClick={resetAllFilters} className="text-blue-600 dark:text-blue-400">重置全部筛选</button>} />
                  </td>
                </tr>
              )}
              {!isLoading && !isError && data?.priceShield && (data.priceShield.shieldedCount ?? 0) > 0 && (
                <tr className="bg-slate-50/40 dark:bg-slate-950/30">
                  <td colSpan={7} className="px-4 py-2">
                    <PriceShieldBanner priceShield={data.priceShield} compact contextLabel={`leaderboard:${tier}`} />
                  </td>
                </tr>
              )}
              {!isLoading &&
                !isError &&
                (data?.rows.length ?? 0) > 0 &&
                partnerFilter.length > 0 &&
                !data?.rows.some((r) =>
                  partnerFilter.includes(resolvePartnerTier(r) as Exclude<PartnerTier, "standard">),
                ) && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                      <div>
                        当前已加载页暂无所选身份（{partnerFilter.map((pt) => PARTNER_TIER_STYLE[pt].label).join(" / ")}）站点；{PARTNER_TIER_ZERO_WEIGHT_NOTE}。
                      </div>
                      <button
                        type="button"
                        onClick={() => setPartnerFilter([])}
                        className="mt-2 inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <RotateCcw className="h-3 w-3" /> 显示当前页全部站点
                      </button>
                    </td>
                  </tr>
                )}
              {!isError &&
                data?.rows
                  .filter(
                    (row) =>
                      partnerFilter.length === 0 ||
                      partnerFilter.includes(resolvePartnerTier(row) as Exclude<PartnerTier, "standard">),
                  )
                  .map((row) => {
                const rowPartnerTier = resolvePartnerTier(row);
                const tierRowCls = partnerTierRowClass(rowPartnerTier);
                const tierAccentCls = partnerTierAccentCellClass(rowPartnerTier);
                const siteId = row.siteToken || row.domain;
                const displayDomain = row.domainMasked || row.domain;
                const detailHref = `/s/${encodeURIComponent(row.siteToken || row.domain)}`;
                const masked = isMaskedDomain(displayDomain);
                const mappedDom = siteTokenMap[siteId];
                const isCmp =
                  compare.includes(siteId) ||
                  compare.includes(row.domain) ||
                  Boolean(mappedDom && compare.includes(mappedDom));
                const cachedRev = getCachedReveal(siteId);
                const isObserving = workspaceTabs.some(
                  (t) =>
                    t.domain === siteId ||
                    t.domain === row.domain ||
                    (mappedDom != null && t.domain === mappedDom) ||
                    (cachedRev != null && t.domain === cachedRev.domain),
                );
                const delta = localReviewDelta[siteId] ?? localReviewDelta[row.domain];
                const rvCnt = row.reviewCount + (delta?.countAdd ?? 0);
                const rvAvg =
                  rvCnt > 0
                    ? Math.round(
                        (((row.reviewAvg ?? 0) * row.reviewCount + (delta?.sumAdd ?? 0)) / rvCnt) * 10,
                      ) / 10
                    : null;
                const isExpanded = expandedDomain === siteId;
                const hasDossierData = Boolean(
                  row.dossier ||
                    (row.channelTags && row.channelTags.length > 0) ||
                    (row.modelGroups && row.modelGroups.length > 0),
                );
                return (
                  <Fragment key={siteId}>
                    <tr
                      className={`transition-colors ${
                        isExpanded
                          ? "bg-blue-50/25 dark:bg-blue-950/15"
                          : tierRowCls || "hover:bg-slate-50/75 dark:hover:bg-slate-800/35"
                      }`}
                    >
                      {/* Col 1: Station + Model Count + Inline Reviews + Channel Tags + Zero-Open Strip */}
                      <td
                        className={`${isCompact ? "py-2 pl-4 pr-2.5 max-w-[310px]" : "py-4 pl-5 pr-3 max-w-[320px]"} ${tierAccentCls}`}
                      >
                        <div className={`flex min-w-0 ${isCompact ? "items-start gap-2.5" : "items-start gap-3"}`}>
                          <span
                            className={`flex shrink-0 items-center justify-center font-semibold ring-1 ${
                              isCompact ? "mt-0.5 h-7 w-7 rounded-lg text-[11.5px]" : "mt-0.5 h-9 w-9 rounded-xl text-[13px]"
                            } ${
                              tier === "flagged"
                                ? "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                                : tier === "gateway"
                                  ? "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                                  : "bg-blue-50 text-blue-700 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900"
                            }`}
                          >
                            {stationMonogram(row.name, displayDomain)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Link
                                href={detailHref}
                                className={`truncate font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400 ${
                                  isCompact ? "text-[13.5px] leading-tight" : "text-[15px] leading-snug"
                                }`}
                              >
                                {row.name || displayDomain}
                              </Link>
                              <PartnerTierBadge tier={rowPartnerTier} compact={isCompact} />
                              {row.liveBench?.sys && (
                                <span className="whitespace-nowrap rounded bg-slate-100 px-1 py-0.2 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                  {row.liveBench.sys}
                                </span>
                              )}
                              {row.liveBench?.ent && (
                                <span className="whitespace-nowrap rounded bg-emerald-50 px-1 py-0.2 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  {row.liveBench.ent}
                                </span>
                              )}
                              {row.liveBench?.inv && (
                                <span className="whitespace-nowrap rounded bg-slate-100 px-1 py-0.2 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                  支持发票
                                </span>
                              )}
                              {tier === "gateway" && (
                                <span
                                  className={
                                    Math.max(row.groupCount || 0, row.dossier?.groupSummary?.length ?? 0) > 0
                                      ? "whitespace-nowrap rounded bg-cyan-50 px-1 py-0.2 text-[10px] font-medium text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300"
                                      : "whitespace-nowrap rounded bg-indigo-50 px-1 py-0.2 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                                  }
                                >
                                  {Math.max(row.groupCount || 0, row.dossier?.groupSummary?.length ?? 0) > 0 ? "闭源倍率" : "待验价"}
                                </span>
                              )}
                              {tier === "flagged" && (
                                <span className="whitespace-nowrap rounded bg-rose-50 px-1 py-0.2 text-[10px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                  已隔离
                                </span>
                              )}
                              {tier !== "gateway" && row.hasAnthropic && (
                                <span
                                  className={`whitespace-nowrap rounded bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 ${
                                    isCompact ? "px-1 py-0.2 text-[10px]" : "px-1.5 py-0.5 text-[11px]"
                                  }`}
                                  title="支持 Claude Code / Cursor 等写代码客户端直连"
                                >
                                  {isCompact ? "CC" : "写代码可用"}
                                </span>
                              )}
                              {tier !== "gateway" && row.hasFree && (
                                <span
                                  className={`whitespace-nowrap rounded bg-emerald-50 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 ${
                                    isCompact ? "px-1 py-0.2 text-[10px]" : "px-1.5 py-0.5 text-[11px]"
                                  }`}
                                >
                                  {isCompact ? "免" : "可免费试"}
                                </span>
                              )}
                            </div>
                            <div
                              className={`flex flex-wrap items-center gap-x-1 gap-y-0 text-slate-500 ${
                                isCompact ? "mt-0.5 text-[11.5px] leading-tight" : "mt-1 text-[12px]"
                              }`}
                            >
                              <span className="font-mono truncate max-w-[122px]">{displayDomain}</span>
                              {masked && (
                                <span
                                  className="inline-flex shrink-0 items-center text-slate-400/90 hover:text-blue-500 dark:text-slate-500 dark:hover:text-blue-400"
                                  title="域名已隐藏，点站内开窗或复制接口地址时自动解锁完整地址"
                                  aria-label="域名已隐藏"
                                >
                                  <ShieldCheck className="h-3 w-3" />
                                </span>
                              )}
                              {row.modelCount > 0 && (
                                <>
                                  <span className="text-slate-300">·</span>
                                  <span className="shrink-0 text-slate-600 dark:text-slate-300 tnum">
                                    {row.modelCount} 款
                                  </span>
                                </>
                              )}
                              <span className="text-slate-300">·</span>
                              <button
                                type="button"
                                onClick={() => setReviewTarget({ domain: siteId, name: row.name || displayDomain })}
                                className={`inline-flex items-center gap-0.5 transition-colors ${
                                  rvCnt > 0
                                    ? "font-medium text-amber-600 hover:text-amber-700 dark:text-amber-400"
                                    : "text-slate-400 hover:text-blue-600"
                                }`}
                              >
                                <MessageSquare className="h-3 w-3" />
                                {rvCnt > 0 && rvAvg != null ? `★${rvAvg.toFixed(1)} (${rvCnt})` : "评价"}
                              </button>
                            </div>
                            {row.channelTags && row.channelTags.length > 0 && (
                              <div className="mt-1">
                                <ChannelTagBadges
                                  tags={row.channelTags}
                                  max={3}
                                  compact
                                  activeTags={includeChannels}
                                  onTagClick={toggleIncludeChannel}
                                />
                              </div>
                            )}
                            <StationZeroOpenDossier
                              dossier={row.dossier}
                              channelTags={row.channelTags}
                              mode="inline-strip"
                            />
                          </div>
                        </div>
                      </td>

                      {/* Col 2: Unified 5-Star Recommendation / Tier Status */}
                      <td className={`${isCompact ? "px-2.5 py-2" : "px-3 py-4"} whitespace-nowrap`}>
                        <UnifiedRatingCell row={row} tier={tier} onInspect={setInspectRow} onInspectParrot={openParrot} compact={isCompact} />
                      </td>

                      {/* Col 3: Flagship CNY Price Stack / Gateway Status */}
                      <td
                        className={
                          isCompact ? "px-2.5 py-2 min-w-[238px] max-w-[280px]" : "px-3 py-4 min-w-[215px] max-w-[260px]"
                        }
                      >
                        <FlagshipPriceStack row={row} mode={pmode} tier={tier} compact={isCompact} />
                      </td>

                      {/* Col 4: Stability */}
                      <td className={`${isCompact ? "px-2.5 py-2" : "px-3 py-4"} whitespace-nowrap`}>
                        <StabilityCell row={row} onInspectParrot={openParrot} compact={isCompact} />
                      </td>

                      {/* Col 5: Cache Savings */}
                      <td className={`${isCompact ? "px-2.5 py-2" : "px-3 py-4"} whitespace-nowrap`}>
                        <CacheRateCell row={row} tier={tier} compact={isCompact} />
                      </td>

                      {/* Col 6: Scale / Popularity */}
                      <td className={`${isCompact ? "px-2.5 py-2" : "px-3 py-4"} whitespace-nowrap`}>
                        <ScaleRankCell row={row} compact={isCompact} />
                      </td>

                      {/* Col 7: Direct Actions */}
                      <td className={`${isCompact ? "py-2 pl-2.5 pr-4" : "py-4 pl-3 pr-5"} text-right whitespace-nowrap`}>
                        {tier === "gateway" ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setExpandedDomain(isExpanded ? null : siteId)}
                              aria-expanded={isExpanded}
                              title="免开站展开该站分组、注册/登录/签到、支付、客服与公告全量档案"
                              className={`whitespace-nowrap rounded-lg border font-medium transition-colors ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              } ${
                                isExpanded
                                  ? "border-blue-600 bg-blue-600 text-white"
                                  : "border-slate-200/90 bg-slate-50/90 text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                              }`}
                            >
                              {isExpanded ? "收起 ▴" : "档案 ▾"}
                            </button>
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(siteId, row.name || displayDomain)}
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-blue-50 font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              }`}
                              title="小窗打开官网控制台查看实时价格"
                            >
                              <ExternalLink className="h-3 w-3" /> 开窗查价
                            </button>
                            <Link
                              href={detailHref}
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200/90 bg-indigo-50/50 font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300 ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              }`}
                              title="提交实测充值汇率或控制台价格情报"
                            >
                              <MessageSquarePlus className="h-3 w-3" /> 贡献情报
                            </Link>
                            <button
                              type="button"
                              onClick={() => appStore.openKeyTester(siteId, row.name || displayDomain)}
                              className={`whitespace-nowrap rounded-lg border border-slate-200/90 bg-white font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              }`}
                            >
                              测 Key
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setExpandedDomain(isExpanded ? null : siteId)}
                              aria-expanded={isExpanded}
                              title="免开站展开该站分组、注册/登录/签到、支付、客服与公告全量档案"
                              className={`whitespace-nowrap rounded-lg border font-medium transition-colors ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              } ${
                                isExpanded
                                  ? "border-blue-600 bg-blue-600 text-white"
                                  : "border-slate-200/90 bg-slate-50/90 text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                              }`}
                            >
                              {isExpanded ? "收起 ▴" : "档案 ▾"}
                            </button>
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(siteId, row.name || displayDomain)}
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg font-medium transition-colors ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              } ${
                                isObserving
                                  ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                              }`}
                            >
                              <ExternalLink className="h-3 w-3" /> {isObserving ? "观察中" : "开窗"}
                            </button>
                            <button
                              type="button"
                              onClick={() => appStore.openKeyTester(siteId, row.name || displayDomain)}
                              className={`whitespace-nowrap rounded-lg border border-slate-200/90 bg-white font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${
                                isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                              }`}
                            >
                              测 Key
                            </button>
                            {tier === "flagged" ? (
                              <Link
                                href={detailHref}
                                className={`whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50/70 font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300 ${
                                  isCompact ? "px-2 py-1 text-[12px]" : "px-2.5 py-1.5 text-[12.5px]"
                                }`}
                              >
                                查档案
                              </Link>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleRowCompare(row)}
                                className={`whitespace-nowrap rounded-lg border font-medium transition-colors ${
                                  isCompact ? "px-2 py-1 text-[12px]" : "px-2 py-1.5 text-[12.5px]"
                                } ${
                                  isCmp
                                    ? "border-blue-600 bg-blue-600 text-white"
                                    : "border-slate-200/90 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {isCmp ? <Check className="h-3.5 w-3.5" /> : "+ 对比"}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/55 dark:bg-slate-950/40">
                        <td colSpan={7} className="px-4 py-3">
                          {hasDossierData ? (
                            <StationZeroOpenDossier
                              dossier={row.dossier}
                              modelGroups={row.modelGroups}
                              channelTags={row.channelTags}
                              siteId={row.siteToken || row.domain}
                              mode="expanded-panel"
                              onTagClick={toggleIncludeChannel}
                              onOpenShots={() => setLocation(detailHref)}
                            />
                          ) : (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                              <span>暂未探测到该站的详细分组与公告档案，可前往站点详情页查看完整巡检记录。</span>
                              <Link
                                href={detailHref}
                                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                              >
                                打开站点完整详情 →
                              </Link>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {isError && !isPaginationLimit && page > 1 && (
          <button type="button" className="mx-auto mb-4 block text-sm font-semibold text-blue-600" onClick={reset}>
            返回第 1 页
          </button>
        )}
        {!isError && data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span className="tnum">
              第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共 {data.pagination.total.toLocaleString()}{" "}
              家站点
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 sm:min-h-0 sm:px-2.5 dark:border-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={isFetching || page >= data.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 sm:min-h-0 sm:px-2.5 dark:border-slate-700"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>


      {/* Round-by-Round Model Fingerprint · Parrot Test Drawer */}
      <ParrotEvidenceDrawer target={parrotTarget} onClose={() => setParrotTarget(null)} />

      {/* Slide-over Real Reviews Drawer */}
      {reviewTarget && (
        <ReviewDrawer
          domain={reviewTarget.domain}
          name={reviewTarget.name}
          onClose={() => setReviewTarget(null)}
          onSubmitted={(r) =>
            setLocalReviewDelta((prev) => {
              const cur = prev[reviewTarget.domain] ?? { countAdd: 0, sumAdd: 0 };
              return { ...prev, [reviewTarget.domain]: { countAdd: cur.countAdd + 1, sumAdd: cur.sumAdd + r } };
            })
          }
        />
      )}

      {/* Compact 7-Dim Unified Score Breakdown Modal */}
      {inspectRow && inspectRating && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
          onClick={() => setInspectRow(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:pb-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  {inspectRating.tone !== "warn" && (
                    <span className="inline-flex items-center gap-1 text-lg font-extrabold text-amber-600 tnum">
                      <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
                      {inspectRating.stars.toFixed(1)}
                    </span>
                  )}
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-bold ${
                      inspectRating.tone === "warn"
                        ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                        : inspectRating.tone === "verified"
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    }`}
                  >
                    {inspectRating.label}
                  </span>
                </div>
                <h3 className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {inspectRow.name || inspectRow.domainMasked || inspectRow.domain}（
                  {inspectRow.domainMasked || inspectRow.domain}）
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">{inspectRow.easyRating.hint}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectRow(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="关闭弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-100 pt-3.5 dark:border-slate-800">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                <span>7 项公开信号明细</span>
                {inspectRow.dims.length === 7 && inspectRow.dims.every(Number.isFinite) && <span role="img" aria-label={DIM_LABELS.map((label, i) => label + " " + inspectRow.dims[i]).join(" · ")} title={DIM_LABELS.join(" · ")}><span aria-hidden="true" className="pointer-events-none"><SevenDimSparkBars compact dims={inspectRow.dims} /></span></span>}
                <span className="tnum">稳健参考分 {inspectRow.score.toFixed(1)} / 100</span>
              </div>
              {DIM_LABELS.map((lbl, idx) => {
                if (!Number.isFinite(inspectRow.dims[idx])) return null;
                const v = Math.min(100, Math.max(0, Math.round(inspectRow.dims[idx]!)));
                return (
                  <div key={lbl} className="grid grid-cols-[72px_1fr_32px] items-center gap-2 text-xs">
                    <span className="text-slate-600 dark:text-slate-300">{lbl}</span>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${v >= 80 ? "bg-blue-500" : v >= 60 ? "bg-amber-400" : "bg-rose-400"}`}
                        style={{ width: `${v}%` }}
                      />
                    </div>
                    <span className="text-right font-bold text-slate-700 dark:text-slate-200 tnum">{v}</span>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const t = inspectRow;
                  setInspectRow(null);
                  appStore.openKeyTester(t.siteToken || t.domain, t.name || t.domain);
                }}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 sm:min-h-0 sm:flex-none dark:bg-slate-100 dark:text-slate-900"
              >
                带 Key 现场实测
              </button>
              <Link
                href={
                  `/s/${encodeURIComponent(inspectRow.siteToken || inspectRow.domain)}`
                }
                onClick={() => setInspectRow(null)}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 sm:min-h-0 sm:flex-none"
              >
                查看完整档案 →
              </Link>
            </div>
          </div>
        </div>
      )}
    </V3WorkspaceFrame>
  );
}
