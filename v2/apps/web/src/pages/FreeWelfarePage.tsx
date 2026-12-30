import { type FormEvent, Fragment, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowRight,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Gift,
  Globe,
  Grid2x2,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  PlugZap,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  UserCheck,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { fmtRank, stationMonogram } from "@relay/shared";
import {
  ApiError,
  fetchLeaderboard,
  getCachedReveal,
  isMaskedDomain,
  revealSite,
  type CharityCategory,
  type CharityFreeFamily,
  type CharityTierTag,
  type LeaderboardRow,
} from "../lib/api";
import { saveEncryptedSiteBundle } from "../lib/e2eeCloudVault";
import {
  appStore,
  resolveManagedSitePassword,
  useAppStore,
  type VaultEntry,
} from "../lib/store";
import { AuthGateWall } from "../components/AuthGateWall";
import {
  FreePoolWorkbench,
  type FreePoolQuickAddSeed,
} from "../components/FreePoolWorkbench";
import {
  decodeSharedCharityPack,
  isCharityVaultEntry,
  MyCharityHub,
  type SharedCharityPack,
} from "../components/MyCharityHub";
import { SmartGateActionButton } from "../components/SevenGateStrip";
import { CHECKIN_TIP, hasDailyCheckin, signupBonusFacts } from "../components/StationZeroOpenDossier";
import {
  LatencyBadge,
  OfficialPriceScaleBar,
  ScoreRingGauge,
  SevenDimSparkBars,
  SevenGateBar,
} from "../components/MarketDataVisuals";
import {
  V3EmptyState,
  V3KpiStrip,
  V3PageHeader,
  V3SegmentedControl,
  V3Toolbar,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
import { usePageSeo } from "../lib/usePageSeo";

type FreeSortKey = "recommend" | "speed" | "scale";
type FreePageTab = "directory" | "hub" | "invoke";

const SORT_OPTIONS: ReadonlyArray<{ id: FreeSortKey; label: string }> = [
  { id: "recommend", label: "综合高稳" },
  { id: "speed", label: "延迟最快" },
  { id: "scale", label: "人气最旺" },
];

const FREE_FAMILY_OPTIONS: ReadonlyArray<{
  id: CharityFreeFamily;
  label: string;
}> = [
  { id: "all", label: "全部免费模型" },
  { id: "claude", label: "免费 Claude" },
  { id: "gpt", label: "免费 GPT" },
  { id: "deepseek", label: "免费 DeepSeek" },
  { id: "gemini", label: "免费 Gemini" },
  { id: "grok", label: "免费 Grok" },
];

const CHARITY_TIER_TABS: ReadonlyArray<{
  id: CharityCategory;
  label: string;
  hint: string;
}> = [
  { id: "all", label: "全部公益", hint: "优先展示含主力 $0 模型与可用 0 倍率公益组的开放站点" },
  { id: "full_charity", label: "真免费 · 0倍率组", hint: "提供普通用户可选的 0 倍率公益组，或 ≥3 款非玩具免费模型且 0 起充" },
  { id: "model_free", label: "有 $0 免费模型", hint: "回源核实存在 $0 按量对话模型的站点（主力模型置顶）" },
  { id: "signup_bonus", label: "注册体验金", hint: "新用户注册即送公开或实测体验额度（含商业试用站）" },
  { id: "checkin", label: "每日签到", hint: "开放注册且支持每日签到领额度的站点" },
  { id: "low_price_deal", label: "低价福利", hint: "免费/签到站同时提供低单价或 ≤¥1 试水门槛" },
];

const TIER_LABELS: Record<CharityTierTag, string> = {
  full_charity: "0倍率公益",
  model_free: "$0 模型",
  signup_bonus: "注册体验金",
  low_price_deal: "低价福利",
  checkin: "每日签到",
};

const TINY_FREE_MODEL_UI_RE =
  /(?:glm-4(?:\.\d)?v?-flash|qwen.*-(?:0\.5|1\.5|3|4|7|8)b|gemma|llama-3\.[12]-[138]b|nemotron|(?<![a-z])(?:mini|lite|nano|embedding|bge|rerank)(?![a-z]))/i;

function clipFreeModelName(raw: string): string {
  // Strip noisy vendor prefix like "deepseek-ai/" or "z-ai/" for crisp table scanning
  const cleaned = raw.replace(/^[a-z0-9._-]+\//i, "");
  return cleaned.length > 26 ? `${cleaned.slice(0, 25)}…` : cleaned;
}

const OFFICIAL_SETUP_HREF =
  "/setup?baseUrl=https://free.agentied.top&name=Agentied+%E5%85%AC%E7%9B%8A%E9%BB%91%E5%8D%A1";

const QWENGO_MCP_PROMPT = `请帮我创建一个「AI 免费算力防坑管家」应用，接入我配置好的 RelayPrice MCP 工具。
界面做成极简的 3 个快捷按钮卡片，回复全用大白话、只给直接能用的结论：

1. 按钮一【按软件领今日免费站】：
   让用户选择正在用的软件（Cursor / Claude Code / Cherry Studio / 其他）和想用的模型（DeepSeek / Claude / GPT），调用 recommend_lazy_free_pack 筛出此刻探活在线、最省事可注册的前 2 家公益站，标注快捷登录/日签等要点，并给出回跳比价网一键配置的链接。站方赠额须写“站方公告称”，并提醒勿传隐私密钥。

2. 按钮二【扔个网址 1 秒排雷】：
   用户输入任意中转站/公益站网址，调用 check_station_health 给出红绿灯结论（在线状态、是否暂停注册、有无风险预警或近期调价），如不可用或高风险自动补 2 个活体平替。

3. 按钮三【限流急救 / 算算花钱多便宜】：
   用户反馈免费站限流或想对比付费成本时，用日常档位（轻度聊天 / 每天写代码 2 小时 / 重度任务）调用 estimate_lazy_api_cost 从精选比价橱窗算清同负载最低月费，给出可复算比价单链接，并提示可用站内多站防断流池。`;

const NOTICE_REDEEM_RE = /(?:兑换码|cdk|加群|qq群|tg群|telegram|福利群|领码|兑换|邀请码|口令)/i;

function useDebouncedValue<T>(value: T, delayMs = 240): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall back to execCommand below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function parseTabFromSearch(searchStr: string): FreePageTab {
  const sp = new URLSearchParams(searchStr);
  const t = sp.get("tab");
  if (t === "invoke") return "invoke";
  if (t === "hub" || sp.get("pack")) return "hub";
  return "directory";
}

function parseCategoryFromSearch(searchStr: string): CharityCategory {
  const sp = new URLSearchParams(searchStr);
  const raw = (sp.get("freeCategory") || sp.get("cat") || "").trim().toLowerCase();
  if (
    raw === "full_charity" ||
    raw === "model_free" ||
    raw === "signup_bonus" ||
    raw === "low_price_deal" ||
    raw === "checkin"
  ) {
    return raw;
  }
  if (sp.get("onlyCheckin") === "1") return "checkin";
  return "all";
}

function parseFamilyFromSearch(searchStr: string): CharityFreeFamily {
  const sp = new URLSearchParams(searchStr);
  const raw = (sp.get("freeFamily") || sp.get("family") || "").trim().toLowerCase();
  if (raw === "claude" || raw === "gpt" || raw === "deepseek" || raw === "gemini" || raw === "grok") {
    return raw;
  }
  return "all";
}

function buildFreePageUrl(tab: FreePageTab, cat: CharityCategory, family: CharityFreeFamily = "all"): string {
  const sp = new URLSearchParams();
  if (tab === "invoke" || tab === "hub") sp.set("tab", tab);
  if (cat !== "all") sp.set("freeCategory", cat);
  if (family !== "all") sp.set("freeFamily", family);
  const qs = sp.toString();
  return qs ? `/free?${qs}` : "/free";
}

function isRecordClick(event: MouseEvent<HTMLElement>): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.detail > 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  if (
    target.closest(
      'a,button,input,label,select,textarea,summary,details,[contenteditable],[role="button"],[role="link"],[role="menu"],[role="menuitem"],[role="checkbox"],[tabindex]',
    )
  ) {
    return false;
  }
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
    const anchorInRow = sel.anchorNode ? event.currentTarget.contains(sel.anchorNode) : false;
    const focusInRow = sel.focusNode ? event.currentTarget.contains(sel.focusNode) : false;
    if (anchorInRow || focusInRow) return false;
  }
  return true;
}

function hasVaultApiKey(entry: VaultEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.apiKey && entry.apiKey.trim()) return true;
  return Boolean(Array.isArray(entry.keys) && entry.keys.some((k) => Boolean(k?.apiKey?.trim())));
}

function formatOauthProvider(raw: string): string {
  const s = raw.trim();
  if (/^linux\.?do$/i.test(s)) return "Linux.do";
  if (/^github$/i.test(s)) return "GitHub";
  if (/^telegram$/i.test(s)) return "TG";
  return s;
}

function hasNoticeRedeemHint(row: LeaderboardRow): boolean {
  const excerpt = row.dossier?.noticeExcerpt?.trim();
  if (!excerpt) return false;
  return NOTICE_REDEEM_RE.test(excerpt);
}

function clipShort(text: string, maxLen: number): string {
  const s = text.trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
}

function fmtPricePerM(val: number | null | undefined): string | null {
  if (val == null || !Number.isFinite(val) || val < 0) return null;
  if (val === 0) return "¥0";
  const digits = val >= 10 ? 1 : val >= 1 ? 2 : 3;
  return `¥${Number(val.toFixed(digits))}/M`;
}

/**
 * Extracts an honest trial bonus badge from station dossier / trial gate summary
 * without ever fabricating an amount.
 */
function extractTrialBadge(row: LeaderboardRow): string | null {
  const trialGate = row.passport?.gates?.find((g) => g.key === "trial" || g.gate === 6);
  const sources = [trialGate?.summary, trialGate?.detail, row.dossier?.noticeExcerpt].filter(
    (s): s is string => Boolean(s && s.trim()),
  );
  for (const text of sources) {
    const cnyMatch = text.match(
      /(注册送|新人送|送|赠|体验金|福利金)[^\d¥￥$]{0,6}[¥￥]\s*(\d+(?:\.\d{1,2})?)/i,
    );
    if (cnyMatch?.[2] && Number(cnyMatch[2]) > 0) {
      return `站方称送 ¥${Number(cnyMatch[2])}`;
    }
    const yuanMatch = text.match(
      /(注册送|新人送|送|赠|体验金|福利金)[^\d$]{0,6}(\d+(?:\.\d{1,2})?)\s*元/i,
    );
    if (yuanMatch?.[2] && Number(yuanMatch[2]) > 0) {
      return `站方称送 ¥${Number(yuanMatch[2])}`;
    }
    const usdMatch = text.match(
      /(注册送|新人送|送|赠|体验金|福利金)[^\d$]{0,6}\$\s*(\d+(?:\.\d{1,2})?)/i,
    );
    if (usdMatch?.[2] && Number(usdMatch[2]) > 0) {
      return `站方称送 $${Number(usdMatch[2])}`;
    }
  }
  return null;
}

function trialGift(row: LeaderboardRow) {
  const gift = signupBonusFacts(row.dossier?.signupBonus).primary;
  if (gift) return gift;
  const label = extractTrialBadge(row);
  return label
    ? {
        label,
        title: "根据站方公开试水门槛或公告提取，未实测到账",
        chipCls:
          "bg-amber-50 text-amber-800 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80",
        textCls: "text-amber-700 dark:text-amber-300",
      }
    : null;
}

