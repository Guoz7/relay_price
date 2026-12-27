import {
  V3WorkspaceFrame,
  V3PageHeader,
  V3Toolbar,
  V3SegmentedControl,
  V3KpiStrip,
  V3EmptyState,
} from "../components/V3Primitives";
import { SevenDimSparkBars } from "../components/MarketDataVisuals";
import {
  SideDrawer,
  SideDrawerTabs,
  DRAWER_SCROLL_AREA,
  DRAWER_CARD,
  DRAWER_MUTED,
  DRAWER_INK,
  DRAWER_PRIMARY,
  DRAWER_SECONDARY,
} from "../components/SideDrawer";
import { Fragment, useEffect, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Grid2x2,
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
  formatRelativeTime,
  stationMonogram,
  type ChannelTagId,
} from "@relay/shared";
import {
  ApiError,
  fetchLeaderboard,
  getCachedReveal,
  isMaskedDomain,
  type LeaderboardRow,
  type LiveBenchGroupRep,
  type LiveBenchParrotFamily,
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
import { ChannelFilterBar } from "../components/ChannelTagBadges";
import { PartnerTierBadge } from "../components/PartnerTierBadge";
import { PriceShieldBanner } from "../components/PriceShieldBanner";
import { ReviewDrawer } from "../components/ReviewDrawer";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { usePageSeo } from "../lib/usePageSeo";
import { getUnifiedRating } from "../components/StationIdentity";
import { StationZeroOpenDossier } from "../components/StationZeroOpenDossier";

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
  speed: "asc",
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

function fmtRatioX(r: number): string {
  const third = Math.round(r * 1000) % 10;
  return `${r.toFixed(third !== 0 ? 3 : 2)}x`;
}

function fmtRatioRange(g: LiveBenchGroupRep): string {
  if (Math.abs(g.maxR - g.minR) < 0.004) return fmtRatioX(g.minR);
  return `${fmtRatioX(g.minR).replace(/x$/, "")}-${fmtRatioX(g.maxR)}`;
}

function fmtLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtPctClean(pct: number): string {
  if (pct >= 99.95) return "100";
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

function humanizeParrotReason(reason: string, ok: number): string {
  if (ok === 1 || reason === "pass") return "一致通过";
  if (reason.startsWith("echo_mismatch:")) return `模型回显不符 (${reason.slice(14)})`;
  if (reason === "prompt_ad_injected") return "检出推广词注入";
  if (reason === "parrot_drift") return "序列或算术偏移";
  if (reason.startsWith("http_")) return `接口异常 (${reason.replace("http_", "HTTP ")})`;
  if (reason === "empty_stream") return "空流返回";
  return "响应超时";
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
      title={
        title ||
        `按${label}${isActive ? (activeDir === "asc" ? "（升序，点击切降序）" : "（降序，点击切升序）") : "排序"}`
      }
      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[12px] font-medium transition-colors ${
        isActive
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      }`}
    >
      <span>{label}</span>
      <span
        className={`text-[10.5px] leading-none ${
          isActive ? "text-blue-600 dark:text-blue-300" : "text-slate-300 dark:text-slate-600"
        }`}
      >
        {isActive ? (activeDir === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}

/** 18-slot chronological status bar strip (`o` = emerald ok, `s` = amber slow, `f` = rose fail) */
function MiniStatusBarStrip({
  bars,
  totalSlots = 18,
  mode = "heartbeat",
}: {
  bars: string;
  totalSlots?: number;
  mode?: "heartbeat" | "parrot";
}) {
  const chars = (bars || "").slice(-totalSlots).split("");
  const padLeft = Math.max(0, totalSlots - chars.length);
  const slots: Array<string | null> = [...Array.from({ length: padLeft }, () => null), ...chars];
  return (
    <span className="inline-flex items-center gap-[2.5px]" aria-hidden="true">
      {slots.map((ch, i) => {
        let cls = "bg-slate-200/80 dark:bg-slate-800";
        if (mode === "parrot") {
          if (ch === "p") cls = "bg-emerald-500";
          else if (ch === "f") cls = "bg-amber-500";
        } else {
          if (ch === "o") cls = "bg-emerald-500";
          else if (ch === "s") cls = "bg-amber-400";
          else if (ch === "f") cls = "bg-rose-500";
        }
        return <span key={i} className={`h-3.5 w-[4px] rounded-[1.5px] ${cls}`} />;
      })}
    </span>
  );
}

/** Column 2: 代表分组倍率 (`优选 GPT 0.10x [分组名]`, `优选 Claude 1.10x [分组名]`, `区间 ...`) */
function RepGroupRatioCell({
  row,
  tier,
  compact = true,
}: {
  row: LeaderboardRow;
  tier: LeaderboardTier;
  compact?: boolean;
}) {
  const lb = row.liveBench;
  const gptRep = lb?.gpt;
  const cldRep = lb?.claude;

  if (gptRep || cldRep) {
    return (
      <div className={`${compact ? "space-y-1" : "space-y-1.5"} text-[12px] leading-tight tnum`}>
        {gptRep && (
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 rounded bg-emerald-50 px-1 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              优选
            </span>
            <span className="w-11 shrink-0 font-semibold text-slate-700 dark:text-slate-200">GPT</span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11.5px] font-bold ${
                gptRep.prefR <= 1.0
                  ? "bg-emerald-50/90 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
              }`}
            >
              {fmtRatioX(gptRep.prefR)}
            </span>
            <span
              className="max-w-[126px] truncate text-[11.5px] text-slate-500 dark:text-slate-400"
              title={gptRep.prefG}
            >
              {gptRep.prefG}
            </span>
          </div>
        )}

        {cldRep && (
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 rounded bg-emerald-50 px-1 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              优选
            </span>
            <span className="w-11 shrink-0 font-semibold text-slate-700 dark:text-slate-200">Claude</span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11.5px] font-bold ${
                cldRep.prefR <= 1.0
                  ? "bg-emerald-50/90 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
              }`}
            >
              {fmtRatioX(cldRep.prefR)}
            </span>
            <span
              className="max-w-[126px] truncate text-[11.5px] text-slate-500 dark:text-slate-400"
              title={cldRep.prefG}
            >
              {cldRep.prefG}
            </span>
          </div>
        )}

        <div className="flex items-center gap-1 pt-0.5 text-[11px] whitespace-nowrap">
          <span className="text-slate-400">区间</span>
          {gptRep && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              GPT {fmtRatioRange(gptRep)}
            </span>
          )}
          {cldRep && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              Claude {fmtRatioRange(cldRep)}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Closed gateway fallback with harvested groupSummary
  if (tier === "gateway") {
    const gs = row.dossier?.groupSummary ?? [];
    if (gs.length > 0) {
      return (
        <div className="space-y-1 text-[11.5px] leading-tight tnum">
          <div className="flex flex-wrap items-center gap-1">
            {gs.slice(0, 3).map((g) => (
              <span
                key={g.group}
                className="inline-flex max-w-[138px] items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <span className="truncate">{g.group}</span>
                {g.ratio != null && (
                  <span className="shrink-0 font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {fmtRatioX(g.ratio)}
                  </span>
                )}
              </span>
            ))}
          </div>
          <div className="text-[11px] text-slate-400">闭源网关 · 基准单价以控制台为准</div>
        </div>
      );
    }
    return (
      <div className="text-[11.5px] text-slate-400">
        <div>未公开分组倍率</div>
        <div className="mt-0.5 text-[11px]">需登录控制台查价</div>
      </div>
    );
  }

  // Direct per-token schema stations (e.g. OpenRouter / Poixe / DeepSeek-only stations without group_ratio)
  const quotes = [
    { label: "GPT", q: row.gpt },
    { label: "Claude", q: row.claude },
    { label: "DeepSeek", q: row.deepseek },
  ].filter((x) => x.q != null);

  return (
    <div className="space-y-1 text-[12px] leading-tight tnum">
      {quotes.slice(0, 2).map(({ label, q }) => (
        <div key={label} className="flex items-center gap-1.5">
          <span className="rounded bg-slate-100 px-1 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            直报
          </span>
          <span className="w-14 shrink-0 font-semibold text-slate-700 dark:text-slate-200">{label}</span>
          <span className="font-mono text-[11.5px] font-semibold text-slate-900 dark:text-white">
            {fmtMoney(q!.inCny)}
            <span className="font-normal text-slate-400">/{fmtMoney(q!.outCny)}</span>
          </span>
        </div>
      ))}
      <div className="text-[11px] text-slate-400">公开单价直报（¥/百万 Token）</div>
    </div>
  );
}

/** Column 3: 倍率构成 (`充值倍率`, `模型倍率`, conditional `待核验低价`, `缓存命中率`) */
function RatioBreakdownCell({
  row,
  compact = true,
}: {
  row: LeaderboardRow;
  compact?: boolean;
}) {
  const lb = row.liveBench;
  const p = lb?.probe;
  const fxText =
    lb?.fxTxt ||
    (row.topupPrice != null && row.topupPrice > 0
      ? Math.abs(row.topupPrice - 1) < 0.02
        ? "1.00x · ¥1 = 1刀"
        : `${(row.topupPrice / 7.3).toFixed(2)}x · ¥${Number(row.topupPrice.toFixed(2))} = 1刀`
      : null);

  return (
    <div className={`${compact ? "space-y-1" : "space-y-1.5"} text-[11.5px] leading-tight tnum`}>
      {/* Row 1: 充值倍率 */}
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="w-[62px] shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500">充值倍率</span>
        {fxText ? (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {fxText}
          </span>
        ) : (
          <span className="rounded bg-slate-100/70 px-1.5 py-0.5 text-[11px] text-slate-400 dark:bg-slate-800/60">
            未公开比例
          </span>
        )}
      </div>

      {/* Row 2: 模型倍率 */}
      {(lb?.gpt || lb?.claude) ? (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-[62px] shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500">模型倍率</span>
          {lb?.gpt && (
            <span className="rounded bg-amber-50/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              GPT {fmtRatioX(lb.gpt.prefR)}
            </span>
          )}
          {lb?.claude && (
            <span className="rounded bg-amber-50/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              Claude {fmtRatioX(lb.claude.prefR)}
            </span>
          )}
        </div>
      ) : (row.gpt || row.claude || row.deepseek) ? (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-[62px] shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500">折算单价</span>
          {row.claude && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              C {fmtMoney(row.claude.inCny)}
            </span>
          )}
          {row.gpt && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              G {fmtMoney(row.gpt.inCny)}
            </span>
          )}
          {!row.claude && !row.gpt && row.deepseek && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              DS {fmtMoney(row.deepseek.inCny)}
            </span>
          )}
        </div>
      ) : null}

      {/* Conditional Row 3: 待核验低价 */}
      {lb?.lowR != null && (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-[62px] shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500">待核验低价</span>
          <span
            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            title="检出逆向、福利或超低特惠渠道，未纳入主力优选排序"
          >
            {fmtRatioX(lb.lowR)} · 不参与排序
          </span>
        </div>
      )}

      {/* Row 4: 缓存命中率 */}
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="w-[62px] shrink-0 whitespace-nowrap text-slate-400 dark:text-slate-500">缓存命中率</span>
        {p ? (
          <>
            {p.cacheGpt != null ? (
              <span
                className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                title="双轮同前缀（~1,750 Token）第 2 轮实测缓存命中率"
              >
                GPT {p.cacheGpt.toFixed(1)}%
              </span>
            ) : (
              <span className="rounded bg-slate-100/85 px-1.5 py-0.5 text-[11px] text-slate-400 dark:bg-slate-800/75 dark:text-slate-500">
                GPT 样本不足
              </span>
            )}
            {p.cacheClaude != null ? (
              <span
                className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                title="双轮同前缀（~2,350 Token）第 2 轮实测缓存命中率"
              >
                Claude {p.cacheClaude.toFixed(1)}%
              </span>
            ) : (
              <span className="rounded bg-slate-100/85 px-1.5 py-0.5 text-[11px] text-slate-400 dark:bg-slate-800/75 dark:text-slate-500">
                Claude 样本不足
              </span>
            )}
          </>
        ) : row.verifCacheRate != null ? (
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
            实测 {Math.round(row.verifCacheRate * 100)}%
          </span>
        ) : (row.cacheCoverage ?? 0) > 0 ? (
          <span
            className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            title="公开价目表中标明支持上下文缓存折扣的模型占比（尚未执行双轮真Key缓存实测）"
          >
            价目支持 {Math.round(row.cacheCoverage!)}%
          </span>
        ) : (
          <span className="text-[11px] text-slate-400">样本不足</span>
        )}
      </div>
    </div>
  );
}

/** Column 4: 站方监测 (`7日 100% · 24 次 本站实测` + 18-bar strip + `首字 最近 X · 7日均 Y` + `TPS HH:MM`) */
function StationMonitorCell({
  row,
  compact = true,
}: {
  row: LeaderboardRow;
  compact?: boolean;
}) {
  const p = row.liveBench?.probe;
  if (p) {
    return (
      <div className={`${compact ? "space-y-1" : "space-y-1.5"} text-[12px] leading-tight tnum`}>
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="font-bold text-slate-900 dark:text-white">
            7日 {fmtPctClean(p.sr7d)}% · {p.n7d} 次
          </span>
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/60">
            本站实测
          </span>
        </div>
        <div>
          <MiniStatusBarStrip bars={p.bars} totalSlots={18} mode="heartbeat" />
        </div>
        <div className="flex items-center gap-1.5 whitespace-nowrap text-[11px]">
          <span className="rounded bg-emerald-50/80 px-1.5 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
            首字 最近 {fmtLatency(p.ttftLast)} · 7日均 {fmtLatency(p.ttftAvg)}
          </span>
          {p.tps != null && (
            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{p.tps} TPS</span>
          )}
          {p.hhmm && <span className="font-mono text-slate-400">{p.hhmm}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className={`${compact ? "space-y-1" : "space-y-1.5"} text-[12px] leading-tight tnum`}>
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="font-semibold text-slate-700 dark:text-slate-200">
          30日 {row.uptime30d != null ? `${fmtPctClean(row.uptime30d)}%` : "—"}
        </span>
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          网关巡检
        </span>
      </div>
      {row.hbStrip ? (
        <div>
          <MiniStatusBarStrip bars={row.hbStrip} totalSlots={18} mode="heartbeat" />
        </div>
      ) : null}
      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
        <span>接口响应 {fmtLatency(row.verifTtftMs ?? row.medianMs)}</span>
        {row.verifTps != null && <span className="font-mono">{Math.round(row.verifTps)} TPS</span>}
      </div>
    </div>
  );
}

/** Column 5: 模型检测 (`模型指纹 · 鹦鹉测试 ›` + `GPT` 12-slot bar `一致 X/12` + `Claude` 12-slot bar `一致 X/12`) */
function ModelFingerprintCell({
  row,
  siteId,
  displayDomain,
  onInspectParrot,
  compact = true,
}: {
  row: LeaderboardRow;
  siteId: string;
  displayDomain: string;
  onInspectParrot: (r: LeaderboardRow) => void;
  compact?: boolean;
}) {
  const p = row.liveBench?.probe;
  const pGpt = p?.pGpt;
  const pClaude = p?.pClaude;

  if (pGpt || pClaude) {
    const renderFamRow = (label: string, pf: LiveBenchParrotFamily | null | undefined) => {
      if (!pf) {
        return (
          <div className="flex items-center gap-2 text-[11px]">
            <span className="w-11 shrink-0 text-slate-400">{label}</span>
            <span className="text-slate-400 dark:text-slate-500">该Key未开放</span>
          </div>
        );
      }
      const allPass = pf.pass === pf.tot;
      return (
        <div className="flex items-center gap-2">
          <span className="w-11 shrink-0 text-[11.5px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
          <MiniStatusBarStrip bars={pf.slots} totalSlots={12} mode="parrot" />
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold ${
              allPass
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            }`}
          >
            一致 {pf.pass}/{pf.tot}
          </span>
        </div>
      );
    };

    return (
      <div className={`${compact ? "space-y-1" : "space-y-1.5"} leading-tight tnum`}>
        <button
          type="button"
          onClick={() => onInspectParrot(row)}
          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-slate-600 transition-colors hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
        >
          <span>模型指纹 · 鹦鹉测试</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
        {renderFamRow("GPT", pGpt)}
        {renderFamRow("Claude", pClaude)}
      </div>
    );
  }

  return (
    <div className="space-y-1 text-[11.5px] leading-tight">
      <div className="text-slate-400 dark:text-slate-500">待接入真Key抽检</div>
      <button
        type="button"
        onClick={() => appStore.openKeyTester(siteId, row.name || displayDomain)}
        className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
      >
        <span>带 Key 现场测</span>
        <ChevronRight className="h-3 w-3" />
      </button>
    </div>
  );
}