function resolvePrimaryTier(row: LeaderboardRow): CharityTierTag | null {
  if (row.charityTier) return row.charityTier;
  const freeModels = row.freeProof?.freeModels ?? [];
  const freeGroups = row.freeProof?.freeGroups ?? [];
  const minTopup = row.dossier?.minTopupCny ?? null;
  if (freeGroups.length > 0 || (freeModels.length >= 3 && (minTopup == null || minTopup === 0))) {
    return "full_charity";
  }
  if (freeModels.length > 0) return "model_free";
  const bonus = row.dossier?.signupBonus;
  if ((bonus?.observedUsd ?? 0) > 0 || (bonus?.declaredUsd ?? 0) > 0) return "signup_bonus";
  const dsIn = row.deepseek?.inCny ?? null;
  const claudeIn = row.claude?.inCny ?? null;
  const gptIn = row.gpt?.inCny ?? null;
  const offPct = row.offPct ?? null;
  if (
    (dsIn != null && dsIn <= 0.5) ||
    (claudeIn != null && claudeIn <= 6) ||
    (gptIn != null && gptIn <= 4) ||
    (offPct != null && offPct >= 75) ||
    (minTopup != null && minTopup > 0 && minTopup <= 1)
  ) {
    return "low_price_deal";
  }
  if (hasDailyCheckin(row.dossier)) return "checkin";
  return null;
}

function resolveCleanDomainSync(
  row: LeaderboardRow,
  siteTokenMap: Record<string, string>,
): string | null {
  const rawDom = (row.domain || "").trim().toLowerCase();
  if (rawDom && rawDom.includes(".") && !isMaskedDomain(rawDom) && !rawDom.startsWith("rp_")) {
    return rawDom;
  }
  const siteId = row.siteToken || row.domain;
  const mapped = siteTokenMap[siteId];
  if (mapped && mapped.includes(".") && !isMaskedDomain(mapped) && !mapped.startsWith("rp_")) {
    return mapped.trim().toLowerCase();
  }
  const cached = getCachedReveal(siteId);
  if (
    cached?.domain &&
    cached.domain.includes(".") &&
    !isMaskedDomain(cached.domain) &&
    !cached.domain.startsWith("rp_")
  ) {
    return cached.domain.trim().toLowerCase();
  }
  return null;
}

function getDetailHref(row: LeaderboardRow): string {
  return `/s/${encodeURIComponent(row.siteToken || row.domain)}`;
}

function buildSetupHref(row: LeaderboardRow, cleanDom: string | null): string {
  const qs = new URLSearchParams();
  if (cleanDom) qs.set("baseUrl", `https://${cleanDom}`);
  const name = row.name || cleanDom || row.domainMasked || row.domain;
  if (name) qs.set("name", name);
  const firstFreeModel = row.freeProof?.freeModels?.[0];
  if (firstFreeModel) {
    qs.set("model", firstFreeModel);
    qs.set("rawModel", firstFreeModel);
  } else if (row.hasAnthropic) {
    qs.set("model", "claude-sonnet-5-5");
    qs.set("client", "claude_code");
  }
  const firstFreeGroup = row.freeProof?.freeGroups?.[0];
  if (firstFreeGroup) qs.set("group", firstFreeGroup);
  return `/setup?${qs.toString()}`;
}

/* ============================================================================
 * Compact inline SVG vendor brand marks (14px viewBox="0 0 24 24")
 * ZERO <defs> and ZERO id attributes to guarantee collision-free multi-row SVG.
 * ========================================================================== */

function DeepSeekBrandIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <path
        d="M20.5 10.6c-.9-2.8-3.6-4.8-6.9-4.8-2.9 0-5.4 1.6-6.7 4-.9-.6-2-.9-3.1-.7-.5.1-.7.7-.3 1.1.9.8 1.5 1.8 1.6 3.1.2 3.3 3.2 5.9 7.3 5.9 4.7 0 8.5-3.1 8.5-7 0-.6-.1-1.1-.4-1.6Z"
        fill="#3B82F6"
      />
      <circle cx="15.6" cy="11.4" r="1.25" fill="#FFFFFF" />
      <path d="M12.4 7.5c.4-1.5 1.6-2.5 3.1-2.7" stroke="#38BDF8" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function ClaudeBrandIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <g stroke="#D97757" strokeWidth="2.3" strokeLinecap="round">
        <line x1="12" y1="3" x2="12" y2="21" />
        <line x1="3" y1="12" x2="21" y2="12" />
        <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
        <line x1="18.4" y1="5.6" x2="5.6" y2="18.4" />
      </g>
      <circle cx="12" cy="12" r="2.3" fill="#D97757" />
    </svg>
  );
}

function GptBrandIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <g stroke="#10A37F" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3.2a4.3 4.3 0 0 1 3.9 2.5 4.3 4.3 0 0 1 4.4 5.5 4.3 4.3 0 0 1-1.7 5.2 4.3 4.3 0 0 1-5.7 3.8 4.3 4.3 0 0 1-6.2-.8 4.3 4.3 0 0 1-2.8-5.7 4.3 4.3 0 0 1 1.7-5.2A4.3 4.3 0 0 1 12 3.2Z" />
        <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" />
        <line x1="12" y1="8.4" x2="15.7" y2="5.9" />
        <line x1="15.1" y1="10.2" x2="19.6" y2="11.2" />
        <line x1="15.1" y1="13.8" x2="17.2" y2="17.6" />
        <line x1="12" y1="15.6" x2="8.3" y2="18.1" />
        <line x1="8.9" y1="13.8" x2="4.4" y2="12.8" />
        <line x1="8.9" y1="10.2" x2="6.8" y2="6.4" />
      </g>
    </svg>
  );
}

function GeminiBrandIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <path
        d="M12 2.2C12.8 7.5 16.5 11.2 21.8 12 16.5 12.8 12.8 16.5 12 21.8 11.2 16.5 7.5 12.8 2.2 12 7.5 11.2 11.2 7.5 12 2.2Z"
        fill="#7C3AED"
      />
      <path
        d="M12 7.8C12.4 10 14 11.6 16.2 12 14 12.4 12.4 14 12 16.2 11.6 14 10 12.4 7.8 12 10 11.6 11.6 10 12 7.8Z"
        fill="#C4B5FD"
      />
    </svg>
  );
}

function ClaudeCodeMiniIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <rect x="2.5" y="4" width="19" height="16" rx="3.5" stroke="currentColor" strokeWidth="2.1" />
      <path d="M7.5 9.5 10.8 12 7.5 14.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="12.8" y1="14.5" x2="16.8" y2="14.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

function detectVendors(row: LeaderboardRow) {
  const freeModels = row.freeProof?.freeModels ?? [];
  return {
    deepseek: row.deepseek != null || freeModels.some((m) => /deepseek/i.test(m)),
    claude: row.claude != null || freeModels.some((m) => /claude/i.test(m)),
    gpt: row.gpt != null || freeModels.some((m) => /(?:^|[^a-z])(gpt|o1|o3|o4|chatgpt)/i.test(m)),
    gemini: freeModels.some((m) => /gemini/i.test(m)),
    claudeCode: Boolean(row.hasAnthropic),
  };
}

interface BenefitChip {
  key: string;
  label: string;
  title?: string;
  cls: string;
  icon?: "gift" | "checkin";
}

/**
 * First-glance honest Col 2 builder:
 * - Line 1: Shows ACTUAL free model names (up to 3 flagship/real models) instead of opaque "+5款免费模型".
 *   If all $0 models are official-free tiny models (glm-4-flash/qwen-8b), explicitly labels "仅官免小模型".
 *   If no $0 models exist, honestly labels "体验金 · 无 0 元模型".
 * - Line 2: Signup bonus / verification truth ("本站实测可调" vs "公开标 $0·待实测") / claim requirements.
 */