/** SideDrawer displaying round-by-round Model Fingerprint · Parrot Test receipts */
function ParrotEvidenceDrawer({
  row,
  onClose,
}: {
  row: LeaderboardRow;
  onClose: () => void;
}) {
  const p = row.liveBench?.probe;
  const hasGpt = Boolean(p?.pGpt);
  const hasClaude = Boolean(p?.pClaude);
  const [activeTab, setActiveTab] = useState<"gpt" | "claude">(hasGpt ? "gpt" : "claude");

  useEffect(() => {
    setActiveTab(hasGpt ? "gpt" : "claude");
  }, [row.siteToken, row.domain, hasGpt]);

  if (!p) return null;
  const displayDomain = row.domainMasked || row.domain;
  const siteId = row.siteToken || row.domain;
  const detailHref = `/s/${encodeURIComponent(siteId)}`;
  const activeFam = activeTab === "gpt" ? p.pGpt : p.pClaude;

  const tabItems: Array<readonly ["gpt" | "claude", string]> = [];
  if (p.pGpt) tabItems.push(["gpt", `GPT (${p.pGpt.pass}/${p.pGpt.tot} 一致)`]);
  if (p.pClaude) tabItems.push(["claude", `Claude (${p.pClaude.pass}/${p.pClaude.tot} 一致)`]);

  return (
    <SideDrawer
      title={`${row.name || displayDomain} · 模型指纹与鹦鹉测试`}
      subtitle="逐轮核对真实流式输出中的上游模型回显、算术校验与 12 段序列完整度，排查偷换轻量模型与推广词注入。"
      close={onClose}
      maxWidthClass="max-w-[660px]"
      tabs={
        tabItems.length > 1 ? (
          <SideDrawerTabs
            items={tabItems}
            active={activeTab}
            onChange={setActiveTab}
            ariaLabel="检测模型家族"
            idPrefix="parrot-fam"
          />
        ) : undefined
      }
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              appStore.openKeyTester(siteId, row.name || displayDomain);
            }}
            className={DRAWER_SECONDARY}
          >
            带自己的 Key 现场复测
          </button>
          <Link href={detailHref} onClick={onClose} className={DRAWER_PRIMARY}>
            查看站点完整档案 →
          </Link>
        </div>
      }
    >
      <div className={`${DRAWER_SCROLL_AREA} space-y-4 tnum`}>
        {/* Summary Strip */}
        <div className="grid grid-cols-3 gap-2.5 text-xs">
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>7 日流式连通</div>
            <div className={`mt-1 text-sm ${DRAWER_INK}`}>
              {fmtPctClean(p.sr7d)}% · {p.n7d} 次
            </div>
          </div>
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>首字 / 吐字速度</div>
            <div className={`mt-1 text-sm ${DRAWER_INK}`}>
              {fmtLatency(p.ttftLast)} · {p.tps != null ? `${p.tps} TPS` : "—"}
            </div>
          </div>
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>双轮同前缀缓存</div>
            <div className={`mt-1 text-xs ${DRAWER_INK}`}>
              G {p.cacheGpt != null ? `${p.cacheGpt.toFixed(1)}%` : "样本不足"} · C{" "}
              {p.cacheClaude != null ? `${p.cacheClaude.toFixed(1)}%` : "样本不足"}
            </div>
          </div>
        </div>

        {/* Per-Round Table */}
        {activeFam && (
          <div className={DRAWER_CARD}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 text-xs dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className={DRAWER_INK}>抽检型号</span>
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  {activeFam.model}
                </code>
              </div>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                一致 {activeFam.pass}/{activeFam.tot}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <th className="py-2 pl-3.5 pr-2">采样时间</th>
                    <th className="px-2 py-2">上游回显模型</th>
                    <th className="px-2 py-2">首字 / 吐字</th>
                    <th className="py-2 pl-2 pr-3.5 text-right">一致性判定</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {activeFam.rounds.map((rd, idx) => {
                    const [hhmmss, reqM, echoM, passFlag, reason, ttft, tps] = rd;
                    const passed = passFlag === 1;
                    return (
                      <tr key={`${hhmmss}-${idx}`}>
                        <td className="py-2 pl-3.5 pr-2 font-mono text-[11.5px] text-slate-500">{hhmmss}</td>
                        <td className="px-2 py-2 font-mono text-[11.5px] text-slate-800 dark:text-slate-200">
                          {echoM || <span className="text-slate-400">{reqM} (未回显字段)</span>}
                        </td>
                        <td className="px-2 py-2 font-mono text-[11.5px] text-slate-600 dark:text-slate-300">
                          {fmtLatency(ttft)}
                          {tps != null ? ` · ${Math.round(tps)} TPS` : ""}
                        </td>
                        <td className="py-2 pl-2 pr-3.5 text-right">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                              passed
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                            }`}
                          >
                            {humanizeParrotReason(reason, passFlag)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </SideDrawer>
  );
}

function isPageRestricted(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.code === "auth_required" || error.code === "pagination_limit")
  );
}

function LeaderboardPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <V3EmptyState
      title="登录后可继续翻页"
      action={
        <>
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
        </>
      }
    />
  );
}

export function LeaderboardPage() {
  usePageSeo({
    title: "综合实测选站榜 · 代表分组倍率、双轮缓存命中率与鹦鹉测试 | 中转雷达",
    description:
      "有本站真 Key 实测达标的中转站优先展示，同步核对 GPT 与 Claude 代表分组倍率、充值折算、双轮同前缀缓存命中率、流式吐字 TPS 及 12 轮模型指纹鹦鹉测试。",
    canonicalPath: "/stations",
  });
  const { compare, workspaceTabs, authToken, siteTokenMap, unfilteredMode } = useAppStore();
  const [, setLocation] = useLocation();
  const searchStr = useSearch();

  const [tier, setTier] = useState<LeaderboardTier>(() => parseTierFromSearch(searchStr));
  const [sort, setSort] = useState("recommend");
  const [dir, setDir] = useState<SortDir>("desc");
  const [density, setDensity] = useState<RowDensity>("compact");
  const isCompact = density === "compact";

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
  const [parrotRow, setParrotRow] = useState<LeaderboardRow | null>(null);
  const [localReviewDelta, setLocalReviewDelta] = useState<Record<string, { countAdd: number; sumAdd: number }>>({});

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
      !isPageRestricted(err) &&
      !(err instanceof ApiError && (err.status === 403 || err.status === 429)) &&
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

  const quickLabelPrefix =
    compare.length >= 2 ? `已选 ${quickTargetSites.length} 站` : `当前榜前 ${quickTargetSites.length} 站`;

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
          ["verified", "稳定性优先"],
          ["claude", "Claude 低价"],
          ["gpt", "GPT 低价"],
          ["deepseek", "DeepSeek 低价"],
          ["cache", "缓存命中高"],
          ["speed", "首字最快"],
          ["scale", "人气规模"],
        ];

  return (
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader
        leading={<SelectionSubNav />}
        title="综合实测榜"
        subtitle={
          data?.updatedAt
            ? `真 Key 多轮抽检代表分组倍率、双轮同前缀缓存与 12 轮鹦鹉测试 · 最近巡检 ${formatRelativeTime(data.updatedAt)}`
            : "真 Key 多轮抽检代表分组倍率、双轮同前缀缓存与 12 轮鹦鹉测试"
        }
        actions={
          <Link href="/verify" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400">
            测我的 Key →
          </Link>
        }
      />
      <V3KpiStrip
        items={[
          { label: "已收录", value: summary?.totalIndexed, hidden: !summary?.totalIndexed },
          { label: "公开报价", value: summary?.totalStations, hidden: !summary?.totalStations },
          { label: "本站真Key实测", value: summary?.liveProbedCount, hidden: !summary?.liveProbedCount },
          { label: "闭源实采倍率", value: summary?.gatewayWithGroupsCount, hidden: !summary?.gatewayWithGroupsCount },
        ]}
      />
      <V3Toolbar>
        <V3SegmentedControl
          ariaLabel="站点分类"
          value={tier}
          onChange={selectTier}
          options={[
            { value: "priced", label: "公开报价" },
            { value: "verified", label: "实测达标" },
            { value: "gateway", label: "待验价" },
            { value: "flagged", label: "风险隔离" },
          ]}
        />
        <V3SegmentedControl
          ariaLabel="排序"
          value={sort}
          onChange={handleSort}
          options={sortOptions.map(([value, label]) => ({
            value,
            label: label + (sort === value ? (dir === "asc" ? " ↑" : " ↓") : ""),
          }))}
        />
        <V3SegmentedControl
          className="hidden md:inline-flex"
          ariaLabel="行高"
          value={density}
          onChange={setDensity}
          options={[
            { value: "compact", label: "紧凑" },
            { value: "comfortable", label: "舒适" },
          ]}
        />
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
                        : "中转雷达综合实测榜 · 实机比价展示",
                  })
                }
                title="一键截取当前真实画面并加中转雷达水印"
                className="hidden items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 sm:inline-flex dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Camera className="h-3.5 w-3.5 text-blue-600" /> 实机截图
              </button>
            </>
          )}
        </div>
      </V3Toolbar>

      {/* Progressive-Disclosure Advanced Filters */}
      <details className="border-b border-slate-100 px-3.5 py-2 text-xs dark:border-slate-800">
        <summary className="cursor-pointer font-medium text-slate-600 dark:text-slate-300">高级筛选</summary>
        <div className="space-y-2 pt-2">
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
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyCache}
                    onChange={(e) => {
                      setOnlyCache(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  高缓存命中
                </label>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyClaudeCode}
                    onChange={(e) => {
                      setOnlyClaudeCode(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  Claude Code 可用
                </label>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyClean}
                    onChange={(e) => {
                      setOnlyClean(e.target.checked);
                      reset();
                    }}
                    className="accent-blue-600"
                  />
                  剔除逆向/混池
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
                    仅看实测达标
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
        </div>
      </details>

      {/* Top Benchmark Guidance Strip (matches PriceAI clarity) */}
      {isPriceTier && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-4 py-2 text-[12px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/35 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>综合推荐：有本站真 Key 实测达标的站优先展示，其余按公开巡检质量分档</span>
            <span className="hidden lg:inline text-slate-400">· {PARTNER_TIER_ZERO_WEIGHT_NOTE}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[12px]">
            <span className="text-slate-400">精确比价可切换</span>
            <button
              type="button"
              onClick={() => handleSort("claude")}
              className={`font-medium hover:underline ${
                ["claude", "gpt", "deepseek"].includes(sort)
                  ? "font-semibold text-blue-600 dark:text-blue-400"
                  : "text-slate-700 dark:text-slate-200"
              }`}
            >
              最低价格
            </button>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <button
              type="button"
              onClick={() => handleSort("verified")}
              className={`font-medium hover:underline ${
                sort === "verified"
                  ? "font-semibold text-blue-600 dark:text-blue-400"
                  : "text-slate-700 dark:text-slate-200"
              }`}
            >
              稳定性优先
            </button>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <Link href="/" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
              按单模型查价
            </Link>
          </div>
        </div>
      )}

      <div>
        {tier === "gateway" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/70 px-5 py-2.5 text-[12.5px] text-indigo-800 dark:border-indigo-900/50 dark:bg-indigo-950/35 dark:text-indigo-200">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span>
                {summary?.gatewayWithGroupsCount
                  ? `已采录 ${summary.gatewayWithGroupsCount.toLocaleString()} 家闭源站的真实分组倍率与平台清单（具体单价以站内控制台为准）；其余存活网关暂未公开价目。`
                  : "这些站点可访问，但暂无公开报价。"}
              </span>
            </div>
          </div>
        )}

        {tier === "flagged" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 bg-rose-50/75 px-5 py-2.5 text-[12.5px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>以下站点因实测降智、模型替换、连续失联或异常扣费已被隔离，默认不出现在主比价榜单中。</span>
            </div>
          </div>
        )}

        {isPriceTier && onlyFree && (
          <div className="border-b border-emerald-100 bg-emerald-50/75 px-5 py-2.5 text-[13px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            以下站点注册送体验金或含免费模型，建议先 0 元试跑再决定是否充值
          </div>
        )}

        {isFetching && !isLoading && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-center gap-2 border-b border-blue-100 bg-blue-50/85 px-4 py-2 text-[13px] font-medium text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
            <span>正在刷新实测榜单…</span>
          </div>
        )}

        {/* Mobile High-Density Benchmark Card List (< md) */}
        <div
          className={`divide-y divide-slate-100 transition-opacity duration-150 md:hidden dark:divide-slate-800/80 ${
            isFetching && !isLoading ? "opacity-60" : ""
          }`}
        >
          {isLoading && (
            <div className="py-12 text-center text-sm text-blue-600 dark:text-blue-400">正在加载实测榜单…</div>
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
              <V3EmptyState
                title="没有匹配的站点"
                description="试试其他关键词，或放宽价格与渠道条件。"
                action={
                  <button onClick={resetAllFilters} className="text-blue-600 dark:text-blue-400">
                    重置全部筛选
                  </button>
                }
              />
            </div>
          )}

          {!isLoading && !isError && data?.priceShield && (data.priceShield.shieldedCount ?? 0) > 0 && (
            <div className="bg-slate-50/40 px-3 py-2 dark:bg-slate-950/30">
              <PriceShieldBanner priceShield={data.priceShield} compact contextLabel={`leaderboard:${tier}`} />
            </div>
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
                const detailHref = `/s/${encodeURIComponent(siteId)}`;
                const lb = row.liveBench;
                const mappedDom = siteTokenMap[siteId];
                const cachedRev = getCachedReveal(siteId);
                const isObserving = workspaceTabs.some(
                  (t) =>
                    t.domain === siteId ||
                    t.domain === row.domain ||
                    (mappedDom != null && t.domain === mappedDom) ||
                    (cachedRev != null && t.domain === cachedRev.domain),
                );
                const isCmp =
                  compare.includes(siteId) ||
                  compare.includes(row.domain) ||
                  Boolean(mappedDom && compare.includes(mappedDom));

                return (
                  <article key={`m-${siteId}`} className={`space-y-2.5 p-3.5 ${tierAccentCls} ${tierRowCls}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[12px] font-semibold text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700">
                          {stationMonogram(row.name, displayDomain)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={detailHref}
                              className="truncate text-[14.5px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white"
                            >
                              {row.name || displayDomain}
                            </Link>
                            <PartnerTierBadge tier={rowPartnerTier} compact />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {lb?.sys && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {lb.sys}
                              </span>
                            )}
                            {lb?.ent && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                {lb.ent}
                              </span>
                            )}
                            {lb?.inv && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                支持发票
                              </span>
                            )}
                            <span className="font-mono text-[11px] text-slate-400">{displayDomain}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2 border-y border-slate-100 py-2 dark:border-slate-800">
                      <RepGroupRatioCell row={row} tier={tier} compact />
                      <RatioBreakdownCell row={row} compact />
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <StationMonitorCell row={row} compact />
                      <ModelFingerprintCell
                        row={row}
                        siteId={siteId}
                        displayDomain={displayDomain}
                        onInspectParrot={setParrotRow}
                        compact
                      />
                    </div>

                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(siteId, row.name || displayDomain)}
                        className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold transition-colors ${
                          isObserving
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-blue-600 text-white hover:bg-blue-700"
                        }`}
                      >
                        <ExternalLink className="h-3 w-3" /> {isObserving ? "观察中" : "站内开窗"}
                      </button>
                      <Link
                        href={detailHref}
                        className="inline-flex min-h-[34px] items-center justify-center rounded-lg border border-slate-200/90 bg-white px-3 text-[12px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        详情
                      </Link>
                      <button
                        type="button"
                        onClick={() => toggleRowCompare(row)}
                        className={`inline-flex min-h-[34px] items-center justify-center rounded-lg border px-2.5 text-[12px] font-medium ${
                          isCmp
                            ? "border-blue-600 bg-blue-600 text-white"
                            : "border-slate-200/90 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        }`}
                      >
                        {isCmp ? <Check className="h-3.5 w-3.5" /> : "+对比"}
                      </button>
                    </div>
                  </article>
                );
              })}
        </div>

        {/* 5-Column Verified Station Benchmark Table (Desktop >= md) */}
        <div className="relative hidden overflow-x-auto md:block">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/55 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/35 dark:text-slate-400">
                <th className={isCompact ? "py-2.5 pl-4 pr-2.5" : "py-3 pl-5 pr-3"}>
                  <div className="flex items-center gap-1.5">
                    <span>站点</span>
                    <LbSortBtn field="scale" label="规模" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                  </div>
                </th>
                <th className={`${isCompact ? "px-2.5 py-2.5" : "px-3 py-3"} whitespace-nowrap`}>
                  <div className="flex items-center gap-1">
                    <span>代表分组倍率</span>
                    {tier !== "gateway" && (
                      <>
                        <LbSortBtn field="gpt" label="GPT" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                        <LbSortBtn
                          field="claude"
                          label="Claude"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                      </>
                    )}
                  </div>
                </th>
                <th className={`${isCompact ? "px-2.5 py-2.5" : "px-3 py-3"} whitespace-nowrap`}>
                  <div className="flex items-center gap-1">
                    <span>倍率构成</span>
                    {tier !== "gateway" && (
                      <LbSortBtn
                        field="cache"
                        label="缓存率"
                        activeSort={sort}
                        activeDir={dir}
                        onSelect={handleSort}
                        title="按双轮同前缀实测缓存命中率排序"
                      />
                    )}
                  </div>
                </th>
                <th className={`${isCompact ? "px-2.5 py-2.5" : "px-3 py-3"} whitespace-nowrap`}>
                  <div className="flex items-center gap-1">
                    <span>站方监测</span>
                    <LbSortBtn
                      field="verified"
                      label="7日实测"
                      activeSort={sort}
                      activeDir={dir}
                      onSelect={handleSort}
                    />
                    <LbSortBtn field="speed" label="首字" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                  </div>
                </th>
                <th className={`${isCompact ? "px-2.5 py-2.5" : "px-3 py-3"} whitespace-nowrap`}>模型检测</th>
                <th className={`${isCompact ? "py-2.5 pl-2 pr-4" : "py-3 pl-3 pr-5"} text-right whitespace-nowrap`}>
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
                  <td colSpan={6} className="py-12 text-center text-sm text-blue-600 dark:text-blue-400">
                    正在加载综合实测榜单…
                  </td>
                </tr>
              )}
              {isError && (
                <tr>
                  <td
                    colSpan={6}
                    className={isPaginationLimit ? "p-4 sm:p-6" : "py-12 text-center text-sm text-rose-600"}
                  >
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
                  <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                    <V3EmptyState
                      title="没有匹配的站点"
                      description="试试其他关键词，或放宽价格与渠道条件。"
                      action={
                        <button onClick={resetAllFilters} className="text-blue-600 dark:text-blue-400">
                          重置全部筛选
                        </button>
                      }
                    />
                  </td>
                </tr>
              )}
              {!isLoading && !isError && data?.priceShield && (data.priceShield.shieldedCount ?? 0) > 0 && (
                <tr className="bg-slate-50/40 dark:bg-slate-950/30">
                  <td colSpan={6} className="px-4 py-2">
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
                    <td colSpan={6} className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                      <div>
                        当前已加载页暂无所选身份（{partnerFilter.map((pt) => PARTNER_TIER_STYLE[pt].label).join(" / ")}
                        ）站点；{PARTNER_TIER_ZERO_WEIGHT_NOTE}。
                      </div>
                      <button
                        type="button"
                        onClick={() => setPartnerFilter([])}
                        className="mt-2 inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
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
                    const detailHref = `/s/${encodeURIComponent(siteId)}`;
                    const masked = isMaskedDomain(displayDomain);
                    const lb = row.liveBench;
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
                          {/* Col 1: 站点 */}
                          <td
                            className={`${
                              isCompact ? "py-3 pl-4 pr-2.5 max-w-[240px]" : "py-4 pl-5 pr-3 max-w-[260px]"
                            } align-top ${tierAccentCls}`}
                          >
                            <div className="flex min-w-0 items-start gap-2.5">
                              <span
                                className={`mt-0.5 flex shrink-0 items-center justify-center rounded-full font-semibold ring-1 ${
                                  isCompact ? "h-8 w-8 text-[12px]" : "h-9 w-9 text-[13px]"
                                } ${
                                  tier === "flagged"
                                    ? "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                                    : "bg-slate-100/90 text-slate-700 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                                }`}
                              >
                                {stationMonogram(row.name, displayDomain)}
                              </span>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Link
                                    href={detailHref}
                                    className={`truncate font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400 ${
                                      isCompact ? "text-[14px] leading-tight" : "text-[15px] leading-snug"
                                    }`}
                                  >
                                    {row.name || displayDomain}
                                  </Link>
                                  <PartnerTierBadge tier={rowPartnerTier} compact />
                                  {tier === "flagged" && (
                                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                      已隔离
                                    </span>
                                  )}
                                </div>

                                {/* System / Entity / Invoice Pills */}
                                {(lb?.sys || lb?.ent || lb?.inv || row.hasFree) && (
                                  <div className="flex flex-wrap items-center gap-1">
                                    {lb?.sys && (
                                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                        {lb.sys}
                                      </span>
                                    )}
                                    {lb?.ent && (
                                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                        {lb.ent}
                                      </span>
                                    )}
                                    {lb?.inv && (
                                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                        支持发票
                                      </span>
                                    )}
                                    {!lb?.ent && !lb?.inv && row.hasFree && (
                                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                        可免费试
                                      </span>
                                    )}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-x-1 text-[11px] text-slate-400">
                                  <span className="max-w-[116px] truncate font-mono">{displayDomain}</span>
                                  {masked && (
                                    <ShieldCheck
                                      className="h-3 w-3 shrink-0 text-slate-400/80"
                                      aria-label="域名已隐藏"
                                    />
                                  )}
                                  {row.modelCount > 0 && (
                                    <>
                                      <span>·</span>
                                      <span className="tnum">{row.modelCount}款</span>
                                    </>
                                  )}
                                  <span>·</span>
                                  <button
                                    type="button"
                                    onClick={() => setReviewTarget({ domain: siteId, name: row.name || displayDomain })}
                                    className={`inline-flex items-center gap-0.5 transition-colors ${
                                      rvCnt > 0
                                        ? "font-medium text-amber-600 hover:text-amber-700 dark:text-amber-400"
                                        : "hover:text-blue-600"
                                    }`}
                                  >
                                    <MessageSquare className="h-2.5 w-2.5" />
                                    {rvCnt > 0 && rvAvg != null ? `★${rvAvg.toFixed(1)}(${rvCnt})` : "评价"}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Col 2: 代表分组倍率 */}
                          <td className={`${isCompact ? "px-2.5 py-3" : "px-3 py-4"} align-top min-w-[235px]`}>
                            <RepGroupRatioCell row={row} tier={tier} compact={isCompact} />
                          </td>

                          {/* Col 3: 倍率构成 */}
                          <td className={`${isCompact ? "px-2.5 py-3" : "px-3 py-4"} align-top min-w-[235px]`}>
                            <RatioBreakdownCell row={row} compact={isCompact} />
                          </td>

                          {/* Col 4: 站方监测 */}
                          <td className={`${isCompact ? "px-2.5 py-3" : "px-3 py-4"} align-top whitespace-nowrap`}>
                            <StationMonitorCell row={row} compact={isCompact} />
                          </td>

                          {/* Col 5: 模型检测 */}
                          <td className={`${isCompact ? "px-2.5 py-3" : "px-3 py-4"} align-top whitespace-nowrap`}>
                            <ModelFingerprintCell
                              row={row}
                              siteId={siteId}
                              displayDomain={displayDomain}
                              onInspectParrot={setParrotRow}
                              compact={isCompact}
                            />
                          </td>

                          {/* Col 6: 操作 */}
                          <td
                            className={`${
                              isCompact ? "py-3 pl-2 pr-4" : "py-4 pl-3 pr-5"
                            } align-top text-right whitespace-nowrap`}
                          >
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => appStore.openMiniBrowser(siteId, row.name || displayDomain)}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-medium transition-colors ${
                                  isObserving
                                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                                }`}
                              >
                                <ExternalLink className="h-3 w-3" />
                                {tier === "gateway" ? "查价" : isObserving ? "观察中" : "开窗"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedDomain(isExpanded ? null : siteId)}
                                aria-expanded={isExpanded}
                                className={`whitespace-nowrap rounded-lg border px-2 py-1 text-[12px] font-medium transition-colors ${
                                  isExpanded
                                    ? "border-blue-600 bg-blue-600 text-white"
                                    : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {isExpanded ? "收起" : "档案"}
                              </button>
                              {tier === "gateway" ? (
                                <Link
                                  href={detailHref}
                                  className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-lg border border-indigo-200/90 bg-indigo-50/50 px-2 py-1 text-[12px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300"
                                >
                                  <MessageSquarePlus className="h-3 w-3" /> 情报
                                </Link>
                              ) : tier === "flagged" ? (
                                <button
                                  type="button"
                                  onClick={() => setInspectRow(row)}
                                  className="whitespace-nowrap rounded-lg border border-rose-200 bg-rose-50/70 px-2 py-1 text-[12px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300"
                                >
                                  依据
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleRowCompare(row)}
                                  className={`whitespace-nowrap rounded-lg border px-2 py-1 text-[12px] font-medium transition-colors ${
                                    isCmp
                                      ? "border-blue-600 bg-blue-600 text-white"
                                      : "border-slate-200/90 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                  }`}
                                >
                                  {isCmp ? <Check className="h-3.5 w-3.5" /> : "+对比"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/55 dark:bg-slate-950/40">
                            <td colSpan={6} className="px-4 py-3">
                              {hasDossierData ? (
                                <StationZeroOpenDossier
                                  dossier={row.dossier}
                                  modelGroups={row.modelGroups}
                                  channelTags={row.channelTags}
                                  siteId={siteId}
                                  mode="expanded-panel"
                                  onTagClick={toggleIncludeChannel}
                                  onOpenShots={() => setLocation(detailHref)}
                                />
                              ) : (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                                  <span>暂未探测到该站的详细分组与公告档案，可前往详情页查看完整巡检记录。</span>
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

      {/* Round-by-Round Model Fingerprint · Parrot Test Evidence Drawer */}
      {parrotRow && <ParrotEvidenceDrawer row={parrotRow} onClose={() => setParrotRow(null)} />}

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

      {/* 7-Dim Signal Breakdown Modal (for Risk/Signal inspection) */}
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
                {inspectRow.dims.length === 7 && inspectRow.dims.every(Number.isFinite) && (
                  <span
                    role="img"
                    aria-label={DIM_LABELS.map((label, i) => label + " " + inspectRow.dims[i]).join(" · ")}
                    title={DIM_LABELS.join(" · ")}
                  >
                    <span aria-hidden="true" className="pointer-events-none">
                      <SevenDimSparkBars compact dims={inspectRow.dims} />
                    </span>
                  </span>
                )}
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
                        className={`h-full rounded-full ${
                          v >= 80 ? "bg-blue-500" : v >= 60 ? "bg-amber-400" : "bg-rose-400"
                        }`}
                        style={{ width: `${v}%` }}
                      />
                    </div>
                    <span className="text-right font-bold text-slate-700 dark:text-slate-200 tnum">{v}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </V3WorkspaceFrame>
  );
}