function buildFreeBenefitSummary(row: LeaderboardRow, activeCategory: CharityCategory): {
  chips: BenefitChip[];
  metaText: string;
} {
  const chips: BenefitChip[] = [];
  const gift = trialGift(row);
  const freeModels = row.freeProof?.freeModels ?? [];
  const freeGroups = row.freeProof?.freeGroups ?? [];
  const nonTinyModels = freeModels.filter((m) => !TINY_FREE_MODEL_UI_RE.test(m));
  const tinyOnly = freeModels.length > 0 && nonTinyModels.length === 0;
  const checkinSupported = hasDailyCheckin(row.dossier);
  const minTopupCny = row.dossier?.minTopupCny ?? null;
  const noticeRedeem = hasNoticeRedeemHint(row);
  const isLiveVerified =
    row.verifLevel === "L2+" ||
    row.verifLevel === "L4+" ||
    Boolean(row.liveBench?.probe && row.liveBench.probe.n7d >= 6);

  if (nonTinyModels.length > 0) {
    // Surface actual free flagship/non-tiny model names directly!
    const topModels = nonTinyModels.slice(0, 3);
    topModels.forEach((slug, i) => {
      chips.push({
        key: `fm-${i}-${slug}`,
        label: clipFreeModelName(slug),
        title: `公开价表核实 $0 模型：${slug}（点击展开可一键复制）`,
        cls: "font-mono bg-emerald-50 text-emerald-800 ring-emerald-200/90 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/80",
      });
    });
    const extraCount = freeModels.length - topModels.length;
    if (extraCount > 0) {
      chips.push({
        key: "fm-more",
        label: `+${extraCount}款`,
        title: `全部免费模型：${freeModels.join("、")}`,
        cls: "bg-slate-100 text-slate-600 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
      });
    }
  } else if (tinyOnly) {
    chips.push({
      key: "tiny-only",
      label: `仅官免小模型 · ${clipFreeModelName(freeModels[0]!)}`,
      title: `仅检出官方免费轻量模型：${freeModels.join("、")}（不含主力旗舰模型）`,
      cls: "bg-slate-100 text-slate-600 ring-slate-200/90 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    });
    if (gift) {
      chips.push({
        key: "gift-sec",
        label: gift.label,
        title: gift.title,
        cls: `font-mono tnum ${gift.chipCls}`,
        icon: "gift",
      });
    }
  } else if (freeGroups.length > 0) {
    chips.push({
      key: "grp-only",
      label: `0倍率组 · ${clipShort(freeGroups[0]!, 14)}`,
      title: `已核实可用 0 倍率公益分组：${freeGroups.join("、")}`,
      cls: "bg-teal-50 text-teal-800 ring-teal-200/90 dark:bg-teal-950/55 dark:text-teal-300 dark:ring-teal-800/80",
    });
    if (gift) {
      chips.push({
        key: "gift-sec",
        label: gift.label,
        title: gift.title,
        cls: `font-mono tnum ${gift.chipCls}`,
        icon: "gift",
      });
    }
  } else if (gift) {
    chips.push({
      key: "gift-only",
      label: gift.label,
      title: `${gift.title}（未检出 $0 永久免费模型，属注册体验金）`,
      cls: `font-mono tnum ${gift.chipCls}`,
      icon: "gift",
    });
    chips.push({
      key: "no-zero-model",
      label: "无 $0 免费模型",
      cls: "bg-slate-100 text-slate-500 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
    });
  } else if (checkinSupported) {
    chips.push({
      key: "checkin",
      label: "每日签到领额度",
      title: CHECKIN_TIP,
      cls: "bg-slate-100 text-slate-700 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
      icon: "checkin",
    });
  }

  // Line 2: Honest claim & truth metadata
  const metaParts: string[] = [];
  if (nonTinyModels.length > 0 && gift) {
    metaParts.push(gift.label);
  }
  if (freeModels.length > 0 || freeGroups.length > 0) {
    metaParts.push(isLiveVerified ? "本站实测过通" : "公开标 $0·防限流建议实测");
  } else {
    metaParts.push(isLiveVerified ? "体验金·已验真" : "体验金·公开抓取");
  }
  if (checkinSupported && activeCategory !== "checkin") {
    metaParts.push("可日签");
  }
  if (noticeRedeem) {
    metaParts.push("需留意公告/领码");
  } else if (minTopupCny != null && minTopupCny > 0) {
    metaParts.push(`付费起充 ¥${minTopupCny}`);
  } else if (minTopupCny === 0) {
    metaParts.push("0元起试");
  }

  return {
    chips,
    metaText: metaParts.join(" · "),
  };
}

function pickPrimaryModelFamilyIcon(slug: string) {
  const s = slug.toLowerCase();
  if (s.includes("claude")) return <ClaudeBrandIcon />;
  if (/(?:^|[^a-z])(gpt|o1|o3|o4|chatgpt)/i.test(s)) return <GptBrandIcon />;
  if (s.includes("deepseek")) return <DeepSeekBrandIcon />;
  if (s.includes("gemini")) return <GeminiBrandIcon />;
  return null;
}

function matchesFreeFamilySlug(slug: string, family: CharityFreeFamily): boolean {
  if (family === "all") return true;
  const s = slug.toLowerCase();
  if (TINY_FREE_MODEL_UI_RE.test(s)) return false;
  if (family === "claude") return s.includes("claude");
  if (family === "gpt") return /gpt-6|gpt-5(?!-mini|-nano)|gpt-4o(?!-mini)/.test(s);
  if (family === "deepseek") return /deepseek-(?:v4|v3|r1(?!-distill)|chat|reasoner|flash)/.test(s) || s.includes("deepseek/");
  if (family === "gemini") return /gemini-(?:4|3\.[5-9]|2\.5)/.test(s);
  if (family === "grok") return /grok-(?:4|3)/.test(s);
  return true;
}

/**
 * Hero Focal-Point Cell ("能免费用什么"):
 * - Line 1: Bold dark headline free model(s) — when a specific family (e.g. Gemini) is selected,
 *   ALWAYS promotes models matching that family to the very front!
 * - Line 2: Plain-Chinese claim rule ("切 [xxx] 组 0元用 · 可日签"), zero boilerplate repetition.
 */
function renderHeroFreeOffer(row: LeaderboardRow, activeFamily: CharityFreeFamily = "all") {
  const gift = trialGift(row);
  const freeModels = row.freeProof?.freeModels ?? [];
  const freeGroups = row.freeProof?.freeGroups ?? [];
  const rawNonTiny = freeModels.filter((m) => !TINY_FREE_MODEL_UI_RE.test(m));
  const nonTinyModels =
    activeFamily === "all"
      ? rawNonTiny
      : [
          ...rawNonTiny.filter((m) => matchesFreeFamilySlug(m, activeFamily)),
          ...rawNonTiny.filter((m) => !matchesFreeFamilySlug(m, activeFamily)),
        ];
  const tinyOnly = freeModels.length > 0 && nonTinyModels.length === 0;
  const checkinSupported = hasDailyCheckin(row.dossier);
  const noticeRedeem = hasNoticeRedeemHint(row);

  const claimParts: string[] = [];
  if (freeGroups.length > 0) {
    claimParts.push(`切 [${clipShort(freeGroups[0]!, 14)}] 组 0元用`);
  } else if (nonTinyModels.length > 0) {
    claimParts.push("公开 $0 按量直用");
  }
  if (nonTinyModels.length > 0 && gift) {
    claimParts.push(gift.label);
  }
  if (checkinSupported) {
    claimParts.push("可日签");
  }
  if (noticeRedeem) {
    claimParts.push("需看公告/领码");
  }

  if (nonTinyModels.length > 0) {
    const first = nonTinyModels[0]!;
    const second = nonTinyModels[1];
    const restCount = freeModels.length - (second ? 2 : 1);
    return (
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 leading-snug">
          {pickPrimaryModelFamilyIcon(first)}
          <span
            title={`免费模型：${freeModels.join("、")}`}
            className="font-mono text-[13.5px] font-bold tracking-tight text-slate-950 dark:text-white"
          >
            {clipFreeModelName(first)}
          </span>
          {second && (
            <span className="font-mono text-[12px] font-medium text-slate-500 dark:text-slate-400">
              · {clipFreeModelName(second)}
            </span>
          )}
          {restCount > 0 && (
            <span
              title={`共 ${freeModels.length} 款免费模型：${freeModels.join("、")}`}
              className="rounded bg-emerald-50 px-1.5 py-px font-mono text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              +{restCount}款
            </span>
          )}
        </div>
        {claimParts.length > 0 && (
          <p className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
            {freeGroups.length > 0 ? (
              <>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                  {claimParts[0]}
                </span>
                {claimParts.length > 1 && ` · ${claimParts.slice(1).join(" · ")}`}
              </>
            ) : (
              claimParts.join(" · ")
            )}
          </p>
        )}
      </div>
    );
  }

  if (tinyOnly) {
    return (
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12.5px] font-medium text-slate-500 dark:text-slate-400">
            仅官免小模型 · {clipFreeModelName(freeModels[0]!)}
          </span>
          {gift && (
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono text-[11px] font-semibold ring-1 ${gift.chipCls}`}>
              <Gift className="h-3 w-3 shrink-0" />
              {gift.label}
            </span>
          )}
        </div>
        <p className="truncate text-[11px] text-slate-400 dark:text-slate-500">
          {claimParts.filter((p) => p !== "公开 $0 按量直用").join(" · ") || "不含 Claude / GPT 主力免费模型"}
        </p>
      </div>
    );
  }

  if (freeGroups.length > 0) {
    return (
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[13px] font-bold text-teal-800 dark:text-teal-300">
            0倍率组 · {clipShort(freeGroups[0]!, 18)}
          </span>
          {gift && (
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono text-[11px] font-semibold ring-1 ${gift.chipCls}`}>
              <Gift className="h-3 w-3 shrink-0" />
              {gift.label}
            </span>
          )}
        </div>
        <p className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
          {claimParts.slice(1).join(" · ") || "注册后切换该分组免扣费"}
        </p>
      </div>
    );
  }

  if (gift) {
    return (
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[13px] font-bold text-amber-700 dark:text-amber-300">
            <Gift className="h-3.5 w-3.5 shrink-0" />
            {gift.label}
          </span>
          <span className="text-[11px] text-slate-400 dark:text-slate-500">无 $0 免费模型</span>
        </div>
        <p className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
          {[checkinSupported ? "可日签" : "", noticeRedeem ? "需看公告/领码" : "", "一次性注册体验金"]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-0.5">
      <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-slate-800 dark:text-slate-200">
        <CalendarCheck className="h-3.5 w-3.5 text-slate-500" />
        每日签到领额度
      </span>
      <p className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
        开放注册 · 登录后每日签到领取
      </p>
    </div>
  );
}

export function FreeWelfarePage() {
  usePageSeo({
    title: "免费 AI API 中转站与福利公益池实测 · 每日更新 | 中转雷达",
    description:
      "实时汇总免费 AI API 中转站与福利公益池：完全公益 0 倍率组、免费对话模型、注册体验金、超低价福利与每日签到渠道，标注每站免费额度与使用限制。",
    canonicalPath: "/free",
  });

  const { vault, unifiedProfile, siteTokenMap, authToken, authUnlocked, companionExtVersion, compare } = useAppStore();
  const searchStr = useSearch();
  const [, setLocation] = useLocation();

  // Workspace tab, charity tier & free model family state synced with URL
  const [activeTab, setActiveTab] = useState<FreePageTab>(() => parseTabFromSearch(searchStr));
  const [freeCategory, setFreeCategory] = useState<CharityCategory>(() => parseCategoryFromSearch(searchStr));
  const [freeFamily, setFreeFamily] = useState<CharityFreeFamily>(() => parseFamilyFromSearch(searchStr));
  const [quickAddSeed, setQuickAddSeed] = useState<FreePoolQuickAddSeed | null>(null);
  const [hubFocusDomain, setHubFocusDomain] = useState<string | null>(null);
  const [hubCaptureOpen, setHubCaptureOpen] = useState(false);
  const [selectedDirIds, setSelectedDirIds] = useState<string[]>([]);
  const [dirBatchSaving, setDirBatchSaving] = useState(false);
  const [dirDockNotice, setDirDockNotice] = useState<string | null>(null);
  const [incomingPack, setIncomingPack] = useState<SharedCharityPack | null>(() => {
    const sp = new URLSearchParams(searchStr);
    return decodeSharedCharityPack(sp.get("pack"));
  });

  const charityVaultCount = useMemo(() => {
    const c = vault.filter(isCharityVaultEntry).length;
    return c > 0 ? c : vault.length;
  }, [vault]);

  useEffect(() => {
    setActiveTab(parseTabFromSearch(searchStr));
    setFreeCategory(parseCategoryFromSearch(searchStr));
    setFreeFamily(parseFamilyFromSearch(searchStr));
    const sp = new URLSearchParams(searchStr);
    const decoded = decodeSharedCharityPack(sp.get("pack"));
    if (decoded) setIncomingPack(decoded);
  }, [searchStr]);

  const switchTab = useCallback(
    (next: FreePageTab) => {
      setActiveTab(next);
      setLocation(buildFreePageUrl(next, freeCategory, freeFamily), { replace: true });
    },
    [setLocation, freeCategory, freeFamily],
  );

  // Compact secondary filter & sort state
  const [onlyOauth, setOnlyOauth] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [sort, setSort] = useState<FreeSortKey>("recommend");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  // Unified inline detail expansion (matches MarketPage's 详情 ∨ behavior)
  const [expandedSiteId, setExpandedSiteId] = useState<string | null>(null);
  const [copiedModelKey, setCopiedModelKey] = useState<string | null>(null);

  // Collapsible Qwen Go / Remote MCP drawer (0px when closed; auto-opens on #mcp or ?mcp=1)
  const [showMcpPanel, setShowMcpPanel] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.location.hash === "#mcp" || new URLSearchParams(window.location.search).get("mcp") === "1";
  });
  const [copiedMcpUrl, setCopiedMcpUrl] = useState<"idle" | "ok" | "fail">("idle");
  const [copiedMcpPrompt, setCopiedMcpPrompt] = useState<"idle" | "ok" | "fail">("idle");
  const [showPromptText, setShowPromptText] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncMcpPanelFromLocation = () => {
      const wantsOpen =
        window.location.hash === "#mcp" ||
        new URLSearchParams(window.location.search).get("mcp") === "1";
      if (wantsOpen) {
        setShowMcpPanel(true);
        requestAnimationFrame(() => {
          document.getElementById("mcp")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
      }
    };
    syncMcpPanelFromLocation();
    window.addEventListener("hashchange", syncMcpPanelFromLocation);
    return () => window.removeEventListener("hashchange", syncMcpPanelFromLocation);
  }, [searchStr]);

  const mcpEndpointUrl =
    typeof window !== "undefined" && window.location.origin
      ? `${window.location.origin}/mcp`
      : "https://agentied.work/mcp";

  const handleCopyMcpUrl = async () => {
    const ok = await copyTextSafe(mcpEndpointUrl);
    setCopiedMcpUrl(ok ? "ok" : "fail");
    setTimeout(() => setCopiedMcpUrl("idle"), 2000);
  };

  const handleCopyMcpPrompt = async () => {
    const ok = await copyTextSafe(QWENGO_MCP_PROMPT);
    setCopiedMcpPrompt(ok ? "ok" : "fail");
    if (!ok) setShowPromptText(true);
    setTimeout(() => setCopiedMcpPrompt("idle"), 2000);
  };

  useEffect(() => {
    setExpandedSiteId(null);
  }, [page, freeCategory, freeFamily]);

  // Compact identity popover state (closed by default)
  const hasUnifiedIdentity = Boolean(
    unifiedProfile.email.trim() || unifiedProfile.masterPassword.trim(),
  );
  const [showIdentityPanel, setShowIdentityPanel] = useState(false);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [quickEmail, setQuickEmail] = useState(unifiedProfile.email);
  const [quickPassword, setQuickPassword] = useState(unifiedProfile.masterPassword);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [savedIdentityTip, setSavedIdentityTip] = useState(false);

  // Per-station transient feedback
  const [savingMap, setSavingMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setQuickEmail(unifiedProfile.email);
    setQuickPassword(unifiedProfile.masterPassword);
  }, [unifiedProfile.email, unifiedProfile.masterPassword]);

  const debouncedQ = useDebouncedValue(q.trim(), 240);

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: [
      "free-welfare-stations",
      freeCategory,
      freeFamily,
      sort,
      onlyOauth,
      onlyClaudeCode,
      onlyVerified,
      debouncedQ,
      page,
    ],
    queryFn: () =>
      fetchLeaderboard({
        tier: "priced",
        onlyFree: true,
        freeCategory,
        freeFamily,
        onlyOauth: onlyOauth || undefined,
        onlyClaudeCode: onlyClaudeCode || undefined,
        onlyVerified: onlyVerified || undefined,
        sort,
        q: debouncedQ || undefined,
        page,
      }),
    staleTime: 60_000,
    retry: (count, err) =>
      !(
        err instanceof ApiError &&
        (err.status === 401 ||
          err.status === 403 ||
          err.status === 429 ||
          err.code === "auth_required" ||
          err.code === "pagination_limit")
      ) && count < 2,
  });

  const rows = data?.rows ?? [];
  const pagination = data?.pagination;
  const totalMatched = pagination?.total ?? 0;
  const totalPages = Math.max(1, pagination?.totalPages ?? 1);
  const lastFamilyCountsRef = useRef(data?.freeFamilyCounts);
  if (data?.freeFamilyCounts) lastFamilyCountsRef.current = data.freeFamilyCounts;
  const lastCategoryCountsRef = useRef(data?.freeCategoryCounts);
  if (data?.freeCategoryCounts) lastCategoryCountsRef.current = data.freeCategoryCounts;

  const categoryCounts = data?.freeCategoryCounts ?? lastCategoryCountsRef.current;
  const familyCounts = data?.freeFamilyCounts ?? lastFamilyCountsRef.current;
  const totalFreeCorpus = familyCounts?.all ?? categoryCounts?.all ?? totalMatched;

  const vaultByDomain = useMemo(() => {
    const map = new Map<string, VaultEntry>();
    for (const item of vault) {
      map.set(item.domain.trim().toLowerCase(), item);
    }
    return map;
  }, [vault]);

  const poolReadyCount = useMemo(
    () => vault.filter((v) => hasVaultApiKey(v)).length,
    [vault],
  );

  const isAuthBlocked =
    isError &&
    error instanceof ApiError &&
    (error.status === 401 ||
      error.status === 403 ||
      error.code === "auth_required" ||
      error.code === "pagination_limit");

  const hasSecondaryFilter = onlyOauth || onlyClaudeCode || onlyVerified || Boolean(q.trim());

  const resetSecondaryFilters = () => {
    setOnlyOauth(false);
    setOnlyClaudeCode(false);
    setOnlyVerified(false);
    setQ("");
    setPage(1);
  };

  const resetAllFilters = () => {
    setFreeCategory("all");
    setFreeFamily("all");
    resetSecondaryFilters();
    setSort("recommend");
    setLocation(buildFreePageUrl(activeTab, "all", "all"), { replace: true });
  };

  const handleSelectCategory = (next: CharityCategory) => {
    if (next === freeCategory) return;
    setFreeCategory(next);
    setPage(1);
    setExpandedSiteId(null);
    setLocation(buildFreePageUrl(activeTab, next, freeFamily), { replace: true });
  };

  const handleSelectFamily = (next: CharityFreeFamily) => {
    if (next === freeFamily) return;
    setFreeFamily(next);
    setPage(1);
    setExpandedSiteId(null);
    setLocation(buildFreePageUrl(activeTab, freeCategory, next), { replace: true });
  };

  const toggleExpand = useCallback((siteId: string) => {
    setExpandedSiteId((prev) => (prev === siteId ? null : siteId));
  }, []);

  const handleCopyModel = useCallback(async (copyKey: string, text: string) => {
    const ok = await copyTextSafe(text);
    if (!ok) return;
    setCopiedModelKey(copyKey);
    setTimeout(() => {
      setCopiedModelKey((prev) => (prev === copyKey ? null : prev));
    }, 1600);
  }, []);

  const handleCopyUnifiedEmail = async () => {
    const emailVal = unifiedProfile.email.trim() || unifiedProfile.username.trim();
    if (!emailVal) return;
    const ok = await copyTextSafe(emailVal);
    if (ok) {
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1800);
    }
  };

  const handleSaveQuickIdentity = (e: FormEvent) => {
    e.preventDefault();
    const emailClean = quickEmail.trim();
    const pwdClean = quickPassword.trim();
    if (!emailClean && !pwdClean) return;
    appStore.updateUnifiedProfile({
      email: emailClean,
      masterPassword: pwdClean,
      perSiteDerived: true,
    });
    setEditingIdentity(false);
    setSavedIdentityTip(true);
    setTimeout(() => setSavedIdentityTip(false), 2200);
  };

  const handleOpenOutbound = async (row: LeaderboardRow) => {
    const siteId = row.siteToken || row.domain;
    const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
    const cached = getCachedReveal(siteId);
    if (cached?.goUrl) {
      window.open(cached.goUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (cleanDom) {
      window.open(`https://${cleanDom}`, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const rev = await revealSite(siteId, "visit");
      appStore.rememberSiteToken(siteId, rev.domain);
      window.open(rev.goUrl || rev.baseUrl || `https://${rev.domain}`, "_blank", "noopener,noreferrer");
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403 || err.code === "auth_required")
      ) {
        appStore.openAuthGate("登录后即可解锁真实网址并一键直达公益站", "register");
        return;
      }
      appStore.openMiniBrowser(row.domain, row.name || row.domainMasked || row.domain, row.siteToken);
    }
  };

  const handleAddToPool = async (row: LeaderboardRow) => {
    const siteId = row.siteToken || row.domain;
    const displayName = row.name || row.domainMasked || row.domain;
    const checkinSupported = hasDailyCheckin(row.dossier);
    let cleanDom = resolveCleanDomainSync(row, siteTokenMap);

    if (cleanDom && hasVaultApiKey(vaultByDomain.get(cleanDom))) {
      switchTab("invoke");
      return;
    }

    if (!cleanDom) {
      setSavingMap((prev) => ({ ...prev, [siteId]: true }));
      try {
        const rev = await revealSite(siteId, "register");
        if (rev.domain && rev.domain.includes(".") && !isMaskedDomain(rev.domain)) {
          cleanDom = rev.domain.trim().toLowerCase();
          appStore.rememberSiteToken(siteId, cleanDom);
        }
      } catch (err) {
        setSavingMap((prev) => ({ ...prev, [siteId]: false }));
        if (
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403 || err.code === "auth_required")
        ) {
          appStore.openAuthGate("登录后即可解锁真实网址并一键接入站内多站聚合池", "register");
          return;
        }
        setQuickAddSeed({
          name: displayName,
          baseUrl: "",
          model: row.hasAnthropic ? "claude-sonnet-5-5" : "deepseek-v4.1-flash",
          protocol: row.hasAnthropic ? "anthropic" : "openai",
        });
        switchTab("invoke");
        return;
      } finally {
        setSavingMap((prev) => ({ ...prev, [siteId]: false }));
      }
    }

    if (!cleanDom) {
      setQuickAddSeed({
        name: displayName,
        baseUrl: "",
        model: row.hasAnthropic ? "claude-sonnet-5-5" : "deepseek-v4.1-flash",
        protocol: row.hasAnthropic ? "anthropic" : "openai",
      });
      switchTab("invoke");
      return;
    }

    const existing = vaultByDomain.get(cleanDom);
    if (hasVaultApiKey(existing)) {
      switchTab("invoke");
      return;
    }

    const derivedPassword = resolveManagedSitePassword(unifiedProfile, cleanDom);
    const unifiedEmail = unifiedProfile.email.trim() || unifiedProfile.username.trim();
    const trialBadge = trialGift(row)?.label;
    const freeModelHint = row.freeProof?.freeModels?.[0];
    const freeGroupHint = row.freeProof?.freeGroups?.[0];
    const defaultNote = [
      freeGroupHint ? `0倍率组 [${freeGroupHint}]` : "公益免费站",
      checkinSupported ? "可每日签到" : "",
      trialBadge || "",
    ]
      .filter(Boolean)
      .join(" · ");

    const entryPayload: Omit<VaultEntry, "savedAt"> & { checkinSupported?: boolean } = {
      domain: cleanDom,
      name: (existing?.name || row.name || cleanDom).trim(),
      baseUrl: existing?.baseUrl || `https://${cleanDom}`,
      apiKey: existing?.apiKey || "",
      note: existing?.note || defaultNote,
      model: existing?.model || freeModelHint || (row.hasAnthropic ? "claude-sonnet-5-5" : "deepseek-v4.1-flash"),
      protocol: existing?.protocol || (row.hasAnthropic ? "anthropic" : "openai"),
      tag: existing?.tag || "免费试",
      status: existing?.status || "registered",
      accountEmail: existing?.accountEmail || unifiedEmail || undefined,
      accountUsername: existing?.accountUsername || unifiedProfile.username.trim() || undefined,
      accountSecret: existing?.accountSecret || derivedPassword || undefined,
      loginMethod:
        existing?.loginMethod ||
        (row.dossier?.oauthProviders && row.dossier.oauthProviders.length > 0 ? "github" : "email"),
      ...(checkinSupported ? { checkinSupported: true } : {}),
    };

    appStore.upsertVault(entryPayload);

    if (authToken && authUnlocked) {
      void saveEncryptedSiteBundle(
        cleanDom,
        {
          domain: cleanDom,
          email: entryPayload.accountEmail,
          username: entryPayload.accountUsername,
          password: entryPayload.accountSecret,
          apiKey: entryPayload.apiKey || undefined,
          notes: entryPayload.note,
        },
        authToken,
      );
    }

    setHubFocusDomain(cleanDom);
    switchTab("hub");
  };

  const renderVendorEcoLine = (row: LeaderboardRow) => {
    const freeGroups = row.freeProof?.freeGroups ?? [];
    const formattedOauth = (row.dossier?.oauthProviders ?? [])
      .filter((p) => Boolean(p && p.trim()))
      .map(formatOauthProvider);
    const primaryTier = resolvePrimaryTier(row);
    const hasRank = row.trafficRank != null && row.trafficRank > 0;
    const parts: string[] = [];
    if (formattedOauth.length > 0) parts.push(`${formattedOauth.slice(0, 2).join(" / ")} 登录`);
    if (row.hasAnthropic) parts.push("支持 Claude Code");
    if (hasRank) parts.push(fmtRank(row.trafficRank!));

    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
        {freeGroups.length > 0 ? (
          <span
            title={`普通账号可选的 0 倍率公益分组：${freeGroups.join("、")}`}
            className="inline-flex items-center rounded bg-teal-50 px-1.5 py-px font-mono text-[10.5px] font-semibold text-teal-800 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/80"
          >
            0倍率组 · {clipShort(freeGroups[0]!, 14)}
          </span>
        ) : primaryTier ? (
          <span className="font-medium text-slate-600 dark:text-slate-300">
            {TIER_LABELS[primaryTier]}
          </span>
        ) : null}
        {parts.length > 0 && <span className="truncate">{parts.join(" · ")}</span>}
      </div>
    );
  };

  const renderBenefitCell = (row: LeaderboardRow) => {
    const { chips, metaText } = buildFreeBenefitSummary(row, freeCategory);
    return (
      <div className="min-w-0 space-y-1">
        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((c) => (
              <span
                key={c.key}
                title={c.title}
                className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-[1.5px] text-[11px] font-medium ring-1 ${c.cls}`}
              >
                {c.icon === "gift" && <Gift className="h-3 w-3 shrink-0" />}
                {c.icon === "checkin" && <CalendarCheck className="h-3 w-3 shrink-0" />}
                <span className="truncate">{c.label}</span>
              </span>
            ))}
          </div>
        )}
        {metaText && (
          <p className="truncate text-[11px] leading-snug text-slate-500 dark:text-slate-400">
            {metaText}
          </p>
        )}
      </div>
    );
  };

  const renderClaimGuidePanel = (
    row: LeaderboardRow,
    siteId: string,
    cleanDom: string | null,
    detailHref: string,
    inPoolWithKey: boolean,
    isSaving: boolean,
  ) => {
    const checkinSupported = hasDailyCheckin(row.dossier);
    const gift = trialGift(row);
    const freeModels = row.freeProof?.freeModels ?? [];
    const freeGroups = row.freeProof?.freeGroups ?? [];
    const oauthFormatted = (row.dossier?.oauthProviders ?? [])
      .filter((p) => Boolean(p && p.trim()))
      .map(formatOauthProvider);
    const minTopupCny = row.dossier?.minTopupCny;
    const emailVerify = row.dossier?.emailVerify ?? row.passport?.emailVerify;
    const turnstile = row.dossier?.turnstile ?? row.passport?.turnstile;
    const trialGate = row.passport?.gates?.find((g) => g.key === "trial" || g.gate === 6);
    const trialSummary = trialGate?.summary?.trim() || "";
    const trialDetail = trialGate?.detail?.trim() || "";
    const noticeExcerpt = row.dossier?.noticeExcerpt?.trim() || "";
    const displayName = row.name || row.domainMasked || row.domain;
    const setupHref = buildSetupHref(row, cleanDom);
    const gate1Item = row.passport?.gates?.find((g) => g.gate === 1 || g.key === "window");
    const effectiveGate1Policy = !row.passport || gate1Item?.expired ? "UNKNOWN" : row.passport.gate1Policy;
    const isOutboundGate =
      effectiveGate1Policy === "BLOCKED" ||
      effectiveGate1Policy === "CF_SHIELD" ||
      effectiveGate1Policy === "REDIRECT" ||
      effectiveGate1Policy === "TIMEOUT";
    const step1Label = isOutboundGate
      ? effectiveGate1Policy === "TIMEOUT"
        ? "尝试访问官网注册并创建 API Key"
        : "直达官网注册并创建 API Key"
      : effectiveGate1Policy === "OPEN"
        ? "站内预览注册并创建 API Key"
        : effectiveGate1Policy === "COMPANION"
          ? "伴侣真窗注册并创建 API Key"
          : "站内开窗注册并创建 API Key";

    const dsInStr = fmtPricePerM(row.deepseek?.inCny);
    const claudeInStr = fmtPricePerM(row.claude?.inCny);
    const gptInStr = fmtPricePerM(row.gpt?.inCny);
    const priceRefs = [
      dsInStr ? `DeepSeek ${dsInStr}` : null,
      claudeInStr ? `Claude ${claudeInStr}` : null,
      gptInStr ? `GPT ${gptInStr}` : null,
    ].filter((x): x is string => Boolean(x));

    const onboardingFacts: string[] = [
      row.dossier?.registrationEnabled === true || row.passport?.registrationEnabled === true
        ? "开放注册"
        : "注册状态待确认",
      emailVerify === false ? "免邮箱验证" : emailVerify === true ? "需邮箱验证" : "",
      turnstile === true ? "含人机校验" : "",
      oauthFormatted.length > 0 ? `快捷登录：${oauthFormatted.join(" / ")}` : "",
      minTopupCny != null ? `起充门槛：${minTopupCny === 0 ? "0 元" : `¥${minTopupCny}`}` : "",
      checkinSupported ? "支持每日签到" : "",
    ].filter(Boolean);

    return (
      <div className="min-w-0 bg-slate-50/75 px-3.5 py-3 text-xs sm:px-4 dark:bg-slate-950/60">
        {/* 2-Column Hairline Detail Grid (Zero Nested Cards) */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-0 lg:divide-x lg:divide-slate-200/80 dark:lg:divide-slate-800">
          {/* Left Column: 免费权益与开户门槛 */}
          <div className="min-w-0 space-y-3 lg:col-span-7 lg:pr-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-slate-900 dark:text-white">
                免费权益与开户门槛
              </h3>
              <SevenGateBar passport={row.passport} />
            </div>

            {/* Free Chat Models (Copyable Monospace Pills) */}
            {freeModels.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  免费对话模型（点击复制模型 ID）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {freeModels.map((modelId) => {
                    const cKey = `${siteId}:m:${modelId}`;
                    const copied = copiedModelKey === cKey;
                    return (
                      <button
                        key={modelId}
                        type="button"
                        onClick={() => void handleCopyModel(cKey, modelId)}
                        title={copied ? "已复制模型 ID" : `点击复制 ${modelId}`}
                        className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          copied
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "border-slate-200/90 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-700 dark:hover:text-emerald-300"
                        }`}
                      >
                        <span className="truncate">{modelId}</span>
                        {copied ? (
                          <Check className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="h-2.5 w-2.5 shrink-0 text-slate-400" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 0-Ratio Charity Groups */}
            {freeGroups.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  0 倍率公益分组（下单或建 Key 时选择对应分组）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {freeGroups.map((grp) => {
                    const cKey = `${siteId}:g:${grp}`;
                    const copied = copiedModelKey === cKey;
                    return (
                      <button
                        key={grp}
                        type="button"
                        onClick={() => void handleCopyModel(cKey, grp)}
                        title={copied ? "已复制分组名" : `点击复制分组名 ${grp}`}
                        className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          copied
                            ? "border-teal-300 bg-teal-50 text-teal-700 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                            : "border-teal-200/80 bg-teal-50/60 text-teal-800 hover:border-teal-300 dark:border-teal-800/80 dark:bg-teal-950/40 dark:text-teal-300"
                        }`}
                      >
                        <span className="truncate">{grp}</span>
                        {copied ? (
                          <Check className="h-3 w-3 shrink-0" />
                        ) : (
                          <Copy className="h-2.5 w-2.5 shrink-0 opacity-60" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Onboarding & Registration Facts */}
            <div className="space-y-1 border-t border-slate-200/70 pt-2.5 dark:border-slate-800/80">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-slate-700 dark:text-slate-200">
                {onboardingFacts.map((fact, i) => (
                  <span key={fact} className="inline-flex items-center gap-2">
                    {i > 0 && <span className="text-slate-300 dark:text-slate-700">·</span>}
                    <span>{fact}</span>
                  </span>
                ))}
              </div>

              {(gift || trialSummary || trialDetail) && (
                <div className="flex items-start gap-1.5 pt-1 text-[11.5px] text-slate-700 dark:text-slate-200">
                  <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <p className="min-w-0 break-words leading-relaxed">
                    {gift && (
                      <span className={`mr-1.5 font-mono font-semibold tnum ${gift.textCls}`} title={gift.title}>
                        {gift.label}
                      </span>
                    )}
                    {trialSummary && <span>{trialSummary}</span>}
                    {trialDetail && trialDetail !== trialSummary && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {trialSummary ? `（${trialDetail}）` : trialDetail}
                      </span>
                    )}
                  </p>
                </div>
              )}

              {priceRefs.length > 0 && (
                <p className="pt-0.5 font-mono text-[11px] text-slate-500 tnum dark:text-slate-400">
                  付费档输入参考：{priceRefs.join(" · ")}
                </p>
              )}
            </div>
          </div>

          {/* Right Column: 站方公告与接入引导 */}
          <div className="min-w-0 space-y-3 border-t border-slate-200/70 pt-3 lg:col-span-5 lg:border-t-0 lg:pl-5 lg:pt-0 dark:border-slate-800/80">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-slate-900 dark:text-white">
                站方公告与接入引导
              </h3>
              {row.dossier?.lastAnnouncementAt && (
                <span className="font-mono text-[10.5px] text-slate-400 tnum">
                  公告 {row.dossier.lastAnnouncementAt.slice(0, 10)}
                </span>
              )}
            </div>

            {noticeExcerpt ? (
              <blockquote className="border-l-2 border-amber-400 pl-2.5 text-[11.5px] leading-relaxed text-slate-700 whitespace-pre-line break-words dark:border-amber-500 dark:text-slate-300">
                {noticeExcerpt}
              </blockquote>
            ) : (
              <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                暂未抓取到公开公告摘录，建议访问站点后先核对站内分组倍率与签到规则。
              </p>
            )}

            <div className="space-y-1.5 border-t border-slate-200/70 pt-2.5 dark:border-slate-800/80">
              <button
                type="button"
                onClick={() => {
                  const isNarrowMobile =
                    typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
                  if (isOutboundGate || isNarrowMobile) {
                    void handleOpenOutbound(row);
                  } else {
                    appStore.openMiniBrowser(row.domain, displayName, row.siteToken);
                  }
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-left text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-600 font-mono text-[10px] font-bold text-white">
                    1
                  </span>
                  <span className="truncate md:hidden">直达官网注册并创建 API Key</span>
                  <span className="hidden truncate md:inline">{step1Label}</span>
                </span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400 md:hidden" />
                {isOutboundGate ? (
                  <ExternalLink className="hidden h-3.5 w-3.5 shrink-0 text-slate-400 md:block" />
                ) : (
                  <Globe className="hidden h-3.5 w-3.5 shrink-0 text-slate-400 md:block" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleAddToPool(row)}
                disabled={isSaving}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 py-1.5 text-left text-[11.5px] font-medium text-blue-700 transition-colors hover:bg-blue-100/80 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/45 dark:text-blue-300"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 font-mono text-[10px] font-bold text-white">
                    2
                  </span>
                  <span className="truncate">
                    {inPoolWithKey ? "已接入聚合池 · 前往多站轮换直调" : "接入聚合池，限流或波动自动切换"}
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          </div>
        </div>

        {/* Footer Strip */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
          <Link
            href={detailHref}
            data-guide-site={siteId}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
          >
            <span>查看完整站点档案（含全站模型广场）</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>

          <div className="flex flex-wrap items-center gap-1.5">
            <Link
              href={setupHref}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
            >
              <Wrench className="h-3 w-3 shrink-0 text-slate-500" />
              <span>配客户端</span>
            </Link>

            <SmartGateActionButton
              passport={row.passport ?? undefined}
              domain={row.domain}
              siteToken={row.siteToken}
              name={displayName}
              compact
              className="h-7 px-2.5 text-[11.5px]"
              onOpenPreview={() => appStore.openMiniBrowser(row.domain, displayName, row.siteToken)}
              onOpenCompanion={() => appStore.openMiniBrowser(row.domain, displayName, row.siteToken)}
              onOpenOutbound={() => void handleOpenOutbound(row)}
            />

            <button
              type="button"
              onClick={() => setExpandedSiteId(null)}
              className="inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-[11.5px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <span>收起</span>
              <ChevronUp className="h-3.5 w-3.5 shrink-0" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  const selectedDirRows = useMemo(() => {
    if (selectedDirIds.length === 0) return [] as LeaderboardRow[];
    const byId = new Map(rows.map((r) => [r.siteToken || r.domain, r] as const));
    const list: LeaderboardRow[] = [];
    for (const id of selectedDirIds) {
      const hit = byId.get(id);
      if (hit) list.push(hit);
    }
    return list;
  }, [selectedDirIds, rows]);

  const toggleDirSelect = useCallback((siteId: string) => {
    setSelectedDirIds((prev) =>
      prev.includes(siteId) ? prev.filter((id) => id !== siteId) : [...prev, siteId],
    );
  }, []);

  const toggleDirSelectAll = () => {
    const pageIds = rows.map((r) => r.siteToken || r.domain);
    const allSel = pageIds.length > 0 && pageIds.every((id) => selectedDirIds.includes(id));
    setSelectedDirIds(allSel ? [] : pageIds);
  };

  const handleOpenSelectedDirWorkspace = () => {
    if (selectedDirRows.length === 0) return;
    const batch = selectedDirRows.slice(0, 4);
    if (batch.length === 1) {
      const r = batch[0]!;
      appStore.openMiniBrowser(r.domain, r.name || r.domainMasked || r.domain, r.siteToken);
      return;
    }
    appStore.openMultiWorkspace(
      batch.map((r) => ({
        domain: r.domain,
        name: r.name || r.domainMasked || r.domain,
        siteToken: r.siteToken,
      })),
      batch.length >= 3 ? "grid4" : "split2",
    );
  };

  const handleBatchSaveDirToHub = async () => {
    if (selectedDirRows.length === 0 || dirBatchSaving) return;
    setDirBatchSaving(true);
    let added = 0;
    let needAuth = false;
    try {
      for (const row of selectedDirRows) {
        const siteId = row.siteToken || row.domain;
        let cleanDom = resolveCleanDomainSync(row, siteTokenMap);
        if (!cleanDom) {
          try {
            const rev = await revealSite(siteId, "register");
            if (rev.domain && rev.domain.includes(".") && !isMaskedDomain(rev.domain)) {
              cleanDom = rev.domain.trim().toLowerCase();
              appStore.rememberSiteToken(siteId, cleanDom);
            }
          } catch (err) {
            if (
              err instanceof ApiError &&
              (err.status === 401 || err.status === 403 || err.code === "auth_required")
            ) {
              needAuth = true;
              break;
            }
            continue;
          }
        }
        if (!cleanDom) continue;
        const existing = vaultByDomain.get(cleanDom);
        const checkinSupported = hasDailyCheckin(row.dossier);
        const freeModelHint = row.freeProof?.freeModels?.[0];
        const freeGroupHint = row.freeProof?.freeGroups?.[0];
        const trialBadge = trialGift(row)?.label;
        const defaultNote = [
          freeGroupHint ? `0倍率组 [${freeGroupHint}]` : "",
          trialBadge || "",
        ]
          .filter(Boolean)
          .join(" · ");
        appStore.upsertVault({
          domain: cleanDom,
          name: (existing?.name || row.name || cleanDom).trim(),
          baseUrl: existing?.baseUrl || `https://${cleanDom}`,
          apiKey: existing?.apiKey || "",
          note: existing?.note || defaultNote,
          model: existing?.model || freeModelHint || (row.hasAnthropic ? "claude-sonnet-5-5" : "deepseek-v4.1-flash"),
          protocol: existing?.protocol || (row.hasAnthropic ? "anthropic" : "openai"),
          tag: "免费试",
          status: existing?.status || "registered",
          ...(checkinSupported ? { checkinSupported: true } : {}),
        });
        added += 1;
      }
      if (needAuth) {
        appStore.openAuthGate("登录后即可解锁真实网址并批量收进我的公益站", "register");
      } else if (added > 0) {
        setSelectedDirIds([]);
        setDirDockNotice(`已收进 ${added} 家公益站`);
        window.setTimeout(() => setDirDockNotice(null), 2600);
        switchTab("hub");
      }
    } finally {
      setDirBatchSaving(false);
    }
  };

  const handleConsumeSeed = useCallback(() => {
    setQuickAddSeed(null);
  }, []);

  return (
    <V3WorkspaceFrame className={`min-w-0 mb-10 ${selectedDirRows.length > 0 && activeTab === "directory" ? "pb-16" : ""}`}>
      <V3PageHeader
        leading={
          <V3SegmentedControl<FreePageTab>
            ariaLabel="公益工作区"
            value={activeTab}
            onChange={switchTab}
            options={[
              { value: "directory", label: "公益榜" },
              { value: "hub", label: "我的公益站", count: charityVaultCount || undefined },
              { value: "invoke", label: "聚合直调", count: poolReadyCount || undefined },
            ]}
          />
        }
        title={
          activeTab === "hub"
            ? "我的公益站"
            : activeTab === "invoke"
              ? "多站聚合直调"
              : "免费白嫖主力模型"
        }
        subtitle={
          activeTab === "hub"
            ? "站内统一签到、抓 Key、测活与配端，勾选多站可底部批处理"
            : activeTab === "invoke"
              ? "串起多家免费站 Key，单站限流或报错自动切下一家"
              : "先看能免费用哪款主力模型；勾选任意站，底部一键同屏试水或收进管家"
        }
        meta={
          activeTab === "directory" ? (
            <>
              <span>官方公益 · free.agentied.top</span>
              <OfficialPriceScaleBar fold={null} isFree compact />
              <a
                className="text-blue-600 hover:underline dark:text-blue-400"
                href="https://free.agentied.top/"
                target="_blank"
                rel="noopener noreferrer"
              >
                领 Key ↗
              </a>
              <Link href={OFFICIAL_SETUP_HREF} className="hover:text-blue-600 dark:hover:text-blue-400">
                配客户端
              </Link>
            </>
          ) : undefined
        }
        actions={
          activeTab === "directory" ? (
            <>
              <button
                type="button"
                onClick={() => setShowMcpPanel((v) => !v)}
                aria-expanded={showMcpPanel}
                className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-[11.5px] font-medium transition-colors ${
                  showMcpPanel
                    ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "border-slate-200/90 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                }`}
              >
                <Sparkles className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>接入 MCP</span>
              </button>

              <button
                type="button"
                onClick={() => setShowIdentityPanel((v) => !v)}
                aria-expanded={showIdentityPanel}
                className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-[11.5px] font-medium transition-colors ${
                  showIdentityPanel
                    ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    : "border-slate-200/90 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                }`}
              >
                {hasUnifiedIdentity ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                ) : (
                  <Lock className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
                )}
                <span>免插件配号</span>
              </button>
            </>
          ) : activeTab === "hub" ? (
            <>
              {companionExtVersion ? (
                <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 text-[11.5px] font-medium text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/70">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span>伴侣 v{companionExtVersion} 已连</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => appStore.setExtInstallModalOpen(true)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 text-[11.5px] font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                >
                  <PlugZap className="h-3 w-3 shrink-0" />
                  <span>装伴侣自动抓 Key</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setHubCaptureOpen((v) => !v)}
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>录入 / 识别</span>
              </button>
            </>
          ) : undefined
        }
      />

      {/* Collapsible Qwen Go / Remote MCP drawer (0px when closed) */}
      {showMcpPanel && (
        <section
          id="mcp"
          aria-label="接入千问 Go 与远程 MCP"
          className="border-b border-slate-200/80 bg-emerald-50/35 px-3.5 py-2.5 text-[12px] dark:border-slate-800 dark:bg-emerald-950/20"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-white">
                <Terminal className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                千问 Go / MCP 一句话查站
              </span>
              <code className="rounded bg-white px-2 py-0.5 font-mono text-[11.5px] text-slate-800 ring-1 ring-slate-200/90 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                {mcpEndpointUrl}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyMcpUrl()}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-slate-900 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                {copiedMcpUrl === "ok" ? (
                  <>
                    <Check className="h-3 w-3" />
                    <span>已复制地址</span>
                  </>
                ) : copiedMcpUrl === "fail" ? (
                  <span>复制失败，请手动选</span>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>复制 MCP 地址</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyMcpPrompt()}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-emerald-300/90 bg-white px-2 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
              >
                {copiedMcpPrompt === "ok" ? (
                  <>
                    <Check className="h-3 w-3" />
                    <span>已复制千问 Go 提示词</span>
                  </>
                ) : copiedMcpPrompt === "fail" ? (
                  <span>复制失败</span>
                ) : (
                  <>
                    <Sparkles className="h-3 w-3" />
                    <span>复制千问 Go 应用提示词</span>
                  </>
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowMcpPanel(false)}
              aria-label="收起 MCP 接入面板"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
            <span>按软件点菜（Claude Code / Cursor / Cherry Studio）</span>
            <span>·</span>
            <span>扔网址 1 秒排雷避坑</span>
            <span>·</span>
            <span>大白话算月费</span>
            <span>·</span>
            <span>只读精选，不收 Key，第三方域名脱敏回站核验</span>
          </div>
          {showPromptText && (
            <textarea
              readOnly
              value={QWENGO_MCP_PROMPT}
              aria-label="千问 Go 应用提示词"
              rows={5}
              onFocus={(e) => e.currentTarget.select()}
              className="mt-2 w-full rounded-md border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            />
          )}
        </section>
      )}

      {/* Collapsible Compact Identity Popover (0px when closed) */}
      {showIdentityPanel && (
        <section
          aria-label="免插件快捷身份助手"
          className="border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800"
        >
          {hasUnifiedIdentity && !editingIdentity ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-slate-800 dark:text-slate-100">
                  <UserCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  免插件身份已就绪
                </span>
                {unifiedProfile.email.trim() && (
                  <button
                    type="button"
                    onClick={() => void handleCopyUnifiedEmail()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200/90 bg-blue-50/70 px-2 py-0.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  >
                    {copiedEmail ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                        <span>已复制邮箱</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制统一邮箱</span>
                      </>
                    )}
                  </button>
                )}
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  点「+ 接入聚合池」自动派生独立强密码
                </span>
                {savedIdentityTip && (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    <Check className="h-3 w-3" />
                    已保存
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setEditingIdentity(true)}
                  className="font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  修改
                </button>
                <span className="text-slate-300 dark:text-slate-700">|</span>
                <Link
                  href="/verify"
                  className="inline-flex items-center gap-0.5 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  <span>管理密码本</span>
                  <ArrowRight className="h-3 w-3" />
                </Link>
                <button
                  type="button"
                  onClick={() => setShowIdentityPanel(false)}
                  aria-label="收起免插件配号"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleSaveQuickIdentity}
              className="flex flex-col gap-2 lg:flex-row lg:items-center"
            >
              <div className="flex items-center justify-between gap-2 lg:shrink-0">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                  <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  免插件配号（仅存本机加密）
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingIdentity(false);
                    setShowIdentityPanel(false);
                  }}
                  aria-label="关闭配号面板"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 lg:hidden dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center">
                <input
                  type="email"
                  value={quickEmail}
                  onChange={(e) => setQuickEmail(e.target.value)}
                  placeholder="统一注册邮箱（如 me@example.com）"
                  aria-label="统一注册邮箱"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200/90 bg-slate-50/70 px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white sm:text-xs"
                />
                <input
                  type="password"
                  value={quickPassword}
                  onChange={(e) => setQuickPassword(e.target.value)}
                  placeholder="主密码（按域名自动派生独立强密码）"
                  aria-label="主密码"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200/90 bg-slate-50/70 px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white sm:text-xs"
                />
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="submit"
                    disabled={!quickEmail.trim() && !quickPassword.trim()}
                    className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-blue-600 dark:hover:bg-blue-500"
                  >
                    保存并自动派生
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickEmail(unifiedProfile.email);
                      setQuickPassword(unifiedProfile.masterPassword);
                      setEditingIdentity(false);
                      setShowIdentityPanel(false);
                    }}
                    aria-label="关闭配号面板"
                    className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-600 lg:inline-flex dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </form>
          )}
        </section>
      )}

      <div>
        {activeTab === "hub" ? (
          <MyCharityHub
            incomingPack={incomingPack}
            onDismissIncomingPack={() => {
              setIncomingPack(null);
              setLocation(buildFreePageUrl("hub", freeCategory, freeFamily), { replace: true });
            }}
            focusDomain={hubFocusDomain}
            onClearFocusDomain={() => setHubFocusDomain(null)}
            captureOpen={hubCaptureOpen}
            onCaptureOpenChange={setHubCaptureOpen}
            onOpenDirectory={() => switchTab("directory")}
            onOpenInvokePool={(seed) => {
              if (seed) setQuickAddSeed(seed);
              switchTab("invoke");
            }}
          />
        ) : activeTab === "invoke" ? (
          <div>
            <FreePoolWorkbench
              quickAddSeed={quickAddSeed}
              onConsumeSeed={handleConsumeSeed}
            />
          </div>
        ) : (
          <>
            {/* SINGLE Unified Primary Bar: Pick What Model / Free Perk You Want First! */}
            <nav
              aria-label="选择想免费使用的模型或额度类型"
              className="rp-no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-slate-200/80 bg-white px-3 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-slate-900"
            >
              {(
                [
                  { id: "all" as const, label: "全部主力", count: totalFreeCorpus },
                  { id: "claude" as const, label: "Claude", count: familyCounts?.claude, icon: <ClaudeBrandIcon /> },
                  { id: "gpt" as const, label: "GPT", count: familyCounts?.gpt, icon: <GptBrandIcon /> },
                  { id: "deepseek" as const, label: "DeepSeek", count: familyCounts?.deepseek, icon: <DeepSeekBrandIcon /> },
                  { id: "gemini" as const, label: "Gemini", count: familyCounts?.gemini, icon: <GeminiBrandIcon /> },
                  { id: "grok" as const, label: "Grok", count: familyCounts?.grok },
                ] as ReadonlyArray<{ id: CharityFreeFamily; label: string; count?: number; icon?: ReactNode }>
              ).map((opt) => {
                const active =
                  freeFamily === opt.id &&
                  (opt.id !== "all" || (freeCategory !== "signup_bonus" && freeCategory !== "checkin"));
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setFreeFamily(opt.id);
                      const nextCat: CharityCategory =
                        freeCategory === "signup_bonus" || freeCategory === "checkin" ? "all" : freeCategory;
                      setFreeCategory(nextCat);
                      setPage(1);
                      setExpandedSiteId(null);
                      setLocation(buildFreePageUrl(activeTab, nextCat, opt.id), { replace: true });
                    }}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors tnum ${
                      active
                        ? "bg-slate-900 font-semibold text-white shadow-2xs dark:bg-blue-600"
                        : "font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                    }`}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                    {typeof opt.count === "number" && opt.count > 0 && (
                      <span
                        className={`rounded px-1.5 py-px font-mono text-[10.5px] leading-tight ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {opt.count}
                      </span>
                    )}
                  </button>
                );
              })}

              <span className="mx-1 h-4 w-px shrink-0 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

              {(
                [
                  { id: "signup_bonus" as const, label: "注册体验金", count: categoryCounts?.signup_bonus },
                  { id: "checkin" as const, label: "每日签到", count: categoryCounts?.checkin },
                ] as const
              ).map((tab) => {
                const active = freeCategory === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setFreeFamily("all");
                      setFreeCategory(tab.id);
                      setPage(1);
                      setExpandedSiteId(null);
                      setLocation(buildFreePageUrl(activeTab, tab.id, "all"), { replace: true });
                    }}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12px] transition-colors tnum ${
                      active
                        ? "bg-amber-600 font-semibold text-white shadow-2xs"
                        : "font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {typeof tab.count === "number" && tab.count > 0 && (
                      <span
                        className={`rounded px-1.5 py-px font-mono text-[10.5px] leading-tight ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Single Slim Secondary Filter + Sort + Search Bar */}
            <V3Toolbar>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const next: CharityCategory = freeCategory === "full_charity" ? "all" : "full_charity";
                    handleSelectCategory(next);
                  }}
                  aria-pressed={freeCategory === "full_charity"}
                  className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                    freeCategory === "full_charity"
                      ? "bg-teal-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-teal-300 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <span>仅看 0倍率组</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlyOauth((v) => !v);
                    setPage(1);
                  }}
                  aria-pressed={onlyOauth}
                  className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                    onlyOauth
                      ? "bg-blue-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <KeyRound className="h-3 w-3 shrink-0" />
                  <span>一键登录</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlyClaudeCode((v) => !v);
                    setPage(1);
                  }}
                  aria-pressed={onlyClaudeCode}
                  className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                    onlyClaudeCode
                      ? "bg-indigo-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <ClaudeCodeMiniIcon />
                  <span>Claude Code</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOnlyVerified((v) => !v);
                    setPage(1);
                  }}
                  aria-pressed={onlyVerified}
                  className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                    onlyVerified
                      ? "bg-emerald-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                  <span>已验真</span>
                </button>

                {(hasSecondaryFilter || freeCategory === "full_charity") && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="inline-flex h-7 items-center gap-1 px-1.5 text-[11.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    <RotateCcw className="h-3 w-3 shrink-0" />
                    <span>重置</span>
                  </button>
                )}
              </div>

              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center lg:shrink-0">
                <V3SegmentedControl<FreeSortKey>
                  ariaLabel="排序"
                  value={sort}
                  onChange={(next) => {
                    setSort(next);
                    setPage(1);
                  }}
                  options={SORT_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
                />

                <div className="relative min-w-0 sm:w-[190px]">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setPage(1);
                    }}
                    placeholder="搜公益站名 / 域名"
                    aria-label="搜索公益站名或域名"
                    className="h-7 w-full rounded-lg border border-slate-200/90 bg-slate-50/70 pl-7 pr-6 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white sm:text-xs"
                  />
                  {q && (
                    <button
                      type="button"
                      onClick={() => {
                        setQ("");
                        setPage(1);
                      }}
                      aria-label="清空搜索"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </V3Toolbar>

            {/* Directory Body: Auth Gate / Error / Loading / Empty / Table + Mobile Cards */}
            {isAuthBlocked ? (
              <div className="space-y-2 p-3">
                <AuthGateWall
                  compact
                  title={page > 1 ? "登录后解锁更多公益站翻页" : "登录后查看完整公益免费站目录"}
                  subtitle="登录免费账号即可无限制翻看全库公益站、按需解锁真实域名并一键接入站内多站聚合直调。"
                />
                {page > 1 && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => setPage(1)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>返回第 1 页</span>
                    </button>
                  </div>
                )}
              </div>
            ) : isError ? (
              <div className="p-6 text-center">
                <p className="text-[13px] font-medium text-rose-600 dark:text-rose-400">
                  {error instanceof Error ? error.message : "加载公益站列表失败，请稍后重试"}
                </p>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>重新加载</span>
                </button>
              </div>
            ) : isLoading ? (
              <div className="divide-y divide-slate-100 p-2 dark:divide-slate-800">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex animate-pulse motion-reduce:animate-none items-center justify-between gap-3 px-2 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <div className="h-7 w-7 shrink-0 rounded-lg bg-slate-200/80 dark:bg-slate-800" />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="h-3.5 w-44 max-w-full rounded bg-slate-200/80 dark:bg-slate-800" />
                        <div className="h-3 w-56 max-w-full rounded bg-slate-100 dark:bg-slate-800/70" />
                      </div>
                    </div>
                    <div className="hidden h-7 w-48 rounded bg-slate-100 dark:bg-slate-800 sm:block" />
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <V3EmptyState
                title="当前分层暂无匹配的公益站"
                description="可切换其他公益分层，或放宽快捷登录、Claude Code、验真与搜索条件。"
                action={
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>查看全部公益站</span>
                  </button>
                }
              />
            ) : (
              <div className={`transition-opacity ${isFetching ? "opacity-80" : "opacity-100"}`}>
                {/* Desktop Table (lg+) — 4 Clean Scannable Columns */}
                <div className="hidden overflow-x-auto lg:block">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                        <th className="w-9 py-2 pl-3 pr-1 text-center">
                          <input
                            type="checkbox"
                            aria-label="全选当前页公益站"
                            checked={rows.length > 0 && rows.every((r) => selectedDirIds.includes(r.siteToken || r.domain))}
                            onChange={toggleDirSelectAll}
                            className="rounded border-slate-300"
                          />
                        </th>
                        <th className="w-8 py-2 px-1 text-center">#</th>
                        <th className="min-w-[330px] py-2 px-2.5">能免费用什么（点击行看领码与明细）</th>
                        <th className="min-w-[230px] py-2 px-2">站点 &amp; 门槛</th>
                        <th className="w-[125px] py-2 px-2">稳不稳</th>
                        <th className="w-[225px] py-2 pl-2 pr-3.5 text-right">直达</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {rows.map((row, idx) => {
                        const rankNum = (page - 1) * (pagination?.pageSize || 25) + idx + 1;
                        const siteId = row.siteToken || row.domain;
                        const displayDomain = row.domainMasked || row.domain;
                        const displayName = row.name || displayDomain;
                        const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
                        const vaultEntry = cleanDom ? vaultByDomain.get(cleanDom) : undefined;
                        const inPoolWithKey = hasVaultApiKey(vaultEntry);
                        const isSaving = Boolean(savingMap[siteId]);
                        const detailHref = getDetailHref(row);
                        const isVerified = row.verifLevel === "L2+" || row.verifLevel === "L4+";
                        const isExpanded = expandedSiteId === siteId;
                        const isDirSelected = selectedDirIds.includes(siteId);

                        return (
                          <Fragment key={`d-${siteId}`}>
                            <tr
                              onClick={(e) => {
                                if (isRecordClick(e)) toggleExpand(siteId);
                              }}
                              className={`cursor-pointer transition-colors ${
                                isExpanded || isDirSelected
                                  ? "bg-blue-50/40 dark:bg-blue-950/20"
                                  : "hover:bg-slate-50/85 dark:hover:bg-slate-800/35"
                              }`}
                            >
                              <td
                                className="py-2.5 pl-3 pr-1 text-center"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="checkbox"
                                  aria-label={`选择 ${displayName}`}
                                  checked={isDirSelected}
                                  onChange={() => toggleDirSelect(siteId)}
                                  className="rounded border-slate-300"
                                />
                              </td>
                              <td className="py-2.5 px-1 text-center font-mono text-[11px] font-semibold text-slate-400 tnum">
                                {rankNum}
                              </td>

                              {/* Col 1: HERO FOCAL POINT — What free model can I actually use? */}
                              <td className="max-w-[420px] py-3 px-2.5 align-middle">
                                {renderHeroFreeOffer(row, freeFamily)}
                              </td>

                              {/* Col 2: Secondary — Site Name & Login Friction */}
                              <td className="min-w-0 py-3 px-2 align-middle">
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                                    <Link
                                      href={detailHref}
                                      className="max-w-[150px] truncate text-[12.5px] font-semibold text-slate-800 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                                    >
                                      {displayName}
                                    </Link>
                                    {isVerified && (
                                      <span
                                        title="平台已完成真实对话验真"
                                        aria-label="平台已验真"
                                        className="inline-flex shrink-0 items-center text-emerald-500 dark:text-emerald-400"
                                      >
                                        <ShieldCheck className="h-3.5 w-3.5" />
                                      </span>
                                    )}
                                    <span className="max-w-[105px] truncate font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                                      {cleanDom || displayDomain}
                                    </span>
                                  </div>
                                  <div className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                                    {[
                                      ...((row.dossier?.oauthProviders ?? [])
                                        .filter((p) => Boolean(p && p.trim()))
                                        .slice(0, 2)
                                        .map((p) => `${formatOauthProvider(p)} 登录`)),
                                      row.hasAnthropic ? "支持 Claude Code" : "",
                                      row.trafficRank != null && row.trafficRank > 0 ? fmtRank(row.trafficRank) : "",
                                    ]
                                      .filter(Boolean)
                                      .join(" · ") || "邮箱开放注册"}
                                  </div>
                                </div>
                              </td>

                              {/* Col 3: Clean Stability Pair (zero rainbow noise) */}
                              <td className="py-3 px-2 align-middle">
                                <div className="flex items-center gap-1.5 text-[12px] tnum">
                                  {row.uptime30d != null && (
                                    <span
                                      className={`font-mono font-semibold ${
                                        row.uptime30d >= 97
                                          ? "text-emerald-700 dark:text-emerald-300"
                                          : row.uptime30d >= 90
                                            ? "text-amber-700 dark:text-amber-300"
                                            : "text-rose-600 dark:text-rose-400"
                                      }`}
                                    >
                                      {row.uptime30d}%
                                    </span>
                                  )}
                                  <LatencyBadge medianMs={row.medianMs} muted />
                                </div>
                              </td>

                              {/* Col 4: ONE Primary CTA + Quiet Secondary Actions */}
                              <td className="py-3 pl-2 pr-3.5 align-middle text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {row.passport ? (
                                    <SmartGateActionButton
                                      passport={row.passport}
                                      domain={row.domain}
                                      siteToken={row.siteToken}
                                      name={displayName}
                                      compact
                                      onOpenPreview={() =>
                                        appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                      }
                                      onOpenCompanion={() =>
                                        appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                      }
                                      onOpenOutbound={() => void handleOpenOutbound(row)}
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                      }
                                      className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                                    >
                                      <Globe className="h-3 w-3 shrink-0" />
                                      <span>开窗去领</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => void handleAddToPool(row)}
                                    disabled={isSaving}
                                    title={inPoolWithKey ? "已配好 Key，点击聚合直调" : "收入「我的公益站」统一管 Key、签到与分享"}
                                    className={`inline-flex h-7 items-center gap-0.5 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors ${
                                      inPoolWithKey
                                        ? "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : "border border-slate-200/80 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                    }`}
                                  >
                                    {inPoolWithKey ? (
                                      <>
                                        <Zap className="h-3 w-3 shrink-0 text-amber-500" />
                                        <span>直调</span>
                                      </>
                                    ) : (
                                      <>
                                        <Plus className="h-3 w-3 shrink-0" />
                                        <span>{isSaving ? "…" : "收管家"}</span>
                                      </>
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    aria-expanded={isExpanded}
                                    aria-label={`${isExpanded ? "收起" : "展开"}${displayName}详情`}
                                    onClick={() => toggleExpand(siteId)}
                                    className={`inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-semibold transition-colors ${
                                      isExpanded
                                        ? "bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
                                        : "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
                                    }`}
                                  >
                                    <span>{isExpanded ? "收起" : "详情"}</span>
                                    <ChevronDown
                                      className={`h-3 w-3 shrink-0 transition-transform ${
                                        isExpanded ? "rotate-180" : ""
                                      }`}
                                    />
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {isExpanded && (
                              <tr className="border-t border-slate-200/70 dark:border-slate-800">
                                <td colSpan={6} className="p-0">
                                  {renderClaimGuidePanel(
                                    row,
                                    siteId,
                                    cleanDom,
                                    detailHref,
                                    inPoolWithKey,
                                    isSaving,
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

                {/* Native Mobile Rows (< lg) — zero horizontal overflow, same crisp density */}
                <div className="divide-y divide-slate-100 lg:hidden dark:divide-slate-800">
                  {rows.map((row, idx) => {
                    const rankNum = (page - 1) * (pagination?.pageSize || 25) + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const displayName = row.name || displayDomain;
                    const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
                    const vaultEntry = cleanDom ? vaultByDomain.get(cleanDom) : undefined;
                    const inPoolWithKey = hasVaultApiKey(vaultEntry);
                    const isSaving = Boolean(savingMap[siteId]);
                    const detailHref = getDetailHref(row);
                    const isVerified = row.verifLevel === "L2+" || row.verifLevel === "L4+";
                    const isExpanded = expandedSiteId === siteId;

                    return (
                      <article
                        key={`m-${siteId}`}
                        onClick={(e) => {
                          if (isRecordClick(e)) toggleExpand(siteId);
                        }}
                        className={`min-w-0 cursor-pointer space-y-2 p-3 transition-colors ${
                          isExpanded ? "bg-blue-50/25 dark:bg-blue-950/15" : ""
                        }`}
                      >
                        {/* Row 1: Rank + Monogram + Name/Score/Domain + Stability */}
                        <div className="flex min-w-0 items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="shrink-0 font-mono text-[10.5px] font-semibold text-slate-400 tnum">
                              #{rankNum}
                            </span>
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/75 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80">
                              {stationMonogram(row.name, displayDomain)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <Link
                                  href={detailHref}
                                  className="truncate text-[13.5px] font-semibold leading-tight text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                                >
                                  {displayName}
                                </Link>
                                <ScoreRingGauge score={row.score} size={24} />
                                {isVerified && (
                                  <ShieldCheck
                                    aria-label="平台已验真"
                                    className="h-3.5 w-3.5 shrink-0 text-emerald-500 dark:text-emerald-400"
                                  />
                                )}
                              </div>
                              <div className="truncate font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                                {cleanDom || displayDomain}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1 text-[11px] tnum">
                            {row.uptime30d != null && (
                              <span
                                className={`font-mono font-semibold ${
                                  row.uptime30d >= 98
                                    ? "text-emerald-700 dark:text-emerald-300"
                                    : "text-slate-700 dark:text-slate-200"
                                }`}
                              >
                                {row.uptime30d}%
                              </span>
                            )}
                            <LatencyBadge medianMs={row.medianMs} muted />
                          </div>
                        </div>

                        {/* Row 2: Vendor Ecosystem + Benefit Summary */}
                        <div className="space-y-1.5">
                          {renderVendorEcoLine(row)}
                          {renderBenefitCell(row)}
                        </div>

                        {/* Row 3: Unified Touch Actions */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleAddToPool(row)}
                            disabled={isSaving}
                            className={`inline-flex h-7 min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-semibold transition-colors ${
                              inPoolWithKey
                                ? "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "border border-blue-200/90 bg-blue-50/85 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                            }`}
                          >
                            {inPoolWithKey ? (
                              <>
                                <span className="truncate">已接入 · 直调</span>
                                <Zap className="h-3 w-3 shrink-0 text-amber-500" />
                              </>
                            ) : (
                              <>
                                <Plus className="h-3 w-3 shrink-0" />
                                <span className="truncate">{isSaving ? "解锁中…" : "接入聚合池"}</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleOpenOutbound(row)}
                            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-700 md:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            <span>直达官网</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </button>

                          <div className="hidden shrink-0 md:inline-flex">
                            {row.passport ? (
                              <SmartGateActionButton
                                passport={row.passport}
                                domain={row.domain}
                                siteToken={row.siteToken}
                                name={displayName}
                                compact
                                className="h-7 shrink-0 rounded-md px-2 text-[11px] font-semibold"
                                onOpenPreview={() =>
                                  appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                }
                                onOpenCompanion={() =>
                                  appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                }
                                onOpenOutbound={() => void handleOpenOutbound(row)}
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
                                }
                                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2 text-[11px] font-semibold text-white hover:bg-blue-700"
                              >
                                <Globe className="h-3 w-3 shrink-0" />
                                <span>开窗</span>
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => toggleExpand(siteId)}
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "收起" : "展开"}${displayName}详情`}
                            className={`inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-semibold transition-colors ${
                              isExpanded
                                ? "bg-blue-600 text-white dark:bg-blue-500"
                                : "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                            }`}
                          >
                            <span>{isExpanded ? "收起" : "详情"}</span>
                            <ChevronDown
                              className={`h-3 w-3 shrink-0 transition-transform ${
                                isExpanded ? "rotate-180" : ""
                              }`}
                            />
                          </button>
                        </div>

                        {/* Inline Expanded Detail Panel (Mobile) */}
                        {isExpanded && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="-mx-3 -mb-3 cursor-default border-t border-slate-200/80 dark:border-slate-800"
                          >
                            {renderClaimGuidePanel(
                              row,
                              siteId,
                              cleanDom,
                              detailHref,
                              inPoolWithKey,
                              isSaving,
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>

                {/* Pagination Footer */}
                {totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-3.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/50">
                    <span className="text-slate-500 tnum dark:text-slate-400">
                      第 <b className="font-semibold text-slate-800 dark:text-slate-200">{page}</b> /{" "}
                      {totalPages} 页 · 共 {totalMatched.toLocaleString("zh-CN")} 家
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={page <= 1}
                        className="inline-flex h-7 items-center gap-0.5 rounded-md border border-slate-200/90 bg-white px-2 text-[11.5px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        <span>上一页</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        disabled={page >= totalPages}
                        className="inline-flex h-7 items-center gap-0.5 rounded-md border border-slate-200/90 bg-white px-2 text-[11.5px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <span>下一页</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Floating Multi-Select Dock for 公益榜 (matches 选站 & 我的公益站) */}
      {activeTab === "directory" && selectedDirRows.length > 0 && (
        <div
          className={`fixed inset-x-2.5 z-40 pb-safe sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:pb-0 ${
            compare.length > 0 ? "bottom-[72px] sm:bottom-[76px]" : "bottom-2.5 sm:bottom-4"
          }`}
        >
          {dirDockNotice && (
            <div className="mb-2 flex justify-center">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50/95 px-3 py-1 text-[11.5px] font-medium text-emerald-800 shadow-md backdrop-blur-md dark:border-emerald-800 dark:bg-emerald-950/95 dark:text-emerald-200">
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span>{dirDockNotice}</span>
              </div>
            </div>
          )}
          <div className="rp-no-scrollbar flex w-full max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white/95 px-2.5 py-2 shadow-xl backdrop-blur-md sm:w-auto sm:max-w-[95vw] sm:gap-2 sm:px-3.5 sm:py-2.5 dark:border-slate-700 dark:bg-slate-900/95">
            <Grid2x2 className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-slate-900 tnum dark:text-white">
              已选 {selectedDirRows.length} 站
            </span>

            <div className="hidden shrink-0 items-center gap-1 lg:flex">
              {selectedDirRows.slice(0, 4).map((r) => {
                const sid = r.siteToken || r.domain;
                const label = r.name || r.domainMasked || r.domain;
                return (
                  <span
                    key={sid}
                    title={label}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <span className="max-w-[110px] truncate">{label}</span>
                    <button
                      type="button"
                      onClick={() => toggleDirSelect(sid)}
                      className="shrink-0 text-slate-400 hover:text-rose-500"
                      aria-label={`取消选择 ${label}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
              {selectedDirRows.length > 4 && (
                <span className="shrink-0 whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 tnum dark:bg-slate-800 dark:text-slate-400">
                  +{selectedDirRows.length - 4}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleOpenSelectedDirWorkspace}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 sm:min-h-0 sm:px-3 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span>同屏试水{selectedDirRows.length > 1 ? ` (${Math.min(4, selectedDirRows.length)})` : ""}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleBatchSaveDirToHub()}
              disabled={dirBatchSaving}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60 sm:min-h-0 sm:px-3"
            >
              {dirBatchSaving ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{dirBatchSaving ? "收录中..." : "收进我的公益站"}</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedDirIds([])}
              className="min-h-[36px] shrink-0 whitespace-nowrap px-1.5 text-xs text-slate-400 hover:text-slate-700 sm:min-h-0 sm:px-1 dark:hover:text-slate-200"
            >
              清空
            </button>
          </div>
        </div>
      )}

      {/* Subtle Single-Line Bottom Upgrade Strip */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/35 px-3.5 py-2.5 text-xs sm:px-4">
        <p className="text-muted-foreground">
          免费站限速、掉线或额度用完？可一键切到自营 1:1 稳定通道，复用同一套客户端配置。
        </p>
        <Link
          href="/api"
          className="inline-flex shrink-0 items-center gap-1 self-start font-semibold text-primary hover:underline sm:self-auto"
        >
          <span>查看自营 API →</span>
        </Link>
      </footer>
    </V3WorkspaceFrame>
  );
}
